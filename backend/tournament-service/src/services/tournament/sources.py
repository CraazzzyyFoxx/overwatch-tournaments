"""The past tournaments an organizer may take something from: a whole setup or the pre-game rules."""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.services.tournament.visibility import visible_tournaments_predicate

__all__ = ("list_past_tournaments",)


async def list_past_tournaments(
    session: AsyncSession,
    *conditions: sa.ColumnElement[bool],
    workspace_id: int,
    discipline: str,
    viewer: models.AuthUser | None,
) -> Sequence[sa.Row]:
    """``(id, name, start_date)`` of the workspace's tournaments of this game that ``viewer`` may list and that meet
    ``conditions``, newest first. Never a scrim container: what it holds belongs to single rooms."""
    tournament = models.Tournament
    rows = await session.execute(
        sa.select(tournament.id, tournament.name, tournament.start_date)
        .where(
            tournament.workspace_id == workspace_id,
            tournament.discipline == discipline,
            visible_tournaments_predicate(viewer),
            ~sa.exists().where(models.ScrimRoom.tournament_id == tournament.id),
            *conditions,
        )
        .order_by(tournament.start_date.desc().nulls_last(), tournament.id.desc())
    )
    return rows.all()
