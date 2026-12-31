from __future__ import annotations

from collections.abc import Mapping, Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shared import models
from shared.repository.base import BaseRepository


class BalancerTournamentConfigRepository(BaseRepository[models.BalancerTournamentConfig]):
    def __init__(self) -> None:
        super().__init__(models.BalancerTournamentConfig)

    async def get_by_formation_node(
        self,
        session: AsyncSession,
        formation_node_id: int,
    ) -> models.BalancerTournamentConfig | None:
        return await self.get_by(session, formation_node_id=formation_node_id)


class WorkspaceBalancerConfigRepository(BaseRepository[models.WorkspaceBalancerConfig]):
    def __init__(self) -> None:
        super().__init__(models.WorkspaceBalancerConfig)

    async def get_by_workspace(
        self,
        session: AsyncSession,
        workspace_id: int,
    ) -> models.WorkspaceBalancerConfig | None:
        return await self.get_by(session, workspace_id=workspace_id)

    async def config_with_guild(
        self, session: AsyncSession, workspace_id: int
    ) -> sa.Row[tuple[dict | None, str | None]] | None:
        """``(config_json, discord_guild_id)`` of one workspace in one read; ``None`` for no such workspace.

        ``config_json`` is ``None`` when the workspace never saved a balancer config.
        """
        return (
            await session.execute(
                sa.select(models.WorkspaceBalancerConfig.config_json, models.Workspace.discord_guild_id)
                .select_from(models.Workspace)
                .outerjoin(
                    models.WorkspaceBalancerConfig,
                    models.WorkspaceBalancerConfig.workspace_id == models.Workspace.id,
                )
                .where(models.Workspace.id == workspace_id)
            )
        ).first()


class UserBalancerConfigRepository(BaseRepository[models.UserBalancerConfig]):
    def __init__(self) -> None:
        super().__init__(models.UserBalancerConfig)

    async def get_by_user(
        self,
        session: AsyncSession,
        user_id: int,
    ) -> models.UserBalancerConfig | None:
        return await self.get_by(session, user_id=user_id)

    async def by_users(
        self,
        session: AsyncSession,
        user_ids: Sequence[int | None],
    ) -> dict[int, models.UserBalancerConfig]:
        """The saved settings of several hosts in ONE query; a host who never saved any is absent.

        The mix list says for every row how a match moves ranks, and a workspace
        can easily run a dozen mixes off the same handful of hosts.
        """
        ids = [user_id for user_id in dict.fromkeys(user_ids) if user_id is not None]
        if not ids:
            return {}
        rows = await session.scalars(sa.select(self.model).where(self.model.user_id.in_(ids)))
        return {row.user_id: row for row in rows}

    async def set_points(
        self, session: AsyncSession, user_id: int, points: Mapping[str, int]
    ) -> models.UserBalancerConfig:
        """Set the points per win of the named games (``0`` turns one off), leaving the other games alone.

        The account's row comes back locked, and made if it never saved any: the account settings and the mix page both
        write it, so neither may trip over the other's first save or put back a map it read earlier.
        """
        await session.execute(
            pg_insert(self.model).values(user_id=user_id).on_conflict_do_nothing(index_elements=[self.model.user_id])
        )
        row = (
            await session.execute(
                sa.select(self.model)
                .where(self.model.user_id == user_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        merged = {**row.points_by_discipline, **points}
        return await self.update_fields(
            session, row, {"points_by_discipline": {code: value for code, value in merged.items() if value}}
        )


class BalancerBalanceRepository(BaseRepository[models.BalancerBalance]):
    def __init__(self) -> None:
        super().__init__(models.BalancerBalance)

    async def get_by_formation_node(
        self,
        session: AsyncSession,
        formation_node_id: int,
        *,
        with_teams: bool = True,
    ) -> models.BalancerBalance | None:
        query = self.select().where(self.model.formation_node_id == formation_node_id)
        if with_teams:
            query = query.options(selectinload(self.model.teams))
        return await session.scalar(query)

    async def get_for_export(self, session: AsyncSession, balance_id: int) -> models.BalancerBalance | None:
        return await self.get(
            session,
            balance_id,
            options=[selectinload(self.model.teams), selectinload(self.model.variants)],
        )

    async def get_workspace_id(self, session: AsyncSession, balance_id: int) -> int | None:
        return await session.scalar(
            sa.select(sa.func.coalesce(self.model.workspace_id, models.Tournament.workspace_id))
            .join(models.Tournament, models.Tournament.id == self.model.tournament_id)
            .where(self.model.id == balance_id)
        )


class BalancerTeamRepository(BaseRepository[models.BalancerTeam]):
    def __init__(self) -> None:
        super().__init__(models.BalancerTeam)

    async def list_for_balance(self, session: AsyncSession, balance_id: int) -> Sequence[models.BalancerTeam]:
        result = await session.scalars(self.select().where(self.model.balance_id == balance_id))
        return result.all()

    async def delete_for_balance(self, session: AsyncSession, balance_id: int) -> None:
        await session.execute(sa.delete(self.model).where(self.model.balance_id == balance_id))


class BalancerBalanceVariantRepository(BaseRepository[models.BalancerBalanceVariant]):
    def __init__(self) -> None:
        super().__init__(models.BalancerBalanceVariant)

    async def delete_for_balance(self, session: AsyncSession, balance_id: int) -> None:
        await session.execute(sa.delete(self.model).where(self.model.balance_id == balance_id))


class BalancerTeamSlotRepository(BaseRepository[models.BalancerTeamSlot]):
    def __init__(self) -> None:
        super().__init__(models.BalancerTeamSlot)
