"""Which finished tournaments the worker recomputes on its own, and which dead jobs it closes.

Real Postgres: both answers are SQL predicates. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from shared import models
from shared.core import enums
from shared.models.encounter import ScoringRule
from shared.testing.db import real_db_sessionmaker
from src.worker import late_changes

# Far from every date other suites seed into the same database.
NOW = datetime(2035, 1, 10, 12, tzinfo=UTC)


def _ago(**delta: int) -> datetime:
    return NOW - timedelta(**delta)


def _run(check) -> None:
    async def main() -> None:
        async with real_db_sessionmaker() as factory, factory.kw["bind"].connect() as conn:
            outer = await conn.begin()
            sessions = async_sessionmaker(conn, expire_on_commit=False, join_transaction_mode="create_savepoint")
            try:
                with (
                    patch.object(late_changes.db, "async_session_maker", sessions),
                    patch.object(late_changes, "emit_job_event", AsyncMock()),
                ):
                    async with sessions() as session:
                        await check(session)
            finally:
                await outer.rollback()

    asyncio.run(main())


async def _seed(
    session, *, logs=(), confirmed_at=None, jobs=(), workspace_id=None, tier="trusted", **columns
) -> models.Tournament:
    """A finished tournament with one encounter; ``logs`` are processing times, ``jobs`` are (kind, status, created) and,
    for a run of some algorithms only, their names."""
    key = uuid.uuid4().hex
    if workspace_id is None:
        workspace = models.Workspace(slug=key, name=key, verification_status=tier)
        session.add(workspace)
        await session.flush()
        workspace_id = workspace.id
    columns = {"status": enums.TournamentStatus.COMPLETED, "discipline": "overwatch"} | columns
    tournament = models.Tournament(workspace_id=workspace_id, name=key, slug=key, **columns)
    rule = ScoringRule(workspace_id=workspace_id, preset="wins", game_formula="win", end_formula="games >= best_of")
    played = models.CatalogEntity(discipline="overwatch", kind="map", slug=key, name=key, image_path="x")
    session.add_all([tournament, rule, played])
    await session.flush()
    owner = {"workspace_id": workspace_id, "discipline": tournament.discipline}
    encounter = models.Encounter(
        **owner,
        tournament_id=tournament.id,
        scoring_rule_id=rule.id,
        name=key,
        slot_count=2,
        status=enums.EncounterStatus.COMPLETED,
        result_status=enums.EncounterResultStatus.CONFIRMED,
        result_source="admin",
        confirmed_at=confirmed_at,
    )
    session.add(encounter)
    await session.flush()
    for finished_at in logs:
        log = models.IngestJob(
            **owner,
            source_kind="workshop_log",
            external_id=uuid.uuid4().hex,
            content_hash="0" * 64,
            raw_ref=key,
            status=models.IngestJobStatus.DONE,
            finished_at=finished_at,
        )
        session.add(log)
        await session.flush()
        session.add(
            models.StatsMatch(**owner, encounter_id=encounter.id, map_entity_id=played.id, ingest_job_id=log.id)
        )
    session.add_all(
        models.AnalyticsJob(
            workspace_id=workspace_id,
            tournament_id=tournament.id,
            kind=kind,
            status=status,
            created_at=created_at,
            algorithms=algorithms[0] if algorithms else None,
        )
        for kind, status, created_at, *algorithms in jobs
    )
    await session.flush()
    return tournament


def test_a_finished_tournament_is_behind_once_its_changes_go_quiet() -> None:
    behind = {
        "a log and no run yet": {"logs": [_ago(hours=1)]},
        "a result corrected after the run": {
            "confirmed_at": _ago(hours=1),
            "jobs": [("compute", "succeeded", _ago(hours=2))],
        },
        "a log processed while the run was going": {
            "logs": [_ago(hours=3), _ago(hours=1)],
            "jobs": [("compute", "succeeded", _ago(hours=2))],
        },
        "an archived tournament": {"logs": [_ago(hours=1)], "status": enums.TournamentStatus.ARCHIVED},
        "only a training since": {"logs": [_ago(hours=2)], "jobs": [("train_ml", "succeeded", _ago(hours=1))]},
        "only the points recomputed since": {
            "logs": [_ago(hours=2)],
            "jobs": [("compute", "succeeded", _ago(hours=1), ["Points"])],
        },
        "the run failed twice": {"logs": [_ago(hours=2)], "jobs": [("compute", "failed", _ago(hours=1))] * 2},
        "the failures are older than the log": {
            "logs": [_ago(hours=1)],
            "jobs": [("compute", "failed", _ago(hours=2))] * 3,
        },
    }
    left_alone = {
        "logs still arriving": {"logs": [_ago(hours=1), _ago(minutes=9)]},
        "computed since": {
            "logs": [_ago(hours=2)],
            "confirmed_at": _ago(hours=2),
            "jobs": [("compute", "succeeded", _ago(hours=1))],
        },
        # The ORM writes "all algorithms" as JSON null; a row written by hand has SQL NULL.
        "computed since, by a row with SQL NULL": {
            "logs": [_ago(hours=2)],
            "jobs": [("compute", "succeeded", _ago(hours=1), sa.null())],
        },
        "a run is queued": {"logs": [_ago(hours=2)], "jobs": [("compute", "pending", _ago(hours=1))]},
        "the run failed three times": {"logs": [_ago(hours=2)], "jobs": [("compute", "failed", _ago(hours=1))] * 3},
        "changed over a week ago": {"logs": [_ago(days=8)], "confirmed_at": _ago(days=8)},
        "nothing dated": {},
        "still live": {"logs": [_ago(hours=1)], "status": enums.TournamentStatus.LIVE},
        "hidden": {"logs": [_ago(hours=1)], "is_hidden": True},
        "an unverified workspace": {"logs": [_ago(hours=1)], "tier": "unverified"},
        "a game without analytics": {"confirmed_at": _ago(hours=1), "discipline": "lol"},
    }

    async def check(session) -> None:
        cases = {(await _seed(session, **case)).id: name for name, case in (behind | left_alone).items()}
        found = [cases[row.id] for row in await late_changes.stale_tournaments(session, NOW) if row.id in cases]
        assert sorted(found) == sorted(behind)

    _run(check)


def test_a_busy_workspace_delays_a_run_and_never_loses_it() -> None:
    async def jobs(session, *tournaments) -> list[models.AnalyticsJob]:
        query = sa.select(models.AnalyticsJob).where(models.AnalyticsJob.tournament_id.in_([t.id for t in tournaments]))
        return list(await session.scalars(query.order_by(models.AnalyticsJob.id)))

    async def check(session) -> None:
        # The real clock: a created job is stamped by the database.
        changed = datetime.now(UTC) - timedelta(hours=1)
        first = await _seed(session, logs=[changed - timedelta(minutes=1)])
        second = await _seed(session, logs=[changed], workspace_id=first.workspace_id)
        await session.commit()

        await late_changes.recompute_late_changes()
        (job,) = await jobs(session, first, second)
        assert (job.tournament_id, job.kind, job.status) == (first.id, "compute", "pending")
        assert job.requested_by_user_id is None and job.algorithms is None

        for expected in ([first.id, second.id], [first.id, second.id]):  # the second run, then nothing more
            for job in await jobs(session, first, second):
                job.status = "succeeded"
            await session.commit()
            await late_changes.recompute_late_changes()
            assert [job.tournament_id for job in await jobs(session, first, second)] == expected

    _run(check)


def test_only_a_job_nobody_can_still_be_running_is_closed() -> None:
    cases = {
        "never picked up": ("compute", "pending", _ago(hours=3)),
        "its worker died": ("compute", "running", _ago(hours=3)),
        "a dead training": ("train_ml", "running", _ago(hours=3)),
        "running in this process": ("compute", "running", _ago(hours=3)),
        "young": ("compute", "running", _ago(minutes=110)),
    }

    async def check(session) -> None:
        jobs = {}
        for name, job in cases.items():
            tournament = await _seed(session, jobs=[job])
            jobs[name] = await session.scalar(
                sa.select(models.AnalyticsJob).where(models.AnalyticsJob.tournament_id == tournament.id)
            )

        await late_changes.close_abandoned_jobs(session, NOW, running={jobs["running in this process"].id})

        closed = {name for name, job in jobs.items() if job.status == "failed"}
        assert closed == {"never picked up", "its worker died", "a dead training"}
        assert all(jobs[name].error and jobs[name].finished_at for name in closed)
        # An open page learns that the slot is free.
        announced = {call.kwargs["job_id"] for call in late_changes.emit_job_event.await_args_list}
        assert announced == {jobs[name].id for name in closed}

    _run(check)
