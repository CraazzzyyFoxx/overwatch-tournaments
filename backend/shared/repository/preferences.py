"""Data access for per-visitor preferences (``players.favorite_player``) and the events of the starred players.

A star is auth-account scoped, not player scoped: the row is owned by the caller's
``auth.user`` id, so it survives a player being re-linked or merged.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from shared import models
from shared.repository.base import BaseRepository


class FavoritePlayerRepository(BaseRepository[models.FavoritePlayer]):
    def __init__(self) -> None:
        super().__init__(models.FavoritePlayer)

    async def get_for_player(
        self,
        session: AsyncSession,
        *,
        auth_user_id: int,
        player_id: int,
    ) -> models.FavoritePlayer | None:
        return await self.get_by(session, auth_user_id=auth_user_id, player_id=player_id)

    async def list_players(
        self, session: AsyncSession, auth_user_id: int
    ) -> Sequence[sa.Row[tuple[int, str, str | None]]]:
        """``(player_id, player_name, avatar_url)`` newest-bookmark-first.

        Returns row tuples rather than ORM ``FavoritePlayer`` instances: the
        caller renders a name and an avatar, and loading the bookmark row plus
        its ``player`` relationship to reach three columns is pure waste.
        """
        result = await session.execute(
            sa.select(models.User.id, models.User.name, models.User.avatar_url)
            .join(models.FavoritePlayer, models.FavoritePlayer.player_id == models.User.id)
            .where(models.FavoritePlayer.auth_user_id == auth_user_id)
            .order_by(models.FavoritePlayer.created_at.desc())
        )
        return result.all()


def _hears(player_id: sa.ColumnElement[int], occurred_at: sa.ColumnElement[datetime]) -> list[sa.ColumnElement[bool]]:
    """``FavoritePlayer`` rows (joined to their player's ``User``) that hear of an event: starred before it happened,
    and not the player's own account."""
    star = models.FavoritePlayer
    return [
        star.player_id == player_id,
        star.created_at <= occurred_at,
        models.User.auth_user_id.is_distinct_from(star.auth_user_id),
    ]


class FavoriteEventRepository(BaseRepository[models.FavoriteEvent]):
    """``players.favorite_event``: once per player, tournament, kind and day, by its unique key. Nothing here commits."""

    def __init__(self) -> None:
        super().__init__(models.FavoriteEvent)

    async def record(
        self, session: AsyncSession, *, kind: str, facts: sa.Subquery, since: datetime, until: datetime
    ) -> None:
        """Write the ``facts`` (``tournament_id, player_id, day, occurred_at``) of ``(since, until]`` that a fan is
        waiting to hear of and that are not written yet."""
        event = self.model
        heard = (
            sa.select(models.FavoritePlayer.id)
            .join(models.User, models.User.id == models.FavoritePlayer.player_id)
            .where(*_hears(facts.c.player_id, facts.c.occurred_at))
            .correlate(facts)
            .exists()
        )
        fresh = (
            sa.select(
                sa.literal(kind, event.kind.type),
                facts.c.tournament_id,
                facts.c.player_id,
                facts.c.day,
                facts.c.occurred_at,
            )
            .where(facts.c.occurred_at > since, facts.c.occurred_at <= until, heard)
            .order_by(facts.c.occurred_at)
        )
        await session.execute(
            pg_insert(event)
            .from_select(["kind", "tournament_id", "player_id", "day", "occurred_at"], fresh)
            .on_conflict_do_nothing()
        )

    async def lock_due(self, session: AsyncSession, *, kind: str, before: datetime) -> Sequence[models.FavoriteEvent]:
        """Every event still to announce of the tournaments whose oldest one happened by ``before``, locked.

        Waits for whoever holds one of them instead of skipping it: a tournament's events are one message per fan, and
        two transactions sharing them out would send two. Whoever waited gets the rows as they are now, usually none.
        """
        event, first = self.model, aliased(self.model)
        waited = sa.exists().where(
            first.kind == kind,
            first.tournament_id == event.tournament_id,
            first.announced_at.is_(None),
            first.occurred_at <= before,
        )
        rows = await session.scalars(
            sa.select(event)
            .where(event.kind == kind, event.announced_at.is_(None), waited)
            .order_by(event.id)
            .with_for_update(of=event)
        )
        pending = rows.all()
        # After a wait the oldest may be gone, and with it the reason to send the ones that came later.
        due = {row.tournament_id for row in pending if row.occurred_at <= before}
        return [row for row in pending if row.tournament_id in due]

    async def fans(self, session: AsyncSession, event_ids: Collection[int]) -> Sequence[sa.Row[tuple[int, int]]]:
        """``(auth_user_id, event_id)`` for everybody who hears of each event."""
        star = models.FavoritePlayer
        rows = await session.execute(
            sa.select(star.auth_user_id, self.model.id)
            .select_from(self.model)
            .join(star, star.player_id == self.model.player_id)
            .join(models.User, models.User.id == star.player_id)
            .where(self.model.id.in_(event_ids), *_hears(self.model.player_id, self.model.occurred_at))
        )
        return rows.all()

    async def drop(self, session: AsyncSession, event_ids: Collection[int]) -> None:
        await session.execute(sa.delete(self.model).where(self.model.id.in_(event_ids)))

    async def stamp(self, session: AsyncSession, event_ids: Collection[int], *, announced_at: datetime) -> None:
        await session.execute(
            sa.update(self.model).where(self.model.id.in_(event_ids)).values(announced_at=announced_at)
        )
