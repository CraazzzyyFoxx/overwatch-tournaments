"""The best fresh Marvel Rivals rank across a player's accounts stands for every role."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.social import SocialProvider
from shared.disciplines.rank_queries import RankQueries

__all__ = ("DISCIPLINE", "MAX_AGE", "best_per_user", "latest_rank_rows", "native_ranks", "roles")

DISCIPLINE = "marvel_rivals"
MAX_AGE = timedelta(days=30)


def roles() -> tuple[str, ...]:
    from shared.disciplines.marvel_rivals import SPEC

    return tuple(role.code for role in SPEC.rated_dimension.roles)


def best_per_user(rows: Iterable[tuple[int, int]]) -> dict[int, dict[str, int]]:
    best: dict[int, int] = {}
    for user_id, value in rows:
        if value > best.get(user_id, -1):
            best[user_id] = value
    role_codes = roles()
    return {user_id: dict.fromkeys(role_codes, value) for user_id, value in best.items()}


_queries = RankQueries(DISCIPLINE, SocialProvider.MARVEL_RIVALS, MAX_AGE)


async def native_ranks(
    session: AsyncSession, user_ids: Sequence[int], since: datetime | None = None
) -> dict[int, dict[str, int]]:
    if not user_ids:
        return {}
    rows = await session.execute(_queries.native(user_ids, since))
    return best_per_user((row[0], row[1]) for row in rows)


def latest_rank_rows(members: Any, game: str) -> Any:
    """The admin overview's SQL twin of ``native_ranks``: one row per account and role, with the UID as handle."""
    return _queries.admin(members, game, roles())
