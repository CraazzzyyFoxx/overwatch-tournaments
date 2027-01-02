"""APScheduler trigger for OverFast rank collection.

The scheduler only *selects and enqueues* due battle tags — the actual HTTP
fetches happen in the worker. It runs in the FastAPI process; a Redis leader
lock ensures only one replica enqueues per tick. The tick cadence is fixed; the
effective per-tag cadence is governed by ``next_eligible_at`` (set from the
admin-configured ``interval_seconds``), so changing the interval needs no
restart.
"""

from __future__ import annotations

import math
from datetime import UTC, datetime, timedelta
from typing import Any

from loguru import logger

from shared.disciplines.rank_collection import purge_fetch_log
from shared.observability import observe_scheduled_job
from shared.repository.ranks import compute_per_tick
from shared.schemas.events import FetchRankEvent
from shared.services.distributed_lock import (
    DistributedLockUnavailable,
    acquire_distributed_lock,
    release_distributed_lock,
)
from shared.services.scheduler import IntervalScheduler
from shared.services.settings_provider import settings_provider

from . import character_rates, metrics, runtime, service, tasks

SCHEDULER_TICK_SECONDS = 60
LEADER_LOCK_KEY = "ow_rank:scheduler:leader"
LEADER_LOCK_TTL_SECONDS = SCHEDULER_TICK_SECONDS * 2

# ``fetch_log`` is a task feed, not an archive: the admin page reads the newest
# rows and the health dashboard the last 24 hours. A week keeps a weekend
# incident inspectable on Monday; beyond that the rows only cost disk (a
# million of them, 180 MB, on a production restore).
FETCH_LOG_RETENTION = timedelta(days=7)
FETCH_LOG_PURGE_TICK_SECONDS = 24 * 60 * 60

_scheduler = IntervalScheduler(job_id="ow_rank_collection", label="OverFast rank")
_purge_scheduler = IntervalScheduler(job_id="ow_rank_fetch_log_purge", label="OverFast fetch-log purge")
_rates_scheduler = IntervalScheduler(job_id="ow_character_rates", label="OverFast hero rates")


async def run_collection_tick(
    *,
    redis: Any | None = None,
    broker: Any | None = None,
    session_factory: Any | None = None,
) -> int:
    """One scheduling pass: enqueue due tags. Returns how many were enqueued."""
    redis_client = redis or runtime.redis()
    session_factory = session_factory or runtime.session_factory()

    try:
        token = await acquire_distributed_lock(
            redis_client,
            LEADER_LOCK_KEY,
            ttl_seconds=LEADER_LOCK_TTL_SECONDS,
            acquire_timeout_seconds=0.5,
        )
    except DistributedLockUnavailable:
        return 0  # another replica holds leadership this tick

    async with observe_scheduled_job("ow_rank_collection"):
        try:
            seeded = 0
            total_in_scope = 0
            limit = 0
            async with session_factory() as session:
                cfg = await settings_provider.get_rank_collection_config(session)
                # Export freshness before the enabled-check returns: an alert needs
                # to tell "paused on purpose" from "quietly stopped collecting".
                metrics.RANK_COLLECTION_ENABLED.set(1 if cfg.enabled else 0)
                newest = await service.last_success_at(session)
                metrics.RANK_COLLECTION_LAST_SUCCESS_TIMESTAMP.set(newest.timestamp() if newest else 0)
                if not cfg.enabled:
                    logger.debug("OverFast rank collection disabled; skipping tick")
                    return 0
                if cfg.scope == "all":
                    seeded = await service.seed_states_for_all_battle_tags(
                        session, interval_seconds=cfg.interval_seconds
                    )
                else:
                    seeded = await service.seed_states_from_registrations(
                        session,
                        interval_seconds=cfg.interval_seconds,
                        extra_accounts=cfg.extra_accounts_per_registration,
                    )

                if cfg.auto_pace:
                    total_in_scope = await service.count_in_scope(session, scope=cfg.scope)
                    limit = compute_per_tick(
                        total_in_scope,
                        interval_seconds=cfg.interval_seconds,
                        tick_seconds=SCHEDULER_TICK_SECONDS,
                        rate_limit_per_minute=cfg.rate_limit_per_minute,
                        batch_size=cfg.batch_size,
                        max_per_tick=cfg.max_per_tick,
                    )
                else:
                    limit = cfg.batch_size

                due = await service.select_and_claim_due(
                    session,
                    limit=limit,
                    scope=cfg.scope,
                    interval_seconds=cfg.interval_seconds,
                    jitter_fraction=cfg.jitter_fraction,
                )
                items = [(s.social_account_id, s.handle) for s in due]
                await session.commit()

            # Coverage stretches past the configured interval when the population is
            # larger than the rate budget allows; surface it rather than failing.
            effective_interval = cfg.interval_seconds
            if cfg.auto_pace and limit > 0 and total_in_scope > 0:
                effective_interval = math.ceil(total_in_scope / limit) * SCHEDULER_TICK_SECONDS
                if effective_interval > cfg.interval_seconds:
                    logger.warning(
                        "OverFast rank collection rate-bound: in_scope={} per_tick={} "
                        "effective_interval={}s exceeds configured {}s (raise "
                        "rate_limit_per_minute/batch_size or narrow scope)",
                        total_in_scope,
                        limit,
                        effective_interval,
                        cfg.interval_seconds,
                    )

            enqueued = 0
            for social_account_id, battle_tag in items:
                event = FetchRankEvent(
                    social_account_id=social_account_id,
                    battle_tag=battle_tag,
                    source="scheduled",
                )
                if await tasks.enqueue_fetch(event, priority=False, broker=broker, redis=redis_client):
                    enqueued += 1
            logger.info(
                "OverFast rank tick: scope={} in_scope={} seeded={} per_tick={} due={} enqueued={} "
                "effective_interval={}s",
                cfg.scope,
                total_in_scope,
                seeded,
                limit,
                len(items),
                enqueued,
                effective_interval,
            )
            return enqueued
        except Exception:
            logger.exception("OverFast rank collection tick failed")
            return 0
        finally:
            await release_distributed_lock(redis_client, token)


async def run_fetch_log_purge(*, session_factory: Any | None = None) -> int:
    """Drop ``fetch_log`` rows older than ``FETCH_LOG_RETENTION``; returns the count.

    No leader lock: the delete is idempotent, and two replicas racing for the
    same rows just split them.
    """
    session_factory = session_factory or runtime.session_factory()
    async with observe_scheduled_job("ow_rank_fetch_log_purge"):
        try:
            deleted = await purge_fetch_log(
                session_factory, discipline=service.DISCIPLINE, cutoff=datetime.now(UTC) - FETCH_LOG_RETENTION
            )
            if deleted:
                logger.info("OverFast fetch_log purge: dropped {} rows older than {}", deleted, FETCH_LOG_RETENTION)
            return deleted
        except Exception:
            logger.exception("OverFast fetch_log purge failed")
            return 0


def start_scheduler() -> None:
    _scheduler.start(run_collection_tick, seconds=SCHEDULER_TICK_SECONDS)
    _purge_scheduler.start(run_fetch_log_purge, seconds=FETCH_LOG_PURGE_TICK_SECONDS, run_now=True)
    _rates_scheduler.start(character_rates.run_tick, seconds=character_rates.TICK_SECONDS)


def shutdown_scheduler() -> None:
    _scheduler.shutdown()
    _purge_scheduler.shutdown()
    _rates_scheduler.shutdown()
