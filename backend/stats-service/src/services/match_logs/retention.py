"""Expire failed native jobs only when their raw bytes have no surviving owner.

Linked matches retain the job row itself, not an unusable orphaned S3 object.
Awaiting-link jobs are operator work and are never retention candidates.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from loguru import logger

from shared.observability import observe_scheduled_job
from shared.repository.stats import IngestJobRepository
from shared.services.distributed_lock import (
    DistributedLockUnavailable,
    acquire_distributed_lock,
    release_distributed_lock,
)
from shared.services.scheduler import IntervalScheduler
from src.core import db
from src.core.config import settings
from src.services.match_logs.binary import binary_match_logs

__all__ = ("purge_expired_failed_logs", "shutdown_scheduler", "start_scheduler")

LEADER_LOCK_KEY = "log_processing:retention:leader"
TICK_SECONDS = 3600
BATCH_SIZE = 100

_scheduler = IntervalScheduler(job_id="failed_match_log_retention", label="Failed match-log retention")
_repo = IngestJobRepository()


async def _try_lock(session: Any, ref: str) -> bool:
    """Upload takes object-then-job locks; retention never waits in the inverse order."""
    return bool(
        await session.scalar(sa.text("SELECT pg_try_advisory_xact_lock(hashtext(:key))"), {"key": f"stats.raw:{ref}"})
    )


async def purge_expired_failed_logs(
    *,
    redis: Any,
    s3: Any,
    session_factory: Any = db.async_session_maker,
    now: datetime | None = None,
) -> int:
    """Drop one batch of expired failed logs; return how many records went.

    Never raises — a failed tick is logged and the next one picks the rest up.
    """
    try:
        token = await acquire_distributed_lock(
            redis, LEADER_LOCK_KEY, ttl_seconds=TICK_SECONDS, acquire_timeout_seconds=0.5
        )
    except DistributedLockUnavailable:
        return 0

    cutoff = (now or datetime.now(UTC)) - timedelta(days=settings.failed_log_retention_days)
    async with observe_scheduled_job("failed_match_log_retention"):
        try:
            async with session_factory() as session:
                rows = await _repo.claim_expired_failed(session, cutoff=cutoff, limit=BATCH_SIZE)
                purged: list[int] = []
                for job in rows:
                    # Upload takes raw-key then job locks. Never wait here in
                    # the inverse order: a busy key is retried next tick.
                    locked = await _try_lock(session, job.raw_ref)
                    if not locked or await _repo.raw_ref_in_use(session, job.raw_ref, exclude_ids=[job.id]):
                        continue
                    # The document envelope is separately addressed and may be shared; keep it while any other
                    # job (or a match bound to one) still references it.
                    document_ref = job.document_ref
                    keep_document = True
                    if document_ref is not None:
                        if not await _try_lock(session, document_ref):
                            continue
                        keep_document = await _repo.document_ref_in_use(session, document_ref, exclude_ids=[job.id])
                    try:
                        deleted = await binary_match_logs.delete_log(s3, job)
                        if deleted and document_ref is not None and not keep_document:
                            deleted = await s3.delete_object(document_ref)
                    except Exception:
                        logger.exception("Raw delete failed for ingest job {}", job.id)
                        continue
                    if not deleted:
                        continue
                    # Alias misses outlive their log: the foreign key empties their reference to it.
                    await _repo.delete_by_ids(session, [job.id])
                    purged.append(job.id)
                await session.commit()
            if purged:
                logger.info("Failed match-log retention: purged={}", len(purged))
            return len(purged)
        except Exception:
            logger.exception("Failed match-log retention tick failed")
            return 0
        finally:
            await release_distributed_lock(redis, token)


def start_scheduler(*, redis: Any, s3: Any) -> None:
    _scheduler.start(purge_expired_failed_logs, seconds=TICK_SECONDS, kwargs={"redis": redis, "s3": s3})


def shutdown_scheduler() -> None:
    _scheduler.shutdown()
