"""The best fresh Marvel Rivals rank across a player's accounts stands for every role."""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.social import SocialProvider
from shared.models.identity.social import SocialAccount
from shared.models.ranks.rank import RankAccountState, UserRankSnapshot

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


def _latest(user_ids: Any) -> Any:
    """Pick each account's latest snapshot before filtering so an unranked row clears its old rank."""
    snap = UserRankSnapshot
    return (
        sa.select(
            snap.social_account_id,
            snap.handle,
            snap.rank_value,
            snap.division,
            snap.tier,
            snap.is_ranked,
            snap.captured_at,
            snap.id.label("snapshot_id"),
        )
        .where(
            snap.discipline == DISCIPLINE,
            snap.social_account_id.in_(sa.select(SocialAccount.id).where(SocialAccount.user_id.in_(user_ids))),
        )
        .ext(distinct_on(snap.social_account_id))
        .order_by(snap.social_account_id, snap.captured_at.desc(), snap.id.desc())
        .subquery("marvel_rivals_latest")
    )


def _ranked_fresh(latest: Any) -> list[sa.ColumnElement[bool]]:
    # Snapshots are written only on change, so freshness follows the last successful poll.
    return [
        SocialAccount.provider == SocialProvider.MARVEL_RIVALS,
        RankAccountState.discipline == DISCIPLINE,
        RankAccountState.last_success_at >= sa.func.now() - MAX_AGE,
        latest.c.is_ranked.is_(True),
        latest.c.rank_value.is_not(None),
    ]


async def native_ranks(session: AsyncSession, user_ids: Sequence[int]) -> dict[int, dict[str, int]]:
    if not user_ids:
        return {}
    latest = _latest(user_ids)
    rows = await session.execute(
        sa.select(SocialAccount.user_id, latest.c.rank_value)
        .select_from(SocialAccount)
        .join(latest, latest.c.social_account_id == SocialAccount.id)
        .join(RankAccountState, RankAccountState.social_account_id == SocialAccount.id)
        .where(*_ranked_fresh(latest))
    )
    return best_per_user((row[0], row[1]) for row in rows)


def latest_rank_rows(members: Any, game: str) -> Any:
    """The admin overview's SQL twin of ``native_ranks``: one row per account and role, with the UID as handle."""
    latest = _latest(sa.select(members.c.player_id))
    role_rows = sa.values(sa.column("role", sa.String), name=f"rank_native_roles_{game}").data([(r,) for r in roles()])
    return (
        sa.select(
            SocialAccount.user_id.label("user_id"),
            latest.c.handle,
            sa.cast(sa.null(), sa.String(16)).label("platform"),
            role_rows.c.role,
            latest.c.rank_value,
            latest.c.division,
            latest.c.tier,
            latest.c.captured_at,
            latest.c.snapshot_id,
        )
        .select_from(SocialAccount)
        .join(latest, latest.c.social_account_id == SocialAccount.id)
        .join(RankAccountState, RankAccountState.social_account_id == SocialAccount.id)
        .join(role_rows, sa.true())
        .where(*_ranked_fresh(latest))
        .cte(f"rank_native_latest_{game}")
    )
