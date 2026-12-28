"""Logs whose game the rosters alone do not name: the time tie-break, the automatic retry, the operator's suggestion and
a bind that replaces the reported map. Real PostgreSQL, the same fixtures as ``test_ingest_binding_db``."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
import sqlalchemy as sa
from loguru import logger

from shared import models
from shared.core import enums
from src.schemas.ingest import BindIngestRequest
from src.services.ingest import process
from src.services.ingest.binding import GameSeats, rank_suggestion
from src.services.ingest.jobs import IngestRejected
from src.services.match_logs import consumers
from tests.ingest_seed import add_game, build_document
from tests.test_ingest_binding_db import (
    _other_map,
    admin,
    db,
    job_row,
    new_case,
    process_job,
    run,
    snapshot,
    stranger,
    submit,
    team_map,
)

Status = models.IngestJobStatus
#: The PC of the uploader in these cases is at UTC+3; every seeded document lasts ten minutes.
OFFSET, LASTS = timedelta(hours=3), timedelta(minutes=10)


def log_name(started: datetime) -> str:
    return f"Log-{started + OFFSET:%Y-%m-%d-%H-%M-%S}.txt"


async def confirm(env, game_id, at, **values):
    """The captains' result of one game, accepted at ``at``."""
    async with db(env) as session:
        await session.execute(
            sa.update(models.EncounterGame)
            .where(models.EncounterGame.id == game_id)
            .values(
                state=enums.EncounterGameState.CONFIRMED,
                result_source=enums.EncounterGameResultSource.CAPTAIN_AGREEMENT,
                confirmed_at=at,
                result_version=1,
                **values,
            )
        )
        await session.commit()


async def upload(env, case, external_id, *, uploader=None, started=None, hint=None, **job):
    job_id = await submit(env, case, external_id=external_id, hint=hint or {"tournament_id": case.tournament_id})
    values = {"uploader_user_id": uploader, **job}
    if started is not None:
        values["filename"] = log_name(started)
    async with db(env) as session:
        await session.execute(sa.update(models.IngestJob).where(models.IngestJob.id == job_id).values(**values))
        await session.commit()
    return job_id


async def suggestion(env, job_id, user=None):
    async with db(env) as session:
        return await process.bind_suggestion(session, job_id=job_id, user=user or admin(), s3=env.s3)


async def bound_game(env, job_id):
    async with db(env) as session:
        return await session.scalar(
            sa.select(models.StatsMatch.encounter_game_id).where(models.StatsMatch.ingest_job_id == job_id)
        )


def test_a_tie_is_broken_by_the_uploaders_known_offset_and_waits_without_it(ingest_database):
    async def scenario(env):
        case = await new_case(env, "tie")
        uploader = case.player_ids[0][0]
        day = datetime.now(UTC).replace(microsecond=0) - timedelta(days=1)
        async with db(env) as session:
            other_map = await add_game(session, case, map_id=await _other_map(session, case, "tie-other"))
            rematch = await add_game(session, case)
            await session.commit()
        # The first meeting was reported a day earlier; the rematch three minutes after this log ended.
        await confirm(env, case.game_id, day - timedelta(hours=20, minutes=-30))
        await confirm(env, rematch, day + LASTS + timedelta(minutes=3))

        unknown_pc = await upload(env, case, "tie-unknown", uploader=uploader, started=day)
        assert await process_job(env, unknown_pc) == Status.AWAITING_LINK, "no bound log tells this PC's offset"

        # One log of the same person bound without a tie teaches the offset.
        await confirm(env, other_map, day - timedelta(hours=1) + LASTS + timedelta(minutes=2))
        document = build_document(case, external_id="tie-teach", map="tie-other")
        document["hint"] = {"tournament_id": case.tournament_id}
        teach = await submit(env, case, document)
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob)
                .where(models.IngestJob.id == teach)
                .values(uploader_user_id=uploader, filename=log_name(day - timedelta(hours=1)))
            )
            await session.commit()
        assert await process_job(env, teach) == Status.DONE

        someone_else = await upload(env, case, "tie-else", uploader=case.player_ids[1][0], started=day)
        assert await process_job(env, someone_else) == Status.AWAITING_LINK, "another person's PC proves nothing"

        async with db(env) as session:
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == case.game_id)
                .values(state=enums.EncounterGameState.AWAITING_RESULT, confirmed_at=None)
            )
            await session.commit()
        early = await upload(env, case, "tie-early", uploader=uploader, started=day)
        assert await process_job(env, early) == Status.AWAITING_LINK, "an unconfirmed game may be the right one"

        await confirm(env, case.game_id, day - timedelta(hours=20, minutes=-30))
        known = await upload(env, case, "tie-known", uploader=uploader, started=day)
        assert await process_job(env, known) == Status.DONE
        assert await bound_game(env, known) == rematch

    run(ingest_database, scenario)


def test_a_confirmed_series_requeues_only_this_tournaments_fresh_awaiting_logs(ingest_database):
    async def scenario(env):
        case = await new_case(env, "requeue")
        elsewhere = await new_case(env, "requeue-elsewhere")
        async with db(env) as session:
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == case.game_id)
                .values(map_id=await _other_map(session, case, "requeue-other"))
            )
            await session.commit()
        fresh = await upload(env, case, "requeue-fresh")
        assert await process_job(env, fresh) == Status.AWAITING_LINK
        long_ago = datetime.now(UTC) - timedelta(hours=25)
        old = await upload(env, case, "requeue-old", status=Status.AWAITING_LINK, created_at=long_ago)
        failed = await upload(env, case, "requeue-failed", status=Status.FAILED)
        foreign = await upload(env, elsewhere, "requeue-foreign", status=Status.AWAITING_LINK)

        async def completed(source="tournament-service"):
            async with db(env) as session:
                before = await session.scalar(sa.select(sa.func.max(models.EventOutbox.id))) or 0
            with (
                patch.object(consumers.db, "async_session_maker", env.sf),
                patch.object(consumers, "s3_client", env.s3),
            ):
                await consumers.process_tournament_encounter_completed(
                    {
                        "tournament_id": case.tournament_id,
                        "encounter_id": case.encounter_id,
                        "source_service": source,
                    },
                    SimpleNamespace(headers={}, message_id=None, raw_message=None),
                    logger=logger,
                )
            async with db(env) as session:
                staged = list(
                    await session.scalars(
                        sa.select(models.EventOutbox.event_type).where(models.EventOutbox.id > before)
                    )
                )
            statuses = [(await job_row(env, job)).status for job in (fresh, old, failed, foreign)]
            return statuses, staged

        untouched = [Status.AWAITING_LINK, Status.AWAITING_LINK, Status.FAILED, Status.AWAITING_LINK]
        assert (await completed())[0] == untouched, "no confirmed game, nothing new to bind to"

        await confirm(env, case.game_id, datetime.now(UTC), map_id=case.map_id)
        assert (await completed("stats-service"))[0] == untouched, "a bind's own announcement requeues nothing"

        with patch.object(consumers.log_records_service, "transition", AsyncMock(side_effect=RuntimeError("down"))):
            statuses, staged = await completed()
        assert statuses == untouched and "achievement_evaluate" in staged, "a failed requeue keeps the achievement run"

        statuses, staged = await completed()
        assert statuses == [Status.PENDING, *untouched[1:]]
        assert staged.count("process_ingest_job") == 1 and "achievement_evaluate" in staged
        statuses, staged = await completed()
        assert statuses[0] == Status.PENDING and "process_ingest_job" not in staged, "a redelivery finds nothing"

        assert await process_job(env, fresh) == Status.DONE
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob).where(models.IngestJob.id == old).values(created_at=datetime.now(UTC))
            )
            await session.commit()
        assert (await completed())[0][1] == Status.AWAITING_LINK, "every confirmed game has its log"

    run(ingest_database, scenario)


def test_the_suggestion_ignores_the_reported_map_and_never_offers_an_occupied_game(ingest_database):
    async def scenario(env):
        case = await new_case(env, "suggest")
        async with db(env) as session:
            reported = await _other_map(session, case, "suggest-reported")
            await session.execute(
                sa.update(models.EncounterGame).where(models.EncounterGame.id == case.game_id).values(map_id=reported)
            )
            await session.commit()
        job_id = await upload(env, case, "suggest-1")
        assert await process_job(env, job_id) == Status.AWAITING_LINK
        before = await job_row(env, job_id)

        found = await suggestion(env, job_id)
        assert found.model_dump() == {
            "encounter_id": case.encounter_id,
            "encounter_game_id": case.game_id,
            "teams": team_map(case),
            "map_id": case.map_id,
            "map_name": found.map_name,
            "replaces_map": True,
        }
        assert found.map_name
        after = await job_row(env, job_id)
        assert (after.status, after.updated_at) == (before.status, before.updated_at)
        with pytest.raises(IngestRejected) as denied:
            await suggestion(env, job_id, stranger())
        assert denied.value.status_code == 403

        occupied = await submit(
            env,
            case,
            build_document(case, external_id="suggest-occupies", map="suggest-reported"),
            hint={"encounter_game_id": case.game_id},
        )
        assert await process_job(env, occupied) == Status.DONE
        taken = await suggestion(env, job_id)
        assert (taken.encounter_id, taken.encounter_game_id) == (case.encounter_id, None)
        with pytest.raises(IngestRejected) as done:
            await suggestion(env, occupied)
        assert done.value.code == "reparse_required"

    run(ingest_database, scenario)


def test_suggestions_are_ranked_by_time_then_map_then_the_only_free_game():
    doc = SimpleNamespace(map_id=1, mode_id=None)

    def game(game_id, *, map_id=2, encounter=10, cancelled=False):
        seats = GameSeats(game_id, encounter, map_id, None, 0, (1, 2), {}, {}, cancelled=cancelled)
        return seats, {"t1": 1, "t2": 2}

    def offer(*games, in_time=(), occupied=()):
        found = rank_suggestion(games, doc, in_time=set(in_time), occupied=set(occupied))
        return found.encounter_id, None if found.game is None else found.game.game_id

    on_map, off_map, rematch = game(1, map_id=1), game(2), game(3, map_id=1, encounter=11)
    assert offer(on_map, off_map, in_time=[2]) == (10, 2), "time outranks the map"
    assert offer(on_map, off_map, in_time=[2], occupied=[2]) == (10, None), "an occupied game is never offered"
    assert offer(on_map, off_map) == (10, 1)
    assert offer(on_map, off_map, in_time=[1, 2]) == (10, 1), "two games in time say nothing"
    assert offer(on_map, off_map, occupied=[1]) == (10, 2), "the only free game of the series"
    assert offer(on_map, game(2, cancelled=True), occupied=[1]) == (10, None), "a cancelled game is not live"
    assert offer(off_map, game(4)) == (10, None)
    assert offer(on_map, rematch) == (None, None), "two series, one map"
    assert offer(on_map, rematch, occupied=[1]) == (11, 3)
    assert offer(game(5, map_id=None), off_map) == (10, None), "an unnamed map is not the log's"


def test_a_bind_replaces_the_reported_map_only_on_request(ingest_database):
    async def scenario(env):
        case = await new_case(env, "swap")
        async with db(env) as session:
            reported = await _other_map(session, case, "swap-reported")
            await session.commit()
        await confirm(env, case.game_id, datetime.now(UTC), map_id=reported)
        job_id = await upload(env, case, "swap-1")
        assert await process_job(env, job_id) == Status.AWAITING_LINK

        async def bind(job=job_id, **request):
            async with db(env) as session:
                return await process.bind_ingest_job(
                    session,
                    job_id=job,
                    request=BindIngestRequest(
                        encounter_game_id=case.game_id, teams=team_map(case), expected_revision=0, **request
                    ),
                    user=admin(),
                    s3=env.s3,
                    data={},
                )

        with pytest.raises(IngestRejected) as refused:
            await bind()
        assert (refused.value.status_code, refused.value.code) == (409, "binding_map_mismatch")
        assert await snapshot(env, case) == {}

        # The captains correct the map between the operator's read and the lock: only the map read is replaced.
        async with db(env) as session:
            third = await _other_map(session, case, "swap-third")
            await session.commit()

        async def corrected_meanwhile(session, *_):
            await session.execute(
                sa.update(models.EncounterGame).where(models.EncounterGame.id == case.game_id).values(map_id=third)
            )
            return {}

        with patch.object(process, "load_producers", corrected_meanwhile), pytest.raises(IngestRejected) as moved:
            await bind(replace_map=True)
        assert (moved.value.status_code, moved.value.code) == (409, "binding_stale")
        assert (await job_row(env, job_id)).status == Status.AWAITING_LINK

        read = await bind(replace_map=True)
        assert read.status == Status.DONE
        async with db(env) as session:
            game = await session.get_one(models.EncounterGame, case.game_id)
            # The match layer owns the game: it changes the map from this event, by compare-and-swap.
            assert (game.map_id, game.result_version) == (reported, 1)
            (event,) = await session.scalars(
                sa.select(models.EventOutbox.payload_json).where(
                    models.EventOutbox.event_id == f"match.ingested:{read.binding.match_id}:1"
                )
            )
            assert (event["map_id"], event["replaced_map_id"]) == (case.map_id, reported)
            audit = await session.scalar(sa.select(models.AuditLog).where(models.AuditLog.action == "match_log.bind"))
            assert audit.before_json["map_id"] == reported and audit.after_json["map_id"] == case.map_id
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == case.game_id)
                .values(map_id=case.map_id)
            )
            await session.commit()

        # A replay of the same job replaces nothing.
        async with db(env) as session:
            await process.reparse_ingest_job(session, job_id=job_id, expected_revision=1, user=admin(), s3=env.s3)
            (event,) = await session.scalars(
                sa.select(models.EventOutbox.payload_json).where(
                    models.EventOutbox.event_id == f"match.ingested:{read.binding.match_id}:2"
                )
            )
        assert event["replaced_map_id"] is None and event["replaced_mode_id"] is None

    run(ingest_database, scenario)


def test_a_replacing_bind_still_refuses_a_map_outside_the_pool(ingest_database):
    async def scenario(env):
        case = await new_case(env, "swap-pool")
        async with db(env) as session:
            allowed = await _other_map(session, case, "swap-pool-allowed")
            config = models.PickBanConfig(
                tournament_id=case.tournament_id, kind=enums.PickBanKind.MAP, ruleset_json={"phases": []}
            )
            session.add(config)
            await session.flush()
            session.add(models.PickBanConfigItem(pick_ban_config_id=config.id, item_id=allowed))
            await session.execute(
                sa.update(models.EncounterGame).where(models.EncounterGame.id == case.game_id).values(map_id=allowed)
            )
            await session.commit()
        job_id = await upload(env, case, "swap-pool-1")
        assert await process_job(env, job_id) == Status.AWAITING_LINK
        async with db(env) as session:
            with pytest.raises(IngestRejected) as refused:
                await process.bind_ingest_job(
                    session,
                    job_id=job_id,
                    request=BindIngestRequest(
                        encounter_game_id=case.game_id, teams=team_map(case), expected_revision=0, replace_map=True
                    ),
                    user=admin(),
                    s3=env.s3,
                )
        assert refused.value.code == "map_not_in_pool"
        assert await snapshot(env, case) == {}

    run(ingest_database, scenario)
