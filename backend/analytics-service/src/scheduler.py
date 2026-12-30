"""APScheduler jobs for the analytics worker.

- ``analytics_late_changes`` — every 5 minutes, starts a compute job for each finished tournament whose logs or
  results changed after its last one (:mod:`src.worker.late_changes`).

Wired into :mod:`serve` via ``register_jobs(broker)``; the FastStream worker
keeps the scheduler alive for its lifetime.
"""

from __future__ import annotations

from datetime import UTC

from apscheduler.schedulers.asyncio import AsyncIOScheduler

from src.worker.late_changes import recompute_late_changes


def register_jobs() -> AsyncIOScheduler:
    """Create an :class:`AsyncIOScheduler` with the analytics jobs."""
    scheduler = AsyncIOScheduler(timezone=UTC)
    scheduler.add_job(
        recompute_late_changes, "interval", minutes=5, id="analytics_late_changes", max_instances=1, coalesce=True
    )
    return scheduler
