"""The Swiss generator's own bookkeeping: byes handed out, scopes out of pairings.

Rows in ``tournament.swiss_bye`` and ``tournament.swiss_stopped_scope``, never
the organizer's regulation -- nothing an admin edits can reach them. A scope is
one stage item, or the whole stage when it has none (``stage_item_id`` NULL).

Writes go through the caller's session; nothing here commits.
"""

from __future__ import annotations

from collections.abc import Collection

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared.models.tournament.stage import SwissBye, SwissStoppedScope
from shared.repository import SwissByeRepository, SwissStoppedScopeRepository

__all__ = (
    "clear_swiss_byes",
    "clear_swiss_scope_stopped",
    "mark_swiss_scope_stopped",
    "record_swiss_bye",
    "remove_swiss_bye_round",
    "stopped_scopes",
    "swiss_bye_team_ids",
)

Scope = tuple[int, int | None]

_byes = SwissByeRepository()
_stopped = SwissStoppedScopeRepository()


async def swiss_bye_team_ids(session: AsyncSession, stage_id: int, stage_item_id: int | None) -> list[int]:
    """Every team that had a bye in the scope, once per bye, oldest first."""
    return await _byes.team_ids(session, stage_id, stage_item_id)


async def record_swiss_bye(
    session: AsyncSession, stage_id: int, stage_item_id: int | None, team_id: int, *, round_number: int
) -> None:
    await _byes.create(
        session, SwissBye(stage_id=stage_id, stage_item_id=stage_item_id, team_id=team_id, round=round_number)
    )


async def remove_swiss_bye_round(
    session: AsyncSession, stage_id: int, stage_item_id: int | None, round_number: int
) -> None:
    """Revoke the byes recorded for one round, e.g. when that round is deleted.

    A bye stored without a round predates round tracking: there is no way to tell
    which round it belonged to, so it is kept.
    """
    await _byes.delete_round(session, stage_id, stage_item_id, round_number)


async def clear_swiss_byes(session: AsyncSession, stage_id: int, stage_item_id: int | None) -> None:
    await _byes.delete_scope(session, stage_id, stage_item_id)


async def stopped_scopes(session: AsyncSession, stage_ids: Collection[int]) -> set[Scope]:
    """Every scope of the given stages that ran out of pairings."""
    if not stage_ids:
        return set()
    result = await session.execute(
        sa.select(SwissStoppedScope.stage_id, SwissStoppedScope.stage_item_id).where(
            SwissStoppedScope.stage_id.in_(stage_ids)
        )
    )
    return {(stage_id, stage_item_id) for stage_id, stage_item_id in result.all()}


async def mark_swiss_scope_stopped(session: AsyncSession, stage_id: int, stage_item_id: int | None) -> None:
    await _stopped.mark(session, stage_id, stage_item_id)


async def clear_swiss_scope_stopped(session: AsyncSession, stage_id: int, stage_item_id: int | None) -> None:
    await _stopped.delete_scope(session, stage_id, stage_item_id)
