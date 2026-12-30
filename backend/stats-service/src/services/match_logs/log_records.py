"""Native ingest-job lifecycle. Callers own processing transactions and commits."""

import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.core.errors import BaseAPIException, Refusal
from shared.domain.log_clock import log_clock
from shared.messaging.config import ACHIEVEMENT_EVALUATE_QUEUE, PROCESS_TOURNAMENT_LOGS_QUEUE, ingest_queue
from shared.messaging.outbox import enqueue_outbox_event
from shared.repository.encounter import EncounterGameRepository
from shared.repository.stats import IngestJobRepository
from shared.repository.tournament import EncounterRepository, TournamentRepository
from shared.schemas.events import AchievementEvaluateEvent, ProcessIngestJobEvent, ProcessTournamentLogsEvent
from shared.services.audit import record_admin_audit
from shared.services.stats_evidence import capture_stats_evidence, owner_scopes, stage_stats_evidence
from src.services.match_logs.realtime import emit_logs_updated


def compute_content_hash(raw_bytes: bytes) -> str:
    return hashlib.sha256(raw_bytes).hexdigest()


#: An unbound log older than this is left to an administrator: a confirmed result no longer retries it.
_AWAITING_RETRY_AGE = timedelta(hours=24)
#: How far from a bound log, either way, a log may still be of the same series.
_SERIES_SPAN = timedelta(minutes=90)

#: Plain-text failures and the structured ingest error JSON both fit here; the JSON encoder bounds itself below it.
ERROR_MESSAGE_LIMIT = 16000


async def claim_timestamp(session: AsyncSession, previous: datetime | None) -> datetime:
    """The claim's ``started_at``, read back from the database clock and strictly after the previous claim.

    ``clock_timestamp()`` alone can tie or step back across replicas with skewed clocks, and a late attempt
    is fenced on ``(attempts, started_at)`` -- so every claim must yield a distinct value.
    """
    clock = sa.func.clock_timestamp()
    if previous is not None:
        clock = sa.func.greatest(clock, sa.literal(previous, sa.DateTime(timezone=True)) + timedelta(microseconds=1))
    return await session.scalar(sa.select(clock))


async def reparse_observation(session: AsyncSession, job: models.IngestJob) -> models.StatsMatch | None:
    """Refuse uncertain provenance before retry or any observation replacement."""
    if not job.raw_available:
        raise BaseAPIException(
            status_code=409, detail=Refusal("stats_raw_unavailable", f"stats_raw_unavailable:{job.raw_status}")
        )
    linked = list(
        await session.scalars(sa.select(models.StatsMatch).where(models.StatsMatch.ingest_job_id == job.id).limit(2))
    )
    if len(linked) > 1:
        raise BaseAPIException(
            status_code=409, detail=Refusal("stats_reparse_shared_observations", "stats_reparse_shared_observations")
        )
    observation = linked[0] if linked else None
    if observation is not None:
        if observation.encounter_game_id is None:
            raise BaseAPIException(
                status_code=409,
                detail=Refusal("stats_reparse_unbound_observation", "stats_reparse_unbound_observation"),
            )
        if observation.workspace_id != job.workspace_id or observation.discipline != job.discipline:
            raise BaseAPIException(
                status_code=409, detail=Refusal("stats_reparse_owner_conflict", "stats_reparse_owner_conflict")
            )
    elif job.source_kind == "historical_reference":
        raise BaseAPIException(
            status_code=409, detail=Refusal("stats_reparse_unbound_observation", "stats_reparse_unbound_observation")
        )
    return observation


async def enqueue_ingest_request(
    session: AsyncSession,
    job_id: int,
    *,
    discipline: str,
    correlation_id: str | None = None,
    channel_id: int | None = None,
    message_id: int | None = None,
    missing_events: Sequence[str] = (),
) -> None:
    """Stage the work request on the transaction that made the job (or reset it) pending, on its discipline's queue."""
    await enqueue_outbox_event(
        session,
        ProcessIngestJobEvent(
            ingest_job_id=job_id,
            correlation_id=correlation_id,
            channel_id=channel_id,
            message_id=message_id,
            missing_events=list(missing_events),
            source_service="stats-service",
        ),
        exchange="",
        routing_key=ingest_queue(discipline).name,
    )


@dataclass(frozen=True, slots=True)
class TournamentRequeue:
    discipline: str
    queue: list[int]
    replay: dict[int, int]


class LogRecordsService:
    def __init__(self, *, repo: IngestJobRepository = IngestJobRepository()) -> None:
        self._repo = repo

    async def transition(
        self,
        session: AsyncSession,
        job: models.IngestJob,
        status: models.IngestJobStatus,
        *,
        error_message: str | None = None,
        reset_attempts: bool = False,
        now: datetime | None = None,
        document_ref: str | None = None,
    ) -> None:
        scopes = owner_scopes("job", (job.id,))
        before = await capture_stats_evidence(session, scopes=scopes)
        moment = now or datetime.now(UTC)
        job.status = status
        if document_ref is not None:
            # Set after the before-capture so the audit chain's before state is the committed one.
            job.document_ref = document_ref
        job.updated_at = moment
        job.error_message = error_message[:ERROR_MESSAGE_LIMIT] if error_message else None
        if reset_attempts:
            job.attempts = 0
        if status == models.IngestJobStatus.PROCESSING:
            job.attempts += 1
            job.started_at = await claim_timestamp(session, job.started_at)
            job.finished_at = None
        elif status == models.IngestJobStatus.PENDING:
            # started_at keeps meaning "the most recent attempt began", which the next claim replaces.
            job.finished_at = None
        else:
            job.finished_at = moment
        await session.flush()
        after = await capture_stats_evidence(session, scopes=scopes)
        await stage_stats_evidence(
            session,
            operation="stats.job_transition",
            before=before,
            after=after,
            workspace_id=job.workspace_id,
            entity_type="ingest_job",
            entity_id=job.id,
        )
        await emit_logs_updated(session, job.workspace_id, change=status.value)
        if status == models.IngestJobStatus.PENDING:
            # Every re-pend (retry, tournament requeue, reaper) asks for the work in its own transaction.
            await enqueue_ingest_request(session, job.id, discipline=job.discipline)
        elif status != models.IngestJobStatus.PROCESSING:
            # Only a terminal status moves what ``log_upload_count`` counts. The moment keeps the id unique per
            # transition (``event_outbox.event_id`` is UNIQUE): a retried log reaches the same status again.
            # ponytail: varchar(64) leaves 18 digits for workspace+tournament+job ids; drop the status from the key
            # if ids ever grow past that.
            tournament_id = job.hint_tournament_id or 0
            await enqueue_outbox_event(
                session,
                AchievementEvaluateEvent(
                    event_id=f"achievement:{job.workspace_id}:{tournament_id}:job:{job.id}:{status.value}:"
                    f"{int(moment.timestamp() * 1000)}",
                    workspace_id=job.workspace_id,
                    tournament_id=job.hint_tournament_id,
                    changed_tables=["stats.ingest_job"],
                    source_service="stats-service",
                ),
                exchange="",
                routing_key=ACHIEVEMENT_EVALUATE_QUEUE.name,
            )

    async def set_hints(
        self, session: AsyncSession, job: models.IngestJob, *, encounter_id: int, encounter_game_id: int | None
    ) -> None:
        """Re-point a locked job's encounter hints with its evidence row; the caller owns validation and the commit."""
        scopes = owner_scopes("job", (job.id,))
        before = await capture_stats_evidence(session, scopes=scopes)
        await self._repo.update_hints(session, job, encounter_id=encounter_id, encounter_game_id=encounter_game_id)
        after = await capture_stats_evidence(session, scopes=scopes)
        await stage_stats_evidence(
            session,
            operation="stats.job_hint",
            before=before,
            after=after,
            workspace_id=job.workspace_id,
            entity_type="ingest_job",
            entity_id=job.id,
        )
        # ``update_hints`` is a statement update: keep the loaded row (and what the caller reports) in step.
        job.hint_encounter_id = encounter_id
        job.hint_encounter_game_id = encounter_game_id

    async def revive_orphan(
        self, session: AsyncSession, job: models.IngestJob, *, encounter_id: int, encounter_game_id: int | None
    ) -> bool:
        """Re-point a locked job that has no ``stats.match`` at this encounter (and game) and re-pend it: DONE-orphaned
        (a mix Undo/Cancel deletes the encounter and its match with it), FAILED or AWAITING_LINK (it was first filed
        for the wrong match). PENDING/PROCESSING is left alone: no re-point mid-flight. The caller owns the commit."""
        if job.status not in (
            models.IngestJobStatus.DONE,
            models.IngestJobStatus.FAILED,
            models.IngestJobStatus.AWAITING_LINK,
        ):
            return False
        if await session.scalar(sa.select(sa.exists().where(models.StatsMatch.ingest_job_id == job.id))):
            return False
        if (job.hint_encounter_id, job.hint_encounter_game_id) != (encounter_id, encounter_game_id):
            await self.set_hints(session, job, encounter_id=encounter_id, encounter_game_id=encounter_game_id)
        await self.transition(session, job, models.IngestJobStatus.PENDING, reset_attempts=True)
        return True

    async def retry(
        self,
        session: AsyncSession,
        job_id: int,
        *,
        workspace_id: int,
        encounter_id: int | None = None,
        encounter_game_id: int | None = None,
    ) -> models.IngestJob:
        if encounter_id is not None or encounter_game_id is not None:
            scope = (
                await session.execute(
                    sa.select(
                        models.IngestJob.hint_tournament_id,
                        models.IngestJob.discipline,
                    ).where(models.IngestJob.id == job_id, models.IngestJob.workspace_id == workspace_id)
                )
            ).one_or_none()
            if scope is None:
                raise BaseAPIException(status_code=404, detail="Ingest job not found")
            target = encounter_id
            if target is None:
                target = await session.scalar(
                    sa.select(models.EncounterGame.encounter_id).where(
                        models.EncounterGame.id == encounter_game_id,
                    )
                )
            # A changed FK needs the parent lock before the job lock, just as
            # processing and parent deletion do. Plain retry changes no hints.
            parent = await session.scalar(
                sa.select(models.Encounter.id)
                .where(
                    models.Encounter.id == target,
                    models.Encounter.workspace_id == workspace_id,
                    models.Encounter.tournament_id.is_not_distinct_from(scope.hint_tournament_id),
                    models.Encounter.discipline == scope.discipline,
                )
                .with_for_update(read=True)
            )
            if parent is None:
                raise BaseAPIException(
                    status_code=422, detail=Refusal("stats_upload_hint_conflict", "stats_upload_hint_conflict")
                )
            if (
                encounter_game_id is not None
                and await session.scalar(
                    sa.select(models.EncounterGame.id)
                    .where(
                        models.EncounterGame.id == encounter_game_id,
                        models.EncounterGame.encounter_id == parent,
                        models.EncounterGame.state != "cancelled",
                    )
                    .with_for_update(read=True)
                )
                is None
            ):
                raise BaseAPIException(
                    status_code=422, detail=Refusal("stats_upload_hint_conflict", "stats_upload_hint_conflict")
                )
        job = await self._repo.get_for_update(session, job_id, workspace_id=workspace_id)
        if job is None:
            raise BaseAPIException(status_code=404, detail="Ingest job not found")
        if job.status == models.IngestJobStatus.PROCESSING:
            raise BaseAPIException(status_code=409, detail=Refusal("ingest_busy", "Ingest job is already processing"))
        if job.status == models.IngestJobStatus.DONE:
            # Observations are replaced only by an explicit reparse that names the revision the operator saw.
            raise BaseAPIException(
                status_code=409,
                detail=Refusal("reparse_required", "reparse_required: a done log needs an explicit reparse"),
            )
        linked = await reparse_observation(session, job)
        next_encounter = encounter_id if encounter_id is not None else job.hint_encounter_id
        next_game = (
            encounter_game_id
            if encounter_game_id is not None
            else None
            if encounter_id is not None and encounter_id != job.hint_encounter_id
            else job.hint_encounter_game_id
        )
        if encounter_game_id is not None:
            game = await EncounterGameRepository().get(session, encounter_game_id)
            if (
                game is None
                or game.state.value == "cancelled"
                or (next_encounter is not None and game.encounter_id != next_encounter)
            ):
                raise BaseAPIException(
                    status_code=422, detail=Refusal("stats_upload_hint_conflict", "stats_upload_hint_conflict")
                )
            next_encounter = game.encounter_id
        if (next_encounter, next_game) != (job.hint_encounter_id, job.hint_encounter_game_id):
            if linked is not None:
                raise BaseAPIException(
                    status_code=409, detail=Refusal("already_bound", "A linked log cannot be re-attached")
                )
            # Owner-explicit read: a mix job (NULL tournament) re-attaches to a mix encounter, which the
            # tournament-only ``get`` would hide; the owner comparison below keeps the two worlds apart.
            encounter = await EncounterRepository().get_any_owner(session, next_encounter)
            if (
                encounter is None
                or encounter.tournament_id != job.hint_tournament_id
                or encounter.workspace_id != job.workspace_id
                or encounter.discipline != job.discipline
            ):
                raise BaseAPIException(
                    status_code=422, detail=Refusal("stats_upload_hint_conflict", "stats_upload_hint_conflict")
                )
            await self.set_hints(session, job, encounter_id=next_encounter, encounter_game_id=next_game)
        await self.transition(session, job, models.IngestJobStatus.PENDING, reset_attempts=True)
        await session.commit()
        return job

    async def requeue_tournament(self, session: AsyncSession, tournament_id: int) -> TournamentRequeue:
        """Sort the tournament's jobs into queue retries and revision-checked replays; nothing done is re-pended.

        ``queue``: pending/failed/awaiting-link jobs reset to pending, each committed with its work request in the outbox
        (ordinary retry, queue + claim fencing).
        ``replay``: done jobs that are still the current provenance of their game, with the revision seen *here*; the
        caller replays each through the explicit reparse branch and reports stale/busy individually. A done job that
        was superseded (or has no observation to replace) is left alone, as is anything processing.
        """
        tournament = await TournamentRepository().get(session, tournament_id)
        if tournament is None:
            raise BaseAPIException(status_code=404, detail="Tournament not found")
        workspace_id, discipline_code = tournament.workspace_id, tournament.discipline
        queue: list[int] = []
        replay: dict[int, int] = {}
        cursor = 0
        while True:
            jobs = list(
                await session.scalars(
                    sa.select(models.IngestJob)
                    .where(
                        models.IngestJob.hint_tournament_id == tournament_id,
                        models.IngestJob.workspace_id == workspace_id,
                        models.IngestJob.discipline == discipline_code,
                        models.IngestJob.id > cursor,
                    )
                    .order_by(models.IngestJob.id)
                    .limit(100)
                    .with_for_update()
                )
            )
            if not jobs:
                break
            for job in jobs:
                cursor = job.id
                if job.status == models.IngestJobStatus.PROCESSING:
                    continue
                try:
                    linked = await reparse_observation(session, job)
                except BaseAPIException:
                    continue
                if job.status == models.IngestJobStatus.DONE:
                    if linked is not None and linked.ingest_job_id == job.id:
                        replay[job.id] = linked.revision
                    continue
                await self.transition(session, job, models.IngestJobStatus.PENDING, reset_attempts=True)
                queue.append(job.id)
            await session.commit()
        return TournamentRequeue(discipline=discipline_code, queue=queue, replay=replay)

    async def requeue_awaiting(self, session: AsyncSession, *, tournament_id: int, encounter_id: int) -> list[int]:
        """Re-pend the tournament's fresh ``awaiting_link`` logs once ``encounter_id`` has a confirmed game nobody
        observed yet, or a result reported whole: a log uploaded before the captains named the map, or before the
        series was decided, may bind to it now. The caller commits.
        """
        job, encounter, game, match = models.IngestJob, models.Encounter, models.EncounterGame, models.StatsMatch
        unobserved = sa.exists().where(
            game.encounter_id == encounter_id,
            game.state == enums.EncounterGameState.CONFIRMED,
            ~sa.exists().where(match.encounter_game_id == game.id),
        )
        reported_whole = sa.exists().where(
            encounter.id == encounter_id, encounter.result_source != enums.EncounterResultSource.GAMES.value
        )
        jobs = await self._awaiting(
            session,
            job.hint_tournament_id == tournament_id,
            job.created_at >= datetime.now(UTC) - _AWAITING_RETRY_AGE,
            sa.or_(unobserved, reported_whole),
        )
        return await self._repend(session, jobs)

    async def requeue_next_to(self, session: AsyncSession, bound: models.IngestJob) -> list[int]:
        """Re-pend the ``awaiting_link`` logs the same uploader recorded around ``bound``: it tells which of several
        series of the same teams they belong to. Each run follows one bind, so they end. The caller commits."""
        started = log_clock(bound.filename)
        if started is None or bound.uploader_user_id is None or bound.hint_tournament_id is None:
            return []
        jobs = await self._awaiting(
            session,
            models.IngestJob.hint_tournament_id == bound.hint_tournament_id,
            models.IngestJob.uploader_user_id == bound.uploader_user_id,
        )
        clocks = ((job, log_clock(job.filename)) for job in jobs)
        return await self._repend(
            session, [job for job, clock in clocks if clock is not None and abs(clock - started) <= _SERIES_SPAN]
        )

    @staticmethod
    async def _awaiting(session: AsyncSession, *where: sa.ColumnElement[bool]) -> list[models.IngestJob]:
        """Locked ``awaiting_link`` jobs. ``SKIP LOCKED``: the caller may hold encounter and match locks, which the
        ingest path takes on the other side of the job, so this must never wait; whoever holds a job is already working
        on it."""
        job = models.IngestJob
        rows = await session.scalars(
            sa.select(job)
            .where(job.status == models.IngestJobStatus.AWAITING_LINK, *where)
            .order_by(job.id)
            .with_for_update(of=job, skip_locked=True)
        )
        return list(rows)

    async def _repend(self, session: AsyncSession, jobs: list[models.IngestJob]) -> list[int]:
        queued: list[int] = []
        for row in jobs:
            try:
                await reparse_observation(session, row)
            except BaseAPIException:
                continue
            await self.transition(session, row, models.IngestJobStatus.PENDING, reset_attempts=True)
            queued.append(row.id)
        return queued

    async def request_tournament_reprocess(
        self, session: AsyncSession, *, tournament_id: int, user: models.AuthUser, data: dict[str, Any]
    ) -> dict[str, str]:
        """Audit and commit the request for :meth:`requeue_tournament`, which the worker runs off the outbox."""
        tournament = await TournamentRepository().get(session, tournament_id)
        if tournament is None:
            raise BaseAPIException(status_code=404, detail="Tournament not found")
        await record_admin_audit(
            session,
            action="match_log.process_tournament",
            actor=user,
            data=data,
            workspace_id=tournament.workspace_id,
            entity_type="tournament",
            entity_id=tournament.id,
            entity_label=tournament.name,
        )
        await enqueue_outbox_event(
            session,
            ProcessTournamentLogsEvent(tournament_id=tournament.id, source_service="stats-service"),
            exchange="",
            routing_key=PROCESS_TOURNAMENT_LOGS_QUEUE.name,
        )
        await session.commit()
        return {"message": f"Processing all logs for tournament '{tournament.name}'"}


log_records_service = LogRecordsService()
