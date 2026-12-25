"""A community's broadcast: ``stream.cast_state``, the on-air log ``stream.cast_match``, and what a caster may pick.

Written only by stream-service. The tournament and encounter lookups are read-only column selects.
"""

from __future__ import annotations

from datetime import datetime
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.social import SocialProvider
from shared.repository.base import BaseRepository
from shared.services.tournament.visibility import visible_tournaments_predicate

__all__ = ("CastEncounterRow", "CastPicksRow", "CastRepository", "CastSeatRow", "CastTournamentRow")


class CastTournamentRow(NamedTuple):
    workspace_id: int
    name: str
    #: An anonymous viewer may see it: neither the tournament nor its workspace is hidden.
    public: bool


class CastSeatRow(NamedTuple):
    #: ``tournament.team`` id; ``None`` while the seat has no known team.
    team_id: int | None
    name: str


class CastEncounterRow(NamedTuple):
    #: ``None`` for a mix's encounter, which no tournament owns.
    tournament_id: int | None
    slot_count: int
    status: enums.EncounterStatus
    #: Active seats in slot order.
    seats: list[CastSeatRow]


class CastPicksRow(NamedTuple):
    encounter_id: int | None
    next_encounter_id: int | None


class CastRepository(BaseRepository[models.CastState]):
    def __init__(self) -> None:
        super().__init__(models.CastState)

    async def workspace_is_active(self, session: AsyncSession, workspace_id: int) -> bool:
        """``False`` for a switched-off workspace and for one that does not exist."""
        return bool(
            await session.scalar(sa.select(models.Workspace.is_active).where(models.Workspace.id == workspace_id))
        )

    async def get_for_workspace(self, session: AsyncSession, workspace_id: int) -> models.CastState | None:
        return await session.scalar(self.select().where(models.CastState.workspace_id == workspace_id))

    async def is_running(self, session: AsyncSession, workspace_id: int) -> bool:
        """The workspace has a broadcast and is not switched off."""
        return bool(
            await session.scalar(
                sa.select(models.Workspace.is_active)
                .join(models.CastState, models.CastState.workspace_id == models.Workspace.id)
                .where(models.Workspace.id == workspace_id)
            )
        )

    async def lock(self, session: AsyncSession, workspace_id: int) -> models.CastState | None:
        """The row ``FOR UPDATE``, held to the end of the caller's transaction."""
        return await session.scalar(
            self.select()
            .where(models.CastState.workspace_id == workspace_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )

    async def lock_or_create(self, session: AsyncSession, workspace_id: int) -> models.CastState:
        """:meth:`lock`, creating the row first: two first writers meet on the insert and then queue on the lock."""
        await session.execute(
            insert(models.CastState)
            .values(workspace_id=workspace_id)
            .on_conflict_do_nothing(index_elements=[models.CastState.workspace_id])
        )
        state = await self.lock(session, workspace_id)
        assert state is not None  # inserted above, and rows are never deleted while the workspace exists
        return state

    async def tournament(self, session: AsyncSession, tournament_id: int) -> CastTournamentRow | None:
        row = (
            await session.execute(
                sa.select(
                    models.Tournament.workspace_id,
                    models.Tournament.name,
                    visible_tournaments_predicate(None),
                ).where(models.Tournament.id == tournament_id)
            )
        ).one_or_none()
        return None if row is None else CastTournamentRow(*row)

    async def encounter(self, session: AsyncSession, encounter_id: int) -> CastEncounterRow | None:
        seat = models.EncounterTeam
        rows = (
            await session.execute(
                sa.select(
                    models.Encounter.tournament_id,
                    models.Encounter.slot_count,
                    models.Encounter.status,
                    seat.id.label("seat_id"),
                    seat.team_id,
                    # The seat's name is a snapshot; a renamed team is announced under its current one.
                    sa.func.coalesce(models.Team.name, seat.name).label("name"),
                )
                .select_from(models.Encounter)
                .outerjoin(seat, sa.and_(seat.encounter_id == models.Encounter.id, seat.active.is_(True)))
                .outerjoin(models.Team, models.Team.id == seat.team_id)
                .where(models.Encounter.id == encounter_id)
                .order_by(seat.slot)
            )
        ).all()
        if not rows:
            return None
        return CastEncounterRow(
            tournament_id=rows[0].tournament_id,
            slot_count=rows[0].slot_count,
            status=rows[0].status,
            seats=[CastSeatRow(row.team_id, row.name) for row in rows if row.seat_id is not None],
        )

    async def public_picks(self, session: AsyncSession, tournament_id: int) -> CastPicksRow | None:
        """The matches picked in the broadcast that shows this tournament.

        ``None`` when none is, when the tournament is hidden and when the workspace is switched off.
        """
        state = models.CastState
        # Aliased: the visibility predicate has its own ``workspace`` subquery, which must not correlate to this one.
        workspace = sa.orm.aliased(models.Workspace)
        row = (
            await session.execute(
                sa.select(state.encounter_id, state.next_encounter_id)
                .join(models.Tournament, models.Tournament.id == state.tournament_id)
                .join(workspace, workspace.id == state.workspace_id)
                .where(
                    workspace.is_active.is_(True),
                    state.tournament_id == tournament_id,
                    sa.or_(state.encounter_id.is_not(None), state.next_encounter_id.is_not(None)),
                    visible_tournaments_predicate(None),
                )
                .limit(1)
            )
        ).one_or_none()
        return None if row is None else CastPicksRow(*row)

    async def battletag(self, session: AsyncSession, auth_user_id: int) -> str | None:
        """The BattleTag linked to an account: the primary one, else a proven one."""
        account = models.SocialAccount
        return await session.scalar(
            sa.select(account.username)
            .join(models.User, models.User.id == account.user_id)
            .where(
                models.User.auth_user_id == auth_user_id,
                account.provider == SocialProvider.BATTLENET,
                # A handle typed by hand may be longer than a BattleTag can be; it must not fail the pick.
                sa.func.length(account.username) <= models.CastState.invite_tag.type.length,
            )
            .order_by(account.is_primary.desc(), account.is_verified.desc(), account.id)
            .limit(1)
        )

    async def close_match(self, session: AsyncSession, workspace_id: int, *, at: datetime) -> None:
        await session.execute(
            sa.update(models.CastMatch)
            .where(models.CastMatch.workspace_id == workspace_id, models.CastMatch.ended_at.is_(None))
            .values(ended_at=at)
        )

    async def open_match(
        self, session: AsyncSession, workspace_id: int, *, tournament_id: int, encounter_id: int, at: datetime
    ) -> None:
        """Close the open one first: a workspace has one match on air (partial unique index)."""
        await session.execute(
            insert(models.CastMatch).values(
                workspace_id=workspace_id, tournament_id=tournament_id, encounter_id=encounter_id, started_at=at
            )
        )
