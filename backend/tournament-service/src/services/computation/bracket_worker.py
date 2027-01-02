from __future__ import annotations

from faststream.exceptions import RejectMessage
from loguru import logger

from shared import models
from shared.repository import TournamentRepository
from src.core import db
from src.services.admin.stage import stage_service
from src.services.computation.jobs import failure_message, is_refusal, jobs_service
from src.services.standings.swiss_auto_round import swiss_rounds_service
from src.services.tournament.events import STRUCTURE_RESOURCES, publish_tournament_invalidation

_tournaments = TournamentRepository()


async def process_bracket_job(job_id: int, *, redelivered: bool = False) -> None:
    async with db.async_session_maker() as session:
        job = await jobs_service.claim_job(session, job_id, kind="bracket", redelivered=redelivered)
    if job is None:
        return

    try:
        async with db.async_session_maker() as session:
            current = await jobs_service.get_claimed_job(session, job_id, job.started_at)
            if current is None or current.stage_id is None:
                return

            await _tournaments.lock_for_computation(session, current.tournament_id)
            await stage_service._lock_stage(session, current.stage_id)
            generated = await _execute_bracket_operation(session, current)
            await jobs_service.request_standings_recalculation(session, current.tournament_id)
            await publish_tournament_invalidation(session, current.tournament_id, STRUCTURE_RESOURCES)
            await jobs_service.mark_job_succeeded(
                session,
                current,
                {"generated": len(generated), "encounter_ids": [int(encounter.id) for encounter in generated]},
            )
            await session.commit()
    except Exception as exc:
        if is_refusal(exc):
            logger.info("Bracket computation job refused: {}", failure_message(exc), job_id=job_id)
        else:
            logger.exception("Bracket computation job failed", job_id=job_id)
        async with db.async_session_maker() as session:
            disposition = await jobs_service.mark_job_failed(session, job_id, exc, claimed_at=job.started_at)
        if disposition == "failed":
            raise RejectMessage() from exc


async def _execute_bracket_operation(
    session,
    job: models.TournamentComputationJob,
) -> list[models.Encounter]:
    payload = dict(job.payload_json or {})
    if job.operation in ("generate_stage", "regenerate_stage"):
        return await stage_service.generate_encounters(
            session,
            int(job.stage_id),
            notify=False,
            commit=False,
            schedule_standings=False,
            regenerate=job.operation == "regenerate_stage",
        )
    if job.operation == "generate_next_swiss_round":
        return await swiss_rounds_service.generate_next_swiss_round(
            session,
            tournament_id=job.tournament_id,
            stage_id=int(job.stage_id),
            stage_item_id=job.stage_item_id,
            expected_next_round=payload.get("next_round"),
        )
    raise ValueError(f"Unsupported bracket operation: {job.operation}")
