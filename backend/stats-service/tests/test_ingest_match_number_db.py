"""The match number our lobby code writes into a log: it may settle what the search leaves undecided, and nothing else.
Real PostgreSQL, the same fixtures as ``test_ingest_binding_db``."""

from __future__ import annotations

from datetime import timedelta

import sqlalchemy as sa

from shared import models
from shared.core import enums
from tests.ingest_seed import add_game, build_document
from tests.test_ingest_binding_db import _other_map, db, job_row, new_case, process_job, run, snapshot, submit
from tests.test_ingest_link_evidence_db import LASTS, bound_game, confirm, log_name, suggestion
from tests.test_ingest_off_map_db import DAY, decide, maps, rematch, retire

Status = models.IngestJobStatus


def strangers(participants):
    """Only the first player of each side is known."""
    return [
        {**person, "identity": {**person["identity"], "id": f"Guest{index}#9001"}} if index % 3 else person
        for index, person in enumerate(participants)
    ]


async def numbered(env, case, name, number, *, started=DAY, uploader=None, hinted=True, people=None, **changes):
    """A log of the case's teams that claims match ``number``, processed: its job and the game it was bound to."""
    document = build_document(case, external_id=name, **changes)
    if people is not None:
        document["participants"] = people(document["participants"])
    job_id = await submit(
        env,
        case,
        document,
        hint={"tournament_id": case.tournament_id} if hinted else None,
        lobby_encounter_id=number,
    )
    async with db(env) as session:
        await session.execute(
            sa.update(models.IngestJob)
            .where(models.IngestJob.id == job_id)
            .values(uploader_user_id=uploader, filename=None if started is None else log_name(started))
        )
        await session.commit()
    status = await process_job(env, job_id)
    game = await bound_game(env, job_id)
    assert status != Status.FAILED, (await job_row(env, job_id)).error_message
    assert (status, game is None) in ((Status.DONE, False), (Status.AWAITING_LINK, True))
    return job_id, game


def test_the_number_chooses_between_two_meetings_on_one_map(ingest_database):
    async def scenario(env):
        case = await new_case(env, "number")
        again = await rematch(env, case)
        third = await new_case(env, "number-third")

        async def play(name, number, **kwargs):
            return await numbered(env, case, name, number, hinted=False, **kwargs)

        for name, number in (("none", None), ("third", third.encounter_id), ("nothing", 2**31 - 1)):
            assert (await play(f"number-{name}", number))[1] is None

        # Refuted by time: the result came days before the log ended. That proves nothing about the other meeting.
        await confirm(env, case.game_id, DAY - timedelta(days=3))
        assert (await play("number-refuted", case.encounter_id))[1] is None
        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3))

        # Decided, while the other meeting is still open: the log may be of the open one.
        assert (await play("number-decided", case.encounter_id))[1] is None

        job_id, game = await play("number-again", again.encounter_id)
        assert game == again.game_id
        assert (await job_row(env, job_id)).lobby_encounter_id == again.encounter_id

        # Another play of the map has one match left to go to, whatever its number says, then none.
        assert (await play("number-other", again.encounter_id, duration_s=900))[1] == case.game_id
        assert (await play("number-taken", again.encounter_id, duration_s=1200))[1] is None

    run(ingest_database, scenario)


def test_the_number_never_replaces_statistics_nor_moves_a_recording_of_them(ingest_database):
    async def scenario(env):
        case = await new_case(env, "occupied")
        again = await rematch(env, case)
        first = await submit(env, case, external_id="occupied-first", hint={"encounter_game_id": case.game_id})
        assert await process_job(env, first) == Status.DONE
        observed = await snapshot(env, case)

        # A renamed file has no clock, so it may be a second recording of the play the first match already has.
        assert (await numbered(env, case, "occupied-same", case.encounter_id, started=None))[1] is None
        assert (await numbered(env, case, "occupied-free", again.encounter_id, started=None))[1] is None
        assert await snapshot(env, case) == observed

    run(ingest_database, scenario)


def test_one_known_player_a_side_is_not_enough_for_a_number(ingest_database):
    async def scenario(env):
        case = await new_case(env, "few")
        again = await rematch(env, case)

        assert (await numbered(env, case, "few-known", again.encounter_id, people=strangers))[1] is None
        assert (await numbered(env, case, "few-all", again.encounter_id))[1] == again.game_id

    run(ingest_database, scenario)


def test_a_number_does_not_take_a_log_away_from_a_match_still_being_played(ingest_database):
    async def scenario(env):
        case = await new_case(env, "live")
        again = await rematch(env, case)
        await maps(env, case, "live-b")
        await retire(env, case)
        await decide(env, case, (1, 0))
        assert (await numbered(env, case, "live-stale", case.encounter_id, map="live-b"))[1] is None

        # Once the rematch is reported whole too, both have a place for the log and its number chooses.
        await retire(env, again)
        await decide(env, again, (1, 0))
        assert (await numbered(env, case, "live-decided", case.encounter_id, map="live-b"))[1] == case.game_id

    run(ingest_database, scenario)


def test_a_stale_number_does_not_stop_a_log_that_time_binds(ingest_database):
    async def scenario(env):
        case = await new_case(env, "stale")
        again = await rematch(env, case)
        uploader = case.player_ids[0][0]
        (other_map,) = await maps(env, case, "stale-other")
        async with db(env) as session:
            taught = await add_game(session, case, map_id=other_map)
            twice = await add_game(session, again)
            await session.commit()
        # One bound log teaches the offset of the uploader's PC.
        earlier = DAY - timedelta(hours=1)
        await confirm(env, taught, earlier + LASTS + timedelta(minutes=2))
        assert (await numbered(env, case, "stale-1", None, started=earlier, uploader=uploader, map="stale-other"))[
            1
        ] == taught

        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3))
        await confirm(env, again.game_id, DAY + LASTS + timedelta(minutes=30))
        await confirm(env, twice, DAY + LASTS + timedelta(minutes=40))
        assert (await numbered(env, case, "stale-2", again.encounter_id, uploader=uploader))[1] == case.game_id

    run(ingest_database, scenario)


def test_a_number_never_costs_a_log_the_match_it_has_without_one(ingest_database):
    async def scenario(env):
        # The numbered match has a pool without the log's map, the other one takes any.
        case = await new_case(env, "pooled")
        async with db(env) as session:
            cup = models.Tournament(
                workspace_id=case.workspace_id, discipline=case.discipline, name="Other cup", slug="pooled-other-cup"
            )
            config = models.PickBanConfig(
                tournament_id=case.tournament_id, kind=enums.PickBanKind.MAP, ruleset_json={"phases": []}
            )
            session.add_all([cup, config])
            await session.flush()
            other = await _other_map(session, case, "pooled-other")
            session.add(models.PickBanConfigItem(pick_ban_config_id=config.id, item_id=other))
            await session.commit()
        elsewhere = await rematch(env, case, tournament_id=cup.id)
        assert (await numbered(env, case, "pooled", case.encounter_id, hinted=False))[1] == elsewhere.game_id

        # The number names the match, not the play: two games of it on one map are told apart by time only.
        twice = await new_case(env, "twice")
        async with db(env) as session:
            await add_game(session, twice)
            await session.commit()
        assert (await numbered(env, twice, "twice", twice.encounter_id))[1] is None

    run(ingest_database, scenario)


def test_the_number_chooses_between_series_reported_whole(ingest_database):
    async def scenario(env):
        case = await new_case(env, "whole")
        again = await rematch(env, case)
        await maps(env, case, "whole-b", "whole-c")
        for series in (case, again):
            await retire(env, series)
            await decide(env, series, (1, 0))

        parked, game = await numbered(env, case, "whole-1", None, map="whole-b")
        assert game is None
        assert (await suggestion(env, parked)).encounter_id is None, "two series fit, nothing prefers one"
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob)
                .where(models.IngestJob.id == parked)
                .values(lobby_encounter_id=again.encounter_id)
            )
            await session.commit()
        offered = await suggestion(env, parked)
        assert (offered.encounter_id, offered.encounter_game_id) == (again.encounter_id, again.game_id)

        assert (await numbered(env, case, "whole-2", again.encounter_id, map="whole-c"))[1] == again.game_id
        # The lobby stayed open for the next series: its number names one that has no map left.
        later = DAY + timedelta(minutes=30)
        stale, game = await numbered(env, case, "whole-3", again.encounter_id, map="whole-b", started=later)
        assert game == case.game_id

    run(ingest_database, scenario)


def test_a_number_does_not_change_a_suggestion_time_already_makes(ingest_database):
    async def scenario(env):
        case = await new_case(env, "offer")
        again = await rematch(env, case)
        uploader = case.player_ids[0][0]
        (other_map,) = await maps(env, case, "offer-other")
        async with db(env) as session:
            taught = await add_game(session, case, map_id=other_map)
            await session.commit()
        await confirm(env, taught, DAY - timedelta(hours=1) + LASTS)
        await numbered(
            env, case, "offer-1", None, started=DAY - timedelta(hours=1), uploader=uploader, map="offer-other"
        )
        # The rematch has no result yet, so time names a game for the operator but may not bind the log by itself; the
        # stranger on each side keeps the number from binding it too.
        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3))

        job_id, game = await numbered(env, case, "offer-2", again.encounter_id, uploader=uploader, people=strangers)
        assert game is None
        assert (await suggestion(env, job_id)).encounter_game_id == case.game_id

    run(ingest_database, scenario)
