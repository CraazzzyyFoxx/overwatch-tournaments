from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import sqlalchemy as sa
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core.errors import BaseAPIException
from shared.jobs import JobService, Retry, Status, Unlimited
from shared.observability import observe_scheduled_job
from shared.repository import (
    TournamentComputationJobRepository,
    TournamentRecalculationStateRepository,
)
from shared.rpc.common import http_error
from shared.services.tournament.computation import (
    ACTIVE_STATUSES,
    create_job,
    dispatch_job,
)
from src.core import db

JobKind = Literal["bracket", "standings"]
JobStatus = Literal["pending", "running", "succeeded", "failed", "superseded"]
FailureDisposition = Literal["retry", "failed", "refused", "ignored"]

TERMINAL_STATUSES = ("succeeded", "failed", "superseded")
MAX_ATTEMPTS = 3
#: How long ``purge_finished_jobs`` keeps terminal jobs (the admin job list) before deleting them.
FINISHED_RETENTION = timedelta(days=30)
PURGE_BATCH = 5000
#: An active job nobody wrote for this long lost its message or its worker. Longer than any part of an execution that
#: does not hold the job's row lock.
STALE_AFTER = timedelta(minutes=5)
#: An organizer's bracket command this old is failed, not run: the stage has moved on without it.
BRACKET_EXPIRES_AFTER = timedelta(days=1)
RECOVERY_BATCH = 100


def failure_message(exc: Exception) -> str:
    """``job.error`` text, in English. The admin UI says a refusal by the code ``refusal_json`` keeps.

    A domain refusal is a sentence meant for the admin; anything else is a bug,
    named by type. The traceback stays in the log (``logger.exception``).
    """
    if not isinstance(exc, BaseAPIException):
        return f"{type(exc).__name__}: {exc}"
    detail = exc.detail
    if isinstance(detail, dict) and detail.get("code") and detail.get("message"):
        return f"{detail['code']}: {detail['message']}"
    message, _ = http_error(exc)
    return message


def is_refusal(exc: Exception) -> bool:
    """A 4xx domain refusal gives the same answer on every attempt: not a worker failure."""
    return isinstance(exc, BaseAPIException) and exc.status_code < 500


def refusal_json(exc: Exception) -> dict[str, Any] | None:
    """``job.result_json`` of a refused job: the codes and values an RPC answer would carry. ``None`` for a crash."""
    if not isinstance(exc, BaseAPIException) or not is_refusal(exc):
        return None
    return {"fields": http_error(exc)[1].get("fields", [])}


def _expire(job: models.TournamentComputationJob, now: datetime) -> bool:
    """Fail an organizer's command that waited too long to still be what they want."""
    if job.kind != "bracket" or job.created_at >= now - BRACKET_EXPIRES_AFTER:
        return False
    job.status = "failed"
    job.error = "The command is over a day old and was not carried out: start it again"
    job.finished_at = now
    return True


class _ComputationJobStore:
    def __init__(self, svc: ComputationJobsService) -> None:
        self._svc = svc

    def status_of(self, job: Any) -> str:
        return str(job.status)

    def attempts_of(self, job: Any) -> int:
        return int(job.attempts)

    async def get(self, session: Any, job_id: Any) -> Any:
        return await self._svc.get_job(session, int(job_id), for_update=True)

    async def set_fields(self, session: Any, job: Any, fields: dict[str, Any]) -> Any:
        del session
        for key, value in fields.items():
            setattr(job, key, value)
        return job


class ComputationJobsService:
    def __init__(
        self,
        *,
        job_repo: TournamentComputationJobRepository = TournamentComputationJobRepository(),
        state_repo: TournamentRecalculationStateRepository = TournamentRecalculationStateRepository(),
    ) -> None:
        self.job_repo = job_repo
        self.state_repo = state_repo
        self.runtime = JobService(
            store=_ComputationJobStore(self),
            concurrency=Unlimited(),
            retry=Retry(max_attempts=MAX_ATTEMPTS, extra_terminal=frozenset({"superseded"})),
        )

    async def get_job(
        self,
        session: AsyncSession,
        job_id: int,
        *,
        for_update: bool = False,
    ) -> models.TournamentComputationJob | None:
        return await self.job_repo.get_job(session, job_id, for_update=for_update)

    async def list_jobs(
        self,
        session: AsyncSession,
        *,
        tournament_id: int | None = None,
        stage_id: int | None = None,
        active_only: bool = False,
        limit: int = 50,
    ) -> list[models.TournamentComputationJob]:
        return list(
            await self.job_repo.list_jobs(
                session,
                tournament_id=tournament_id,
                stage_id=stage_id,
                statuses=ACTIVE_STATUSES if active_only else None,
                limit=limit,
            )
        )

    async def _ensure_recalculation_state(
        self,
        session: AsyncSession,
        tournament_id: int,
        *,
        increment: bool,
    ) -> models.TournamentRecalculationState:
        state = await self.state_repo.ensure_locked(session, tournament_id, increment=increment)
        if state is None:
            raise RuntimeError(f"Failed to create recalculation state for tournament {tournament_id}")
        return state

    async def _create_standings_job_for_state(
        self,
        session: AsyncSession,
        state: models.TournamentRecalculationState,
        *,
        requested_by_user_id: int | None = None,
    ) -> models.TournamentComputationJob | None:
        if state.completed_generation >= state.requested_generation:
            return None
        return await create_job(
            session,
            kind="standings",
            operation="recalculate",
            tournament_id=state.tournament_id,
            stage_id=None,
            stage_item_id=None,
            payload={"generation": int(state.requested_generation)},
            requested_by_user_id=requested_by_user_id,
            idempotency_key=f"standings:{state.tournament_id}",
        )

    async def request_standings_recalculation(
        self,
        session: AsyncSession,
        tournament_id: int,
        *,
        requested_by_user_id: int | None = None,
    ) -> models.TournamentComputationJob:
        state = await self._ensure_recalculation_state(session, tournament_id, increment=True)
        job = await self._create_standings_job_for_state(
            session,
            state,
            requested_by_user_id=requested_by_user_id,
        )
        if job is None:
            raise RuntimeError(f"Failed to schedule standings recalculation for tournament {tournament_id}")
        return job

    async def request_followup_standings_job(
        self,
        session: AsyncSession,
        tournament_id: int,
    ) -> models.TournamentComputationJob | None:
        state = await self._ensure_recalculation_state(session, tournament_id, increment=False)
        return await self._create_standings_job_for_state(session, state)

    async def claim_job(
        self,
        session: AsyncSession,
        job_id: int,
        *,
        kind: JobKind,
        redelivered: bool = False,
    ) -> models.TournamentComputationJob | None:
        """Start an attempt; ``None`` when this delivery has nothing to do. ``redelivered`` is the broker's flag.

        The ``started_at`` it stamps is the attempt's claim: ``get_claimed_job`` and ``mark_job_failed`` take it."""
        job = await self.get_job(session, job_id, for_update=True)
        if job is None or job.kind != kind or job.status in TERMINAL_STATUSES:
            return None
        if job.status == "running" and not redelivered and job.started_at > datetime.now(UTC) - STALE_AFTER:
            # A second message of a job another worker just started (recovery sent it while the first one was
            # queued). Only a redelivery, or silence, means that worker is gone.
            return None
        if _expire(job, datetime.now(UTC)):
            await session.commit()
            return None
        if job.status == "running" and job.attempts >= MAX_ATTEMPTS:
            # Every attempt ended in a redelivery, not a failure: the worker died mid-job (an OOM kill does
            # that). The queues have no delivery limit, so this is the only place that stops the loop.
            job.status = "failed"
            job.error = f"Worker stopped during all {MAX_ATTEMPTS} attempts"
            job.finished_at = datetime.now(UTC)
            await session.commit()
            return None
        # A redelivered message can legitimately find a running job after the previous
        # worker crashed. Should that worker be alive after all, the new ``started_at``
        # takes the job away from it: it can no longer finish or fail this attempt.
        job.status = "running"
        job.started_at = datetime.now(UTC)
        job.finished_at = None
        job.error = None
        job.result_json = None
        job.attempts += 1
        await session.commit()
        return job

    async def get_claimed_job(
        self, session: AsyncSession, job_id: int, claimed_at: datetime | None
    ) -> models.TournamentComputationJob | None:
        """The job, locked, while the attempt claimed at ``claimed_at`` still owns it; ``None`` once another one does."""
        job = await self.get_job(session, job_id, for_update=True)
        return job if job is not None and job.status == "running" and job.started_at == claimed_at else None

    async def standings_due(self, session: AsyncSession, tournament_id: int) -> bool:
        """Whether a committed change is not in the standings yet."""
        state = models.TournamentRecalculationState
        return bool(
            await session.scalar(
                sa.select(state.requested_generation > state.completed_generation).where(
                    state.tournament_id == tournament_id
                )
            )
        )

    async def recover_stale(self, session: AsyncSession) -> int:
        """Send a new message for every active job whose own one is gone; returns how many were stale.

        The status stays, so ``claim_job`` sees what it would on a redelivery and its attempt limit still ends a job
        that kills its worker. The touch on ``updated_at`` is what keeps the next tick, here or on another replica,
        from sending it again right away.
        """
        now = datetime.now(UTC)
        stale = await self.job_repo.lock_untouched_since(
            session, statuses=ACTIVE_STATUSES, cutoff=now - STALE_AFTER, limit=RECOVERY_BATCH
        )
        for job in stale:
            if _expire(job, now):
                continue
            job.updated_at = now
            await dispatch_job(session, job)
        await session.commit()
        return len(stale)

    async def mark_job_succeeded(
        self,
        session: AsyncSession,
        job: models.TournamentComputationJob,
        result: dict[str, Any],
    ) -> None:
        job.status = "succeeded"
        job.result_json = result
        job.error = None
        job.finished_at = datetime.now(UTC)

    async def mark_job_failed(
        self,
        session: AsyncSession,
        job_id: int,
        exc: Exception,
        *,
        claimed_at: datetime | None,
    ) -> FailureDisposition:
        job = await self.get_claimed_job(session, job_id, claimed_at)
        if job is None:
            return "ignored"
        error = failure_message(exc)[:4000]
        if is_refusal(exc):
            # Retrying cannot change the answer, and dead-lettering it pages ops for
            # an admin's input (RabbitMQDLQMessagesGrowing): fail now, ack the message.
            job.status = "failed"
            job.error = error
            job.result_json = refusal_json(exc)
            job.finished_at = datetime.now(UTC)
            await session.commit()
            return "refused"
        await self.runtime.mark_failed(session, job_id, error=error)
        if job.status == Status.FAILED:
            await session.commit()
            return "failed"
        await dispatch_job(session, job)
        await session.commit()
        return "retry"

    async def complete_standings_generation(
        self,
        session: AsyncSession,
        tournament_id: int,
        generation: int,
    ) -> models.TournamentRecalculationState:
        state = await self._ensure_recalculation_state(session, tournament_id, increment=False)
        state.completed_generation = max(int(state.completed_generation), int(generation))
        return state


jobs_service = ComputationJobsService()


async def recover_stale_computation_jobs(session_factory: Any = db.async_session_maker) -> int:
    """Startup and scheduler entrypoint of ``recover_stale``; safe on every replica."""
    async with observe_scheduled_job("computation_job_recovery"), session_factory() as session:
        count = await jobs_service.recover_stale(session)
    if count:
        logger.warning("Recovered {} stale computation jobs", count)
    return count


async def purge_finished_jobs(session_factory: Any = db.async_session_maker) -> int:
    """Delete terminal jobs older than ``FINISHED_RETENTION``; returns how many went.

    Daily scheduler job. ``PURGE_BATCH`` rows per transaction so no single delete holds locks or bloats WAL for long.
    Pending and running jobs are never purged.
    """
    cutoff = datetime.now(UTC) - FINISHED_RETENTION
    repo = TournamentComputationJobRepository()
    deleted = 0
    while True:
        async with session_factory() as session:
            count = await repo.delete_finished_before(
                session, statuses=TERMINAL_STATUSES, cutoff=cutoff, limit=PURGE_BATCH
            )
            await session.commit()
        deleted += count
        if count < PURGE_BATCH:
            break
    if deleted:
        logger.info("Purged {} finished computation jobs", deleted)
    return deleted
