"""Deadlock's native rank layer: the newest snapshot of every Steam account a player owns, the best ranked one.

Read from ``rank.rank_snapshot`` (``discipline='deadlock'``, one series per account: no role, platform or queue); an
account whose last successful poll is older than ``MAX_AGE`` counts for nothing. Deadlock ranks are per player, so the
value stands for every role of the rated dimension (``agent``).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.social import SocialProvider
from shared.disciplines.rank_queries import RankQueries
from shared.models.identity.social import SocialAccount
from shared.models.ranks.rank import UserRankSnapshot

__all__ = ("DISCIPLINE", "MAX_AGE", "best_per_user", "latest_rank_rows", "native_ranks", "ranks_at", "roles")

DISCIPLINE = "deadlock"
#: Same freshness rule as Overwatch's ``OW_RANK_MAX_AGE`` (``shared/services/rank_snapshots.py``) and LoL's.
MAX_AGE = timedelta(days=30)


def roles() -> tuple[str, ...]:
    # Imported on call: this module is itself imported lazily by the registry's hooks.
    from shared.disciplines.deadlock import SPEC

    return tuple(role.code for role in SPEC.rated_dimension.roles)


def best_per_user(rows: Iterable[tuple[int, int]]) -> dict[int, dict[str, int]]:
    best: dict[int, int] = {}
    for user_id, value in rows:
        if value > best.get(user_id, -1):
            best[user_id] = value
    return {user_id: dict.fromkeys(roles(), value) for user_id, value in best.items()}


_queries = RankQueries(DISCIPLINE, SocialProvider.STEAM, MAX_AGE)


async def native_ranks(
    session: AsyncSession, user_ids: Sequence[int], since: datetime | None = None
) -> dict[int, dict[str, int]]:
    if not user_ids:
        return {}
    rows = await session.execute(_queries.native(list(user_ids), since))
    return best_per_user((row[0], row[1]) for row in rows.all())


async def ranks_at(session: AsyncSession, user_ids: Sequence[int], at: datetime) -> dict[int, int]:
    """The best rank each player held at ``at``: per Steam account the newest row captured by then (a row is written on
    a change, so it holds until the next one), ranked ones only. An account first polled after ``at`` says nothing."""
    if not user_ids:
        return {}
    snap = UserRankSnapshot
    held = (
        sa.select(SocialAccount.user_id, snap.rank_value, snap.is_ranked)
        .join(SocialAccount, SocialAccount.id == snap.social_account_id)
        .where(
            snap.discipline == DISCIPLINE,
            snap.captured_at <= at,
            SocialAccount.provider == SocialProvider.STEAM,
            SocialAccount.user_id.in_(list(user_ids)),
        )
        .ext(distinct_on(snap.social_account_id))
        .order_by(snap.social_account_id, snap.captured_at.desc(), snap.id.desc())
        .subquery("deadlock_held")
    )
    rows = await session.execute(
        sa.select(held.c.user_id, held.c.rank_value).where(held.c.is_ranked.is_(True), held.c.rank_value.is_not(None))
    )
    best: dict[int, int] = {}
    for user_id, value in rows.all():
        best[user_id] = max(value, best.get(user_id, value))
    return best


def latest_rank_rows(members: Any, game: str) -> Any:
    """The admin overview's SQL twin of ``native_ranks`` (``DisciplineSpec.native_rank_rows``): one row per account and
    role, ``handle`` = the Steam account id, no platform."""
    return _queries.admin(members, game, roles())
