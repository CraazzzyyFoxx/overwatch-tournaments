"""State transitions and scheduling queries for per-account rank collectors."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Protocol

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.social import SocialProvider
from shared.core.tournament_state import FINISHED_STATUSES
from shared.observability import publish_message
from shared.observability.broker import require_broker
from shared.repository.ranks import (
    RankAccountStateRepository,
    RankFetchLogRepository,
    compute_per_tick,
    jittered_interval,
    workspace_account_ids,
)
from shared.schemas.settings import RankCollectionConfig

PENDING_TTL_SECONDS = 15 * 60
NOT_FOUND_INTERVAL_FACTOR = 8
MAX_BACKOFF_SECONDS = 6 * 60 * 60
MANUAL_PRIORITY_TIER = 2
FETCH_LOG_PURGE_BATCH = 5000
_INACTIVE_TOURNAMENT_STATUSES = tuple(sorted(status.value for status in FINISHED_STATUSES))


class _Observation(Protocol):
    @property
    def is_ranked(self) -> bool: ...


def changed_rank[T: _Observation](observed: T, latest: T | None) -> T | None:
    """The row to append, if any: a rank that differs from the last row; unranked only when it ends a ranked series."""
    if observed.is_ranked:
        return observed if observed != latest else None
    return observed if latest is not None and latest.is_ranked else None


def mark_ok(state: Any, *, now: datetime, config: RankCollectionConfig) -> None:
    state.status = enums.RankCollectionStatus.ok.value
    state.last_checked_at = state.last_success_at = now
    state.consecutive_failures = 0
    state.last_error = None
    state.next_eligible_at = now + timedelta(seconds=jittered_interval(config.interval_seconds, config.jitter_fraction))


def mark_not_found(state: Any, *, now: datetime, config: RankCollectionConfig) -> None:
    state.status = enums.RankCollectionStatus.not_found.value
    state.last_checked_at = now
    state.consecutive_failures = 0
    state.last_error = None
    state.next_eligible_at = now + timedelta(
        seconds=jittered_interval(config.interval_seconds * NOT_FOUND_INTERVAL_FACTOR, config.jitter_fraction)
    )


def mark_failure(
    state: Any, *, now: datetime, config: RankCollectionConfig, status: str, error: str | None, transient: bool
) -> None:
    """Exponential backoff; only a permanent failure counts toward ``disabled``."""
    state.last_checked_at = now
    state.last_error = (error or "")[:2000] or None
    state.consecutive_failures = (state.consecutive_failures or 0) + 1
    if not transient and state.consecutive_failures >= config.max_consecutive_failures:
        state.status = enums.RankCollectionStatus.disabled.value
        state.next_eligible_at = None
        return
    # Capped exponent: a transient outage drives the count arbitrarily high and never disables.
    backoff = min(config.backoff_base_seconds * (2 ** min(state.consecutive_failures - 1, 16)), MAX_BACKOFF_SECONDS)
    state.status = str(status)
    state.next_eligible_at = now + timedelta(seconds=backoff)


async def purge_fetch_log(session_factory: Any, *, discipline: str, cutoff: datetime) -> int:
    """Delete a game's ``fetch_log`` rows created before ``cutoff``; returns how many went.

    ``FETCH_LOG_PURGE_BATCH`` rows per transaction: the run at startup may find the backlog of every day no worker
    lived to its daily run.
    """
    deleted = 0
    while True:
        async with session_factory() as session:
            count = await RankFetchLogRepository().delete_older_than(
                session, cutoff, discipline=discipline, limit=FETCH_LOG_PURGE_BATCH
            )
            await session.commit()
        deleted += count
        if count < FETCH_LOG_PURGE_BATCH:
            return deleted


async def enqueue_once(
    request: Any, *, redis: Any, pending: str, force: bool, broker: Any, queue: Any, logger: Any
) -> bool:
    """Reserve one pending fetch per account, undoing the reservation if publishing fails."""
    if force:
        await redis.set(pending, "1", ex=PENDING_TTL_SECONDS)
    elif not await redis.set(pending, "1", nx=True, ex=PENDING_TTL_SECONDS):
        return False
    try:
        await publish_message(
            require_broker(broker),
            request.model_dump(),
            queue,
            logger=logger.bind(social_account_id=request.social_account_id, source=request.source),
        )
    except Exception:
        await redis.delete(pending)
        raise
    return True


@dataclass(frozen=True, slots=True)
class AccountCollection:
    discipline: str
    provider: SocialProvider
    states: RankAccountStateRepository

    async def ensure_state(
        self, session: AsyncSession, social_account_id: int, handle: str, *, external_id: str | None, priority_tier: int
    ) -> models.RankAccountState:
        state = await self.states.get_by_social_account_id(session, social_account_id)
        if state is None:
            return await self.states.create_for_account(
                session,
                discipline=self.discipline,
                social_account_id=social_account_id,
                handle=handle,
                external_id=external_id,
                priority_tier=priority_tier,
            )
        return await self.states.bump_priority(session, state, priority_tier)

    async def accounts_of(self, session: AsyncSession, user_ids: Sequence[int]) -> list[tuple[int, str]]:
        acc = models.SocialAccount
        rows = await session.execute(
            sa.select(acc.id, acc.username)
            .where(acc.provider == self.provider, acc.user_id.in_(list(user_ids)))
            .order_by(acc.id)
        )
        return [(row[0], row[1]) for row in rows.all()]

    async def manual_accounts(
        self,
        session: AsyncSession,
        *,
        user_id: int | None,
        social_account_ids: Sequence[int] | None,
        workspace_id: int | None,
        ensure_state: Callable[..., Any],
    ) -> list[tuple[int, str]]:
        acc = models.SocialAccount
        query = sa.select(acc.id, acc.username).where(acc.provider == self.provider)
        if social_account_ids:
            query = query.where(acc.id.in_(list(social_account_ids)))
        if user_id is not None:
            query = query.where(acc.user_id == user_id)
        if workspace_id is not None:
            query = query.where(acc.id.in_(workspace_account_ids(workspace_id, provider=self.provider)))
        accounts = [(row[0], row[1]) for row in (await session.execute(query)).all()]
        for social_account_id, handle in accounts:
            await ensure_state(session, social_account_id, handle, priority_tier=MANUAL_PRIORITY_TIER)
        await session.commit()
        return accounts

    async def _registration_targets(self, session: AsyncSession) -> set[int]:
        reg, tournament, member, acc = (
            models.Registration,
            models.Tournament,
            models.WorkspaceMember,
            models.SocialAccount,
        )
        registrants = (
            sa.select(member.player_id)
            .select_from(reg)
            .join(tournament, tournament.id == reg.tournament_id)
            .join(member, member.id == reg.workspace_member_id)
            .where(
                reg.deleted_at.is_(None),
                tournament.discipline == self.discipline,
                tournament.status.notin_(_INACTIVE_TOURNAMENT_STATUSES),
            )
        )
        return set(
            (
                await session.scalars(
                    sa.select(acc.id).where(acc.provider == self.provider, acc.user_id.in_(registrants))
                )
            ).all()
        )

    async def seed(self, session: AsyncSession, config: RankCollectionConfig, *, external_id: Any) -> int:
        if config.scope == "all":
            return await self.states.bulk_seed_missing(
                session,
                discipline=self.discipline,
                provider=self.provider,
                external_id=external_id,
                interval_seconds=config.interval_seconds,
                tagged_only=False,
            )
        targets = await self._registration_targets(session)
        await self.states.demote_tier1_not_in(session, targets, discipline=self.discipline)
        if not targets:
            return 0
        await self.states.promote_tier0_in(session, targets, discipline=self.discipline)
        return await self.states.bulk_seed_missing(
            session,
            discipline=self.discipline,
            provider=self.provider,
            external_id=external_id,
            interval_seconds=config.interval_seconds,
            target_ids=targets,
            priority_tier=1,
        )

    async def count_in_scope(self, session: AsyncSession, scope: str) -> int:
        """Non-disabled accounts in ``scope``: the pacing base (the whole population, not the due subset)."""
        state = models.RankAccountState
        query = (
            sa.select(sa.func.count())
            .select_from(state)
            .where(state.discipline == self.discipline, state.status != enums.RankCollectionStatus.disabled.value)
        )
        if scope == "registrations_only":
            query = query.where(state.priority_tier > 0)
        return int(await session.scalar(query) or 0)

    async def claim(
        self,
        session: AsyncSession,
        config: RankCollectionConfig,
        total: int,
        *,
        tick_seconds: int,
        rate_limit_per_minute: int,
        now: Callable[[], datetime],
        max_batch: int | None = None,
    ) -> tuple[int, list[int]]:
        """Commit the due IDs before publishing; the logged pace is independent of the transport's batch cap."""
        limit = (
            compute_per_tick(
                total,
                interval_seconds=config.interval_seconds,
                tick_seconds=tick_seconds,
                rate_limit_per_minute=rate_limit_per_minute,
                batch_size=config.batch_size,
                max_per_tick=config.max_per_tick,
            )
            if config.auto_pace
            else config.batch_size
        )
        due = await self.states.claim_due(
            session,
            discipline=self.discipline,
            limit=limit if max_batch is None else min(limit, max_batch),
            scope=config.scope,
            interval_seconds=config.interval_seconds,
            jitter_fraction=config.jitter_fraction,
            now=now(),
        )
        ids = [state.social_account_id for state in due]
        await session.commit()
        return limit, ids
