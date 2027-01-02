from __future__ import annotations

from datetime import UTC, datetime

import sqlalchemy as sa
from faststream.exceptions import RejectMessage
from loguru import logger

from shared import models
from shared.repository import TournamentRepository
from shared.services.tournament.computation import create_job, dispatch_job
from src.core import db
from src.services.admin.stage import stage_service as admin_stage_service
from src.services.computation.jobs import failure_message, is_refusal, jobs_service
from src.services.flow.engine import flow_engine
from src.services.flow.lifecycle import flow_node_service
from src.services.individual_swiss import individual_swiss_rounds_service
from src.services.notifications.lifecycle import lifecycle_notifier
from src.services.standings.service import standings_service
from src.services.standings.swiss_auto_round import swiss_rounds_service
from src.services.tournament.events import (
    RESULT_RESOURCES,
    STRUCTURE_RESOURCES,
    enqueue_achievement_evaluation,
    publish_tournament_invalidation,
)

_tournaments = TournamentRepository()

# Standings are the input to every placement-, streak- and playoff-shaped rule.
# The outbox row goes out in the same transaction as the standings themselves,
# so the evaluation can never observe an older generation than the one that
# triggered it. The same job moves the stage nodes to ``completed`` (and back), which the
# stage-completion rules read. The recalculation also rewrites
# ``participant_result`` of a finished tournament.
_STANDINGS_CHANGED_TABLES = [
    "tournament.standing",
    "tournament.player",
    "tournament.team",
    "tournament.stage",
    "tournament.flow_node",
    "tournament.participant_result",
]


# A standings job by kind on purpose: a worker of the previous release runs it as the full recalculation it knows, which
# makes the round on its way. Under a kind or queue of its own that worker would drop or fail it.
INDIVIDUAL_ROUND = "generate_individual_swiss_round"


async def _isolated(session, what: str, tournament_id: int, step):
    """Run ``step`` in a savepoint; ``None`` when it failed.

    Requalification and Swiss round generation ride on the standings but must not decide them: a refusal there (a
    seat already taken, an unknown role) would otherwise roll the standings back and fail the job, and the next
    result would hit the same refusal -- the table frozen for good. Logged instead, the standings commit.
    """
    try:
        async with session.begin_nested():
            return await step()
    except Exception as exc:
        if is_refusal(exc):
            logger.warning("{} refused: {}", what, failure_message(exc), tournament_id=tournament_id)
        else:
            logger.exception("{} failed", what, tournament_id=tournament_id)
        return None


async def _requeue_contended_job(session, job: models.TournamentComputationJob) -> None:
    """Hand a job that lost a race to another writer back to the queue as if it had never run.

    ``claim_job`` already spent an attempt on this delivery; losing the race for
    the tournament row is not a failed attempt, so it is given back — otherwise
    MAX_ATTEMPTS contended deliveries would mark the job failed and the
    standings would never be recomputed.
    """
    job.status = "pending"
    job.started_at = None
    job.error = None
    job.attempts = max(0, int(job.attempts) - 1)
    await dispatch_job(session, job)
    await session.commit()


async def _request_individual_rounds(session, tournament_id: int) -> None:
    """Queue the next round of every individual Swiss stage that is due one, in the commit of the standings it is made
    from. One active job per stage: a request behind a running one is answered by it (see its re-read)."""
    for stage_id in await individual_swiss_rounds_service.due_stage_ids(session, tournament_id):
        await create_job(
            session,
            kind="standings",
            operation=INDIVIDUAL_ROUND,
            tournament_id=tournament_id,
            stage_id=stage_id,
            stage_item_id=None,
            payload={},
            requested_by_user_id=None,
            idempotency_key=f"individual_round:{stage_id}",
        )


async def _generate_individual_round(job: models.TournamentComputationJob) -> None:
    """Read the pool, ask the solver with no transaction open, then write the round under the locks.

    The solver takes up to a minute. What it was given is read again under the locks: when a corrected result moved it
    meanwhile, the job starts over instead of seating teams nobody is in any more.
    """
    stage_id = int(job.stage_id)
    async with db.async_session_maker() as session:
        due = await individual_swiss_rounds_service.due_round(session, stage_id)
    teams = await individual_swiss_rounds_service.form_teams(due) if due is not None else None

    async with db.async_session_maker() as session:
        current = await jobs_service.get_claimed_job(session, job.id, job.started_at)
        if current is None:
            return
        # Tournament, then stage: the order of every other writer of a stage. Then the recalculation state, to the
        # commit: a correction that would land between the checks below and the insert waits for the round instead.
        # None of them is waited for, as in the standings job, so this cannot deadlock with a writer that holds the
        # state and wants the stage. All three rows exist: deleting one takes this job with it, and the standings job
        # that queued this one wrote the state.
        stage_lock = sa.select(models.Stage.id).where(models.Stage.id == stage_id)
        if (
            await _tournaments.lock_for_computation(session, current.tournament_id, skip_locked=True) is None
            or await session.scalar(stage_lock.with_for_update(key_share=True, skip_locked=True)) is None
            or (state := await jobs_service.state_repo.lock_if_free(session, current.tournament_id)) is None
        ):
            await _requeue_contended_job(session, current)
            return
        if state.requested_generation > state.completed_generation:
            # A result changed and the table does not say so yet, so the re-read below would find the old pool
            # "unchanged". The standings job needs the lock held here; once it has run, it queues the round anew.
            await jobs_service.request_followup_standings_job(session, current.tournament_id)
            current.status = "superseded"
            current.finished_at = datetime.now(UTC)
            await session.commit()
            return
        if await individual_swiss_rounds_service.due_round(session, stage_id) != due:
            await _requeue_contended_job(session, current)
            return
        generated = []
        if due is not None:
            generated = await individual_swiss_rounds_service.generate_due_round(session, stage_id, due, teams)
            await publish_tournament_invalidation(session, current.tournament_id, STRUCTURE_RESOURCES)
        await jobs_service.mark_job_succeeded(
            session, current, {"generated": len(generated), "encounter_ids": [e.id for e in generated]}
        )
        await session.commit()


async def process_standings_job(job_id: int, *, redelivered: bool = False) -> None:
    async with db.async_session_maker() as session:
        job = await jobs_service.claim_job(session, job_id, kind="standings", redelivered=redelivered)
    if job is None:
        return

    try:
        if job.operation == INDIVIDUAL_ROUND:
            await _generate_individual_round(job)
            return
        async with db.async_session_maker() as session:
            current = await jobs_service.get_claimed_job(session, job_id, job.started_at)
            if current is None:
                return
            # SKIP LOCKED, not a plain wait: whoever else is writing this
            # tournament (a bracket job, an admin transition) holds this row for
            # its whole transaction, and waiting burns the full statement_timeout
            # AND one of the three attempts — three contended passes would
            # leave the standings permanently stale. The outbox drains every
            # second, so handing the job back costs a tick.
            locked = await _tournaments.lock_for_computation(session, current.tournament_id, skip_locked=True)
            if locked is None:
                # SKIP LOCKED cannot tell "held by another writer" from "row is
                # gone", and a deleted tournament must not requeue forever; it
                # falls through to the recalculation instead.
                # ponytail: requeues are unbounded, add a backoff if a stuck
                # lock ever spins a job.
                still_exists = await session.scalar(
                    sa.select(models.Tournament.id).where(models.Tournament.id == current.tournament_id)
                )
                if still_exists is not None:
                    await _requeue_contended_job(session, current)
                    return
            tournament_id = current.tournament_id
            # Read before ranking, not taken from the payload: every request counted here committed together with
            # its data, so the ranking below sees all of them -- ten results queued behind one job are one recompute.
            generation = int(
                await session.scalar(
                    sa.select(models.TournamentRecalculationState.requested_generation).where(
                        models.TournamentRecalculationState.tournament_id == tournament_id
                    )
                )
                or 0
            )
            run = await standings_service.recalculate_for_tournament(session, tournament_id, commit=False)
            requalified = generated = moved = None
            if run.tournament is not None:
                stages = run.tournament.stages
                # The rule decides, the node moves: first, so the Swiss passes below see which stages still play.
                moved = await _isolated(
                    session,
                    "Stage completion",
                    tournament_id,
                    lambda: flow_node_service.sync_stage_completion(session, tournament_id, run.completed_stage_ids),
                )
                # The flow reads the standings and the stages they just moved; the stages seated off its results follow.
                recomputed = await _isolated(
                    session, "Flow recompute", tournament_id, lambda: flow_engine.recompute(session, tournament_id)
                )
                # A ready stage was seated from results that just moved: re-seat it, in this transaction, before
                # anything publishes.
                requalified = await _isolated(
                    session,
                    "Requalification",
                    tournament_id,
                    lambda: admin_stage_service.reseat_ready_stages(session, tournament_id),
                )
                # What was loaded for the ranking is reused unless requalification moved seats or rolled back (a
                # rolled-back savepoint expires what it touched): then the Swiss pass reads its own.
                reuse = requalified == 0
                generated = await _isolated(
                    session,
                    "Swiss round generation",
                    tournament_id,
                    lambda: swiss_rounds_service.generate_ready_rounds(
                        session,
                        tournament_id,
                        stages=stages if reuse else None,
                        encounters=run.encounters if reuse else None,
                    ),
                )
                # Its own read, not ``stages``: the pass after a rolled-back savepoint must not touch expired rows.
                await _isolated(
                    session,
                    "Individual Swiss round request",
                    tournament_id,
                    lambda: _request_individual_rounds(session, tournament_id),
                )
                # The finish stays silent while this job is due, so the post is made here even for an unchanged table;
                # not after a failed recompute, whose final table is the old one.
                if recomputed is not None:
                    # Re-read: a rolled-back savepoint above may have expired ``run.tournament``.
                    tournament = await session.get_one(models.Tournament, tournament_id)
                    await lifecycle_notifier.post_finished(session, tournament, settled_generation=generation)
                    await lifecycle_notifier.on_playoff_known(session, tournament)
            # Nothing moved, nothing to announce: no refetch storm and no achievement run for an identical table.
            if generated:
                # A generated round is a new bracket section, not just new numbers.
                await publish_tournament_invalidation(session, tournament_id, STRUCTURE_RESOURCES)
            elif run.changed or requalified:
                await publish_tournament_invalidation(session, tournament_id, RESULT_RESOURCES)
            if run.changed or moved:
                await enqueue_achievement_evaluation(session, run.tournament, _STANDINGS_CHANGED_TABLES)
            await jobs_service.mark_job_succeeded(
                session,
                current,
                {
                    "generation": generation,
                    "standing_count": len(run.standings),
                },
            )
            await session.flush()
            # Last, right before the commit: every result write upserts this row, so locking it any earlier made
            # those writes wait out the requalification, the Swiss round and its notifications.
            state = await jobs_service.complete_standings_generation(session, tournament_id, generation)
            if state.requested_generation > state.completed_generation:
                await jobs_service.request_followup_standings_job(session, tournament_id)
            await session.commit()
    except Exception as exc:
        if is_refusal(exc):
            logger.info("Standings computation job refused: {}", failure_message(exc), job_id=job_id)
        else:
            logger.exception("Standings computation job failed", job_id=job_id)
        async with db.async_session_maker() as session:
            disposition = await jobs_service.mark_job_failed(session, job_id, exc, claimed_at=job.started_at)
        if disposition == "failed":
            raise RejectMessage() from exc
