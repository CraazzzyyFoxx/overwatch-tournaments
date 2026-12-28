"""LoL's native rank layer: the newest ranked Solo/Duo snapshot of every Riot account a player owns, the best one.

Read from ``rank.rank_snapshot`` (``discipline='lol'``, ``queue='solo'``); an account whose last successful poll is
older than ``MAX_AGE`` counts for nothing. No Flex fallback: a player without a ranked Solo/Duo snapshot has no native
rank. LoL ranks are per player, not per position, so the value stands for every ``position`` role.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.social import SocialProvider
from shared.disciplines.rank_queries import RankQueries
from shared.models.ranks.rank import RankAccountState

__all__ = ("DISCIPLINE", "MAX_AGE", "best_per_user", "latest_rank_rows", "native_ranks", "positions")

DISCIPLINE = "lol"
#: Same freshness rule as Overwatch's ``OW_RANK_MAX_AGE`` (``shared/services/rank_snapshots.py``).
MAX_AGE = timedelta(days=30)


def positions() -> tuple[str, ...]:
    # Imported on call: this module is itself imported lazily by the registry's hooks.
    from shared.disciplines.lol import POSITION

    return tuple(role.code for role in POSITION.roles)


def best_per_user(rows: Iterable[tuple[int, int]]) -> dict[int, dict[str, int]]:
    best: dict[int, int] = {}
    for user_id, value in rows:
        if value > best.get(user_id, -1):
            best[user_id] = value
    return {user_id: dict.fromkeys(positions(), value) for user_id, value in best.items()}


_queries = RankQueries(DISCIPLINE, SocialProvider.RIOT, MAX_AGE, queue="solo")


async def native_ranks(
    session: AsyncSession, user_ids: Sequence[int], since: datetime | None = None
) -> dict[int, dict[str, int]]:
    if not user_ids:
        return {}
    rows = await session.execute(_queries.native(list(user_ids), since))
    return best_per_user((row[0], row[1]) for row in rows.all())


def latest_rank_rows(members: Any, game: str) -> Any:
    """The admin overview's SQL twin of ``native_ranks`` (``DisciplineSpec.native_rank_rows``): one row per account and
    position, ``platform`` = the account's LoL platform (``euw1``)."""
    return _queries.admin(members, game, positions(), platform=RankAccountState.region)
