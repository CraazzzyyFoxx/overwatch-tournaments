from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.repository.base import BaseRepository

#: Rows per statement: asyncpg caps one at 32767 bind parameters.
_RESULT_BATCH = 1000


async def lock_achievement_rules(session: AsyncSession, rule_ids) -> None:
    """``SELECT … FOR UPDATE`` the rules in id order, before any of their results.

    Deleting a rule locks it and then its results through the cascade. An evaluation that deleted results first and
    then needed the rule for its inserts would wait in the opposite order.
    """
    await session.execute(
        sa.select(models.AchievementRule.id)
        .where(models.AchievementRule.id.in_(rule_ids))
        .order_by(models.AchievementRule.id)
        .with_for_update()
    )


class DivisionGridRepository(BaseRepository[models.DivisionGrid]):
    def __init__(self) -> None:
        super().__init__(models.DivisionGrid)


class AchievementRuleRepository(BaseRepository[models.AchievementRule]):
    def __init__(self) -> None:
        super().__init__(models.AchievementRule)

    async def list_by_workspace(
        self,
        session: AsyncSession,
        workspace_id: int,
    ) -> Sequence[models.AchievementRule]:
        result = await session.execute(
            sa.select(models.AchievementRule)
            .where(models.AchievementRule.workspace_id == workspace_id)
            .order_by(models.AchievementRule.id.asc())
        )
        return result.scalars().all()


class AchievementOverrideRepository(BaseRepository[models.AchievementOverride]):
    def __init__(self) -> None:
        super().__init__(models.AchievementOverride)


class AchievementEvaluationResultRepository(BaseRepository[models.AchievementEvaluationResult]):
    """``achievements.evaluation_result`` — reconcile writes for one rule's diff.

    ``bulk_upsert_ignore_conflicts``'s conflict target mirrors migration
    ``achenc01``'s functional unique index verbatim (``COALESCE(x, 0)`` on the
    nullable dedup columns) — Postgres only matches an ``ON CONFLICT`` target
    against an index whose expressions are syntactically identical, so this
    tuple must never be simplified to a plain ``0`` literal or dropped.
    """

    _DEDUP_INDEX_ELEMENTS = (
        models.AchievementEvaluationResult.achievement_rule_id,
        models.AchievementEvaluationResult.workspace_member_id,
        sa.func.coalesce(models.AchievementEvaluationResult.tournament_id, sa.literal_column("0")),
        sa.func.coalesce(models.AchievementEvaluationResult.encounter_id, sa.literal_column("0")),
        sa.func.coalesce(models.AchievementEvaluationResult.match_id, sa.literal_column("0")),
    )

    def __init__(self) -> None:
        super().__init__(models.AchievementEvaluationResult)

    async def bulk_delete_by_ids(self, session: AsyncSession, ids: Sequence[int]) -> None:
        for start in range(0, len(ids), _RESULT_BATCH):
            chunk = ids[start : start + _RESULT_BATCH]
            await lock_achievement_rules(
                session, sa.select(self.model.achievement_rule_id).where(self.model.id.in_(chunk))
            )
            await session.execute(sa.delete(self.model).where(self.model.id.in_(chunk)))

    async def delete_for_rules(self, session: AsyncSession, rule_ids: sa.Select) -> int:
        """Delete every result of these rules; returns how many went."""
        await lock_achievement_rules(session, rule_ids)
        result = await session.execute(sa.delete(self.model).where(self.model.achievement_rule_id.in_(rule_ids)))
        return int(result.rowcount)

    async def bulk_upsert_ignore_conflicts(self, session: AsyncSession, values: list[dict]) -> None:
        if not values:
            return
        await lock_achievement_rules(session, sorted({row["achievement_rule_id"] for row in values}))
        for start in range(0, len(values), _RESULT_BATCH):
            await session.execute(
                pg_insert(self.model)
                .values(values[start : start + _RESULT_BATCH])
                .on_conflict_do_nothing(index_elements=self._DEDUP_INDEX_ELEMENTS)
            )


class EvaluationRunRepository(BaseRepository[models.EvaluationRun]):
    def __init__(self) -> None:
        super().__init__(models.EvaluationRun)


class DiscordChannelRepository(BaseRepository[models.TournamentDiscordChannel]):
    def __init__(self) -> None:
        super().__init__(models.TournamentDiscordChannel)

    async def get_by_tournament(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> models.TournamentDiscordChannel | None:
        return await self.get_by(session, tournament_id=tournament_id)

    async def set_last_scanned(self, session: AsyncSession, channel_id: int, message_id: int) -> bool:
        """Raise the channel's rescan cursor to ``message_id``; ``False`` when it already sits there or past.

        Guarded in SQL, so a slow history walk finishing after a live message
        never drags the cursor back.
        """
        model = models.TournamentDiscordChannel
        result = await session.execute(
            sa.update(model)
            .where(
                model.channel_id == channel_id,
                sa.or_(model.last_scanned_message_id.is_(None), model.last_scanned_message_id < message_id),
            )
            .values(last_scanned_message_id=message_id)
        )
        return result.rowcount > 0

    async def list_active_with_tournament(
        self,
        session: AsyncSession,
        *,
        finished_cutoff: datetime,
    ) -> Sequence[tuple[models.TournamentDiscordChannel, models.Tournament]]:
        """Channels to keep monitoring: tournament still running, or finished after ``finished_cutoff``.

        Backs the bot's channel-registry reload — a tournament stays watched for
        a short grace period after it finishes so late log uploads still land.
        """
        result = await session.execute(
            sa.select(models.TournamentDiscordChannel, models.Tournament)
            .join(models.Tournament, models.TournamentDiscordChannel.tournament_id == models.Tournament.id)
            .where(
                models.TournamentDiscordChannel.is_active,
                (
                    (~models.Tournament.is_finished)
                    | (
                        models.Tournament.is_finished
                        & (models.Tournament.end_date.is_not(None))
                        & (models.Tournament.end_date >= finished_cutoff)
                    )
                ),
            )
        )
        return list(result.all())


class ChallongeMappingRepository:
    sources = BaseRepository(models.ChallongeSource)
    participants = BaseRepository(models.ChallongeParticipantMapping)
    matches = BaseRepository(models.ChallongeMatchMapping)
    logs = BaseRepository(models.ChallongeSyncLog)
