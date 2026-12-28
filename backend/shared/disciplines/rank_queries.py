"""Fresh native account ranks for player lookups and the admin overview."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import distinct_on

from shared.core.social import SocialProvider
from shared.models.identity.social import SocialAccount
from shared.models.ranks.rank import RankAccountState, UserRankSnapshot


def held_since(since: datetime, *filters: sa.ColumnElement[bool]) -> sa.Subquery:
    """The ranked snapshots in force at any moment since ``since`` (``social_account_id, handle, role, rank_value``).

    A row is a change, not a poll: it holds until its series' next row, the newest one until the account's last
    successful poll. So a rank reached before ``since`` and still held then counts.
    """
    snap = UserRankSnapshot
    row = (
        sa.select(
            snap.social_account_id,
            snap.handle,
            snap.role,
            snap.rank_value,
            snap.is_ranked,
            snap.captured_at,
            sa.func.lead(snap.captured_at)
            .over(
                partition_by=(snap.social_account_id, snap.role, snap.platform, snap.queue),
                order_by=(snap.captured_at, snap.id),
            )
            .label("replaced_at"),
        )
        .where(*filters)
        .subquery("series")
    )
    # GREATEST skips NULLs: an account without a state row still held its rank when it was captured.
    held_until = sa.func.coalesce(
        row.c.replaced_at, sa.func.greatest(RankAccountState.last_success_at, row.c.captured_at)
    )
    return (
        sa.select(row.c.social_account_id, row.c.handle, row.c.role, row.c.rank_value)
        .select_from(row)
        .outerjoin(RankAccountState, RankAccountState.social_account_id == row.c.social_account_id)
        .where(row.c.is_ranked.is_(True), row.c.rank_value.is_not(None), held_until >= since)
        .subquery("held")
    )


@dataclass(frozen=True, slots=True)
class RankQueries:
    discipline: str
    provider: SocialProvider
    max_age: timedelta
    queue: str | None = None

    def _filters(self, user_ids: Any) -> list[sa.ColumnElement[bool]]:
        snap = UserRankSnapshot
        filters = [snap.discipline == self.discipline]
        if self.queue is not None:
            filters.append(snap.queue == self.queue)
        filters.append(
            snap.social_account_id.in_(sa.select(SocialAccount.id).where(SocialAccount.user_id.in_(user_ids)))
        )
        return filters

    def _latest(self, user_ids: Any) -> Any:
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
            .where(*self._filters(user_ids))
            .ext(distinct_on(snap.social_account_id))
            .order_by(snap.social_account_id, snap.captured_at.desc(), snap.id.desc())
            .subquery(
                f"{self.discipline}_{self.queue}_latest" if self.queue is not None else f"{self.discipline}_latest"
            )
        )

    def _ranked_fresh(self, latest: Any) -> list[sa.ColumnElement[bool]]:
        # Snapshots are written only on change, so freshness follows the last successful poll.
        return [
            SocialAccount.provider == self.provider,
            RankAccountState.discipline == self.discipline,
            RankAccountState.last_success_at >= sa.func.now() - self.max_age,
            latest.c.is_ranked.is_(True),
            latest.c.rank_value.is_not(None),
        ]

    def native(self, user_ids: Any, since: datetime | None = None) -> sa.Select:
        """``(user_id, rank_value)`` per account: the rank it has now, or with ``since`` every one held since then."""
        if since is not None:
            held = held_since(since, *self._filters(user_ids))
            return (
                sa.select(SocialAccount.user_id, held.c.rank_value)
                .select_from(SocialAccount)
                .join(held, held.c.social_account_id == SocialAccount.id)
                .where(SocialAccount.provider == self.provider)
            )
        latest = self._latest(user_ids)
        return (
            sa.select(SocialAccount.user_id, latest.c.rank_value)
            .select_from(SocialAccount)
            .join(latest, latest.c.social_account_id == SocialAccount.id)
            .join(RankAccountState, RankAccountState.social_account_id == SocialAccount.id)
            .where(*self._ranked_fresh(latest))
        )

    def admin(self, members: Any, game: str, roles: tuple[str, ...], *, platform: Any = None) -> Any:
        if platform is None:
            platform = sa.cast(sa.null(), sa.String(16))
        latest = self._latest(sa.select(members.c.player_id))
        role_rows = sa.values(sa.column("role", sa.String), name=f"rank_native_roles_{game}").data(
            [(r,) for r in roles]
        )
        return (
            sa.select(
                SocialAccount.user_id.label("user_id"),
                latest.c.handle,
                platform.label("platform"),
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
            .where(*self._ranked_fresh(latest))
            .cte(f"rank_native_latest_{game}")
        )
