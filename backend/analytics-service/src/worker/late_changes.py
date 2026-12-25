"""Compute jobs for finished tournaments that changed after their last one.

``tournament_events`` covers the completion itself. Nothing announces what comes later -- a log uploaded, bound by hand
or read again, a corrected result -- so a tick asks the database which tournaments are behind. It reads state, not
events: a change that lands while a job runs, while the worker restarts or while another tournament holds the
workspace's slot is still there on the next tick.
"""

from __future__ import annotations

import logging
from collections.abc import Collection, Sequence
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.tournament_state import FINISHED_STATUSES
from shared.disciplines import DISCIPLINES
from shared.domain.workspace_tier import VERIFIED_STATUSES
from shared.jobs import JobConflict
from shared.observability import observe_scheduled_job
from src.core import db
from src.core.analytics_exports import supports_analytics
from src.core.jobs import (
    JOB_KIND_COMPUTE,
    JOB_STATUS_FAILED,
    JOB_STATUS_PENDING,
    JOB_STATUS_RUNNING,
    create_analytics_job,
    job_runtime,
)
from src.worker.job_realtime import emit_job_event
from src.worker.job_runner import runner_service

logger = logging.getLogger(__name__)

__all__ = ("close_abandoned_jobs", "recompute_late_changes", "stale_tournaments")

#: Logs arrive in batches: one run once nothing has changed for this long, not one per log.
QUIET = timedelta(minutes=10)
#: The backfill CLI writes no job row, so an old tournament it computed looks never computed: only recent changes count.
LOOKBACK = timedelta(days=7)
#: Failed runs after one change before only a new change, or a person, starts another.
MAX_FAILURES = 3
#: Past this an active job this process is not running is dead: its message left the queue after an hour
#: (``ANALYTICS_JOB_QUEUE``'s TTL) and there is no second worker.
ABANDONED_AFTER = timedelta(hours=2)


async def stale_tournaments(session: AsyncSession, now: datetime) -> Sequence[Any]:
    """``(id, workspace_id)`` of the finished tournaments whose logs or results are newer than their last full compute
    job, longest-waiting first."""
    encounter, log, job = models.Encounter, models.IngestJob, models.AnalyticsJob
    changes = sa.union_all(
        # ``finished_at`` moves with every (re)processing of a log, so binding an old upload by hand counts too.
        sa.select(encounter.tournament_id, log.finished_at.label("at"))
        .join(models.StatsMatch, models.StatsMatch.encounter_id == encounter.id)
        .join(log, log.id == models.StatsMatch.ingest_job_id),
        sa.select(encounter.tournament_id, encounter.confirmed_at),
    ).subquery()
    last = (
        sa.select(changes.c.tournament_id, sa.func.max(changes.c.at).label("at"))
        .where(changes.c.at > now - LOOKBACK)
        .group_by(changes.c.tournament_id)
        .subquery()
    )
    runs = (
        sa.select(sa.func.count())
        .where(
            job.tournament_id == last.c.tournament_id,
            job.kind == JOB_KIND_COMPUTE,
            # A run of named algorithms (``rpc.analytics.points``) leaves the others behind. "All" is JSON null.
            sa.func.coalesce(sa.cast(job.algorithms, sa.Text), "null") == "null",
            job.created_at > last.c.at,
        )
        .correlate(last)
    )
    result = await session.execute(
        sa.select(models.Tournament.id, models.Tournament.workspace_id)
        .join(last, last.c.tournament_id == models.Tournament.id)
        .join(models.Workspace, models.Workspace.id == models.Tournament.workspace_id)
        .where(
            last.c.at <= now - QUIET,
            models.Tournament.status.in_(FINISHED_STATUSES),
            models.Tournament.is_hidden.is_(False),
            models.Tournament.discipline.in_([code for code in DISCIPLINES if supports_analytics(code)]),
            models.Workspace.verification_status.in_(VERIFIED_STATUSES),
            runs.where(job.status != JOB_STATUS_FAILED).scalar_subquery() == 0,
            runs.where(job.status == JOB_STATUS_FAILED).scalar_subquery() < MAX_FAILURES,
        )
        .order_by(last.c.at)
    )
    return result.all()


async def close_abandoned_jobs(session: AsyncSession, now: datetime, *, running: Collection[int]) -> None:
    """Fail the active jobs nobody runs any more. Each one holds its workspace's only slot, against the button too.

    Age alone does not prove it: a job in ``running`` is still writing, and a second run would race it.
    """
    job = models.AnalyticsJob
    abandoned = await session.scalars(
        sa.select(job).where(
            job.status.in_((JOB_STATUS_PENDING, JOB_STATUS_RUNNING)),
            job.created_at < now - ABANDONED_AFTER,
            job.id.not_in(list(running)),
        )
    )
    error = "The worker stopped before this job finished; closed automatically."
    for row in abandoned.all():
        await job_runtime.mark_failed(session, row.id, error=error)
        await emit_job_event(
            session,
            job_id=row.id,
            workspace_id=row.workspace_id,
            tournament_id=row.tournament_id,
            kind=row.kind,
            status=JOB_STATUS_FAILED,
            progress=row.progress,
            error=error,
            actor_user_id=row.requested_by_user_id,
        )
        logger.warning("Closed abandoned analytics job %d of tournament %d", row.id, row.tournament_id)
    await session.commit()


async def recompute_late_changes() -> None:
    """One tick: free the slots of dead jobs, then start a compute job for every tournament that is behind."""
    async with observe_scheduled_job("analytics_late_changes"), db.async_session_maker() as session:
        now = datetime.now(UTC)
        await close_abandoned_jobs(session, now, running=runner_service.running)
        for tournament_id, workspace_id in await stale_tournaments(session, now):
            try:
                job = await create_analytics_job(
                    session,
                    workspace_id=workspace_id,
                    tournament_id=tournament_id,
                    kind=JOB_KIND_COMPUTE,
                    algorithms=None,
                    requested_by_user_id=None,
                )
            except JobConflict:
                continue  # the workspace's slot is taken; the tournament is still behind on the next tick
            logger.info("Tournament %d changed after its last analytics run: created job %d", tournament_id, job.id)
