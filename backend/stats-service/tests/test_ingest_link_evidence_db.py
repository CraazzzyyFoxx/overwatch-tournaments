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
from shared.repository.stats_queries import team_scores
from shared.schemas.match_doc import MatchDoc
from src.schemas.ingest import BindIngestRequest
from src.services.ingest import process
from src.services.ingest.binding import GameSeats, rank_suggestion
from src.services.ingest.jobs import IngestRejected, store_document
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
from tests.test_ingest_replacement_db import _make_push

Status = models.IngestJobStatus
#: The PC of the uploader in these cases is at UTC+3; every seeded document lasts ten minutes.
OFFSET, LASTS = timedelta(hours=3), timedelta(minutes=10)


def handle_moves_to(case, player_id, participant):
    """Between the search and the locks the handle ``participant`` (team, index) plays under becomes this player's."""

    async def meanwhile(session, *_):
        handle = case.handles[participant[0]][participant[1]]
        session.add(
            models.SocialAccount(
                user_id=player_id, provider=case.provider, username=handle, username_normalized=handle.lower()
            )
        )
        await session.flush()
        return {}

    return patch.object(process, "load_producers", meanwhile)


async def forget_handle(env, case, team, index):
    async with db(env) as session:
        await session.execute(
            sa.delete(models.SocialAccount).where(models.SocialAccount.user_id == case.player_ids[team][index])
        )
        await session.commit()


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

        # A log of the same evening played half a year ago is read under the offset of that time, not of today's.
        long_ago = day - timedelta(days=180)
        await confirm(env, case.game_id, long_ago - timedelta(hours=20, minutes=-30))
        await confirm(env, rematch, long_ago + LASTS + timedelta(minutes=3))
        async with db(env) as session:
            await session.execute(sa.delete(models.StatsMatch).where(models.StatsMatch.ingest_job_id == known))
            await session.commit()
        past = await upload(env, case, "tie-past", uploader=uploader, started=long_ago)
        assert await process_job(env, past) == Status.AWAITING_LINK
        await confirm(env, other_map, long_ago + timedelta(days=20) + LASTS)
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob)
                .where(models.IngestJob.id == teach)
                .values(filename=log_name(long_ago + timedelta(days=20)))
            )
            await session.commit()
        again = await upload(env, case, "tie-past-known", uploader=uploader, started=long_ago)
        assert await process_job(env, again) == Status.DONE

    run(ingest_database, scenario)


def test_a_timed_game_needs_most_of_each_team_to_be_its_own(ingest_database):
    async def scenario(env):
        case = await new_case(env, "majority", players_per_team=5)
        uploader = case.player_ids[0][0]
        day = datetime.now(UTC).replace(microsecond=0) - timedelta(days=1)
        async with db(env) as session:
            teach_game = await add_game(session, case, map_id=await _other_map(session, case, "majority-other"))
            rematch = await add_game(session, case)
            teams = [
                models.Team(tournament_id=case.tournament_id, name=f"Majority {i}", balancer_name=f"majority-{i}")
                for i in range(3)
            ]
            session.add_all(teams)
            await session.flush()
            for seat, team in zip(case.team_ids, teams, strict=False):
                await session.execute(
                    sa.update(models.EncounterTeam).where(models.EncounterTeam.id == seat).values(team_id=team.id)
                )
            await session.commit()
        await confirm(env, case.game_id, day - timedelta(hours=20, minutes=-30))
        await confirm(env, rematch, day + LASTS + timedelta(minutes=3))
        await confirm(env, teach_game, day - timedelta(hours=1) + LASTS)

        async def play(external_id, started, **changes):
            document = build_document(case, external_id=external_id, **changes)
            document["hint"] = {"tournament_id": case.tournament_id}
            job_id = await submit(env, case, document)
            async with db(env) as session:
                await session.execute(
                    sa.update(models.IngestJob)
                    .where(models.IngestJob.id == job_id)
                    .values(uploader_user_id=uploader, filename=log_name(started))
                )
                await session.commit()
            return job_id, await process_job(env, job_id)

        assert (await play("majority-teach", day - timedelta(hours=1), map="majority-other"))[1] == Status.DONE

        async def third_team_plays(members):
            """These members of the first seat are off its line-up, on a third team of the tournament instead."""
            async with db(env) as session:
                await session.execute(
                    sa.delete(models.EncounterTeamMember).where(
                        models.EncounterTeamMember.encounter_id == case.encounter_id,
                        models.EncounterTeamMember.workspace_member_id.in_(members),
                    )
                )
                session.add_all(
                    models.Player(
                        tournament_id=case.tournament_id,
                        team_id=teams[2].id,
                        workspace_member_id=member,
                        name=f"m{member}",
                        rank=800,
                    )
                    for member in members
                )
                await session.commit()

        await third_team_plays(case.member_ids[0][:1])
        stand_in, status = await play("majority-4-of-5", day)
        assert status == Status.DONE and await bound_game(env, stand_in) == rematch

        await third_team_plays(case.member_ids[0][1:3])
        assert (await play("majority-2-of-5", day))[1] == Status.AWAITING_LINK

        # Registered as a substitute of the team, a member of the third one is its player: 3 of 5.
        async with db(env) as session:
            session.add(
                models.Player(
                    tournament_id=case.tournament_id,
                    team_id=teams[0].id,
                    workspace_member_id=case.member_ids[0][1],
                    name="substitute",
                    rank=800,
                    is_substitution=True,
                )
            )
            await session.commit()

        # One of the three stops being the team's between the search and the locks: the registration is withdrawn, or
        # the handle in the log is no longer that player's. The parked log's rollback restores both here.
        async def withdrawn_meanwhile(session, *_):
            await session.execute(
                sa.delete(models.Player).where(
                    models.Player.tournament_id == case.tournament_id, models.Player.is_substitution.is_(True)
                )
            )
            return {}

        async def unlinked_meanwhile(session, *_):
            await session.execute(
                sa.delete(models.SocialAccount).where(models.SocialAccount.user_id == case.player_ids[0][3])
            )
            return {}

        for meanwhile in (withdrawn_meanwhile, unlinked_meanwhile):
            with patch.object(process, "load_producers", meanwhile):
                assert (await play(f"majority-{meanwhile.__name__}", day))[1] == Status.AWAITING_LINK

        # A handle nobody had at the search turns out to be an opponent's: refused as it would be a moment later.
        await forget_handle(env, case, 0, 2)
        with handle_moves_to(case, case.player_ids[1][0], (0, 2)):
            opponent, status = await play("majority-opponent", day)
        assert status == Status.FAILED and "binding_mismatch" in (await job_row(env, opponent)).error_message
        assert (await play("majority-3-of-5", day))[1] == Status.DONE

    run(ingest_database, scenario)


def test_the_search_is_repeated_under_the_lock(ingest_database):
    async def scenario(env):
        case = await new_case(env, "search-race")

        async def unlinked_meanwhile(session, *_):
            await session.execute(
                sa.delete(models.SocialAccount).where(models.SocialAccount.user_id == case.player_ids[0][0])
            )
            return {}

        # Without a hint every participant has to be on the line-up, also once the game is locked.
        lost = await submit(env, case, external_id="search-race-lost")
        with patch.object(process, "load_producers", unlinked_meanwhile):
            assert await process_job(env, lost) == Status.AWAITING_LINK
        assert await snapshot(env, case) == {}
        whole = await submit(env, case, external_id="search-race-whole")
        assert await process_job(env, whole) == Status.DONE

    run(ingest_database, scenario)


def test_an_operators_bind_is_judged_by_the_players_it_publishes(ingest_database):
    async def scenario(env):
        case = await new_case(env, "bind-race")
        async with db(env) as session:
            third_team = models.Team(tournament_id=case.tournament_id, name="Third", balancer_name="bind-race-third")
            outsider = models.User(name="bind-race-outsider")
            session.add_all([third_team, outsider])
            await session.flush()
            member = models.WorkspaceMember(workspace_id=case.workspace_id, player_id=outsider.id)
            session.add(member)
            await session.flush()
            session.add(
                models.Player(
                    tournament_id=case.tournament_id,
                    team_id=third_team.id,
                    workspace_member_id=member.id,
                    name="outsider",
                    rank=800,
                )
            )
            await session.commit()
            outsider_id = outsider.id
        await forget_handle(env, case, 0, 0)
        job_id = await upload(env, case, "bind-race-1", status=Status.AWAITING_LINK)

        async def bind():
            async with db(env) as session:
                return await process.bind_ingest_job(
                    session,
                    job_id=job_id,
                    request=BindIngestRequest(
                        encounter_game_id=case.game_id, teams=team_map(case), expected_revision=0
                    ),
                    user=admin(),
                    s3=env.s3,
                )

        for owner, code in ((case.player_ids[1][0], "binding_mismatch"), (outsider_id, "participant_other_team")):
            with handle_moves_to(case, owner, (0, 0)), pytest.raises(IngestRejected) as refused:
                await bind()
            assert (refused.value.status_code, refused.value.code) == (409, code)
        assert await snapshot(env, case) == {}
        assert (await bind()).status == Status.DONE, "a handle nobody has is a new player"

    run(ingest_database, scenario)


def test_time_refutes_the_only_fitting_game_unless_an_operator_named_it(ingest_database):
    async def scenario(env):
        case = await new_case(env, "november")
        december = datetime(2026, 12, 27, 15, tzinfo=UTC)
        november = datetime(2026, 11, 7, 18, tzinfo=UTC)
        await confirm(env, case.game_id, december + LASTS + timedelta(minutes=3))

        normal = await upload(env, case, "november-normal", started=december)
        assert await process_job(env, normal) == Status.DONE, "a unique fit needs no known offset"

        stray = await upload(env, case, "november-stray", started=november)
        assert await process_job(env, stray) == Status.AWAITING_LINK
        assert (await snapshot(env, case))["ingest_job_id"] == normal

        unclocked = await upload(env, case, "november-unclocked")
        assert await process_job(env, unclocked) == Status.DONE
        named = await upload(env, case, "november-named", started=november, hint={"encounter_id": case.encounter_id})
        assert await process_job(env, named) == Status.DONE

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
        early = await suggestion(env, job_id)
        assert (early.encounter_id, early.encounter_game_id, early.teams) == (case.encounter_id, None, team_map(case))
        await confirm(env, case.game_id, datetime.now(UTC))
        before = await job_row(env, job_id)

        found = await suggestion(env, job_id)
        assert found.model_dump() == {
            "encounter_id": case.encounter_id,
            "encounter_game_id": case.game_id,
            "teams": team_map(case),
            "map_id": case.map_id,
            "map_name": found.map_name,
            "mode_id": None,
            "mode_name": None,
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

    State = enums.EncounterGameState

    def game(game_id, *, map_id=2, encounter=10, state=State.CONFIRMED):
        seats = GameSeats(game_id, encounter, map_id, None, 0, (1, 2), {}, {}, state=state)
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
    assert offer(on_map, game(2, state=State.CANCELLED), occupied=[1]) == (10, None), "a cancelled game is not live"
    assert offer(off_map, game(4)) == (10, None)
    assert offer(game(2, state=State.AWAITING_RESULT)) == (10, None), "its map cannot be replaced yet"
    assert offer(game(1, map_id=1, state=State.AWAITING_RESULT)) == (10, 1)
    assert offer(on_map, rematch) == (None, None), "two series, one map"
    assert offer(on_map, rematch, occupied=[1]) == (11, 3)
    assert offer(game(5, map_id=None), off_map) == (10, None), "an unnamed map is not the log's"


def test_a_bind_replaces_the_reported_map_only_on_request(ingest_database):
    async def scenario(env):
        case = await new_case(env, "swap")
        async with db(env) as session:
            reported = await _other_map(session, case, "swap-reported")
            await session.execute(
                sa.update(models.EncounterGame).where(models.EncounterGame.id == case.game_id).values(map_id=reported)
            )
            await session.commit()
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

        with pytest.raises(IngestRejected) as undecided:
            await bind(replaced_map_id=reported)
        assert (undecided.value.status_code, undecided.value.code) == (409, "replace_map_unconfirmed")

        async def name_map(session, map_id, **values):
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == case.game_id)
                .values(map_id=map_id, **values)
            )

        # The open game got the log's map: a replacement is refused, never bound as a log that may decide the game.
        async with db(env) as session:
            await name_map(session, case.map_id)
            await session.commit()
        for replaced in (reported, case.map_id):
            with pytest.raises(IngestRejected) as fitting:
                await bind(replaced_map_id=replaced)
            assert (fitting.value.status_code, fitting.value.code) == (409, "binding_stale")
        async with db(env) as session:
            await name_map(session, reported)
            await session.commit()
        await confirm(env, case.game_id, datetime.now(UTC))

        # Without the map the operator saw, or with one the game no longer names, nothing is replaced.
        for request in ({}, {"replaced_map_id": case.map_id}):
            with pytest.raises(IngestRejected) as refused:
                await bind(**request)
            assert (refused.value.status_code, refused.value.code) == (409, "binding_map_mismatch")
        assert await snapshot(env, case) == {}

        # The captains correct the map between the operator's read and the lock: only the map read is replaced.
        async with db(env) as session:
            third = await _other_map(session, case, "swap-third")
            await session.commit()

        async def corrected_meanwhile(session, *_):
            await name_map(session, third)
            return {}

        async def reopened_on_the_logs_map_meanwhile(session, *_):
            await name_map(session, case.map_id, state=enums.EncounterGameState.AWAITING_RESULT, confirmed_at=None)
            return {}

        for meanwhile in (corrected_meanwhile, reopened_on_the_logs_map_meanwhile):
            with patch.object(process, "load_producers", meanwhile), pytest.raises(IngestRejected) as moved:
                await bind(replaced_map_id=reported)
            assert (moved.value.status_code, moved.value.code) == (409, "binding_stale")
        assert (await job_row(env, job_id)).status == Status.AWAITING_LINK

        read = await bind(replaced_map_id=reported)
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
        await confirm(env, case.game_id, datetime.now(UTC))
        job_id = await upload(env, case, "swap-pool-1")
        assert await process_job(env, job_id) == Status.AWAITING_LINK
        async with db(env) as session:
            with pytest.raises(IngestRejected) as refused:
                await process.bind_ingest_job(
                    session,
                    job_id=job_id,
                    request=BindIngestRequest(
                        encounter_game_id=case.game_id,
                        teams=team_map(case),
                        expected_revision=0,
                        replaced_map_id=allowed,
                    ),
                    user=admin(),
                    s3=env.s3,
                )
        assert refused.value.code == "map_not_in_pool"
        assert await snapshot(env, case) == {}

    run(ingest_database, scenario)


def test_a_decoded_push_log_that_replaces_the_map_takes_the_standing_result_at_once(ingest_database):
    async def scenario(env):
        case = await new_case(env, "swap-push")
        await _make_push(env, case)
        first, second = case.team_ids
        async with db(env) as session:
            reported = await _other_map(session, case, "swap-push-reported")
            # The series is open, and no tournament team stands behind the seats: its teams may be deleted later.
            for seat, score in zip(case.team_ids, (1, 0), strict=True):
                await session.execute(
                    sa.update(models.EncounterGameTeam)
                    .where(
                        models.EncounterGameTeam.game_id == case.game_id,
                        models.EncounterGameTeam.encounter_team_id == seat,
                    )
                    .values(score=score)
                )
            await session.commit()
        await confirm(env, case.game_id, datetime.now(UTC), map_id=reported)

        # The decoder writes a Push map as 0:0 whoever won.
        document = build_document(case, external_id="swap-push-1", events=[])
        document["hint"] = {"tournament_id": case.tournament_id}
        for fact in document["facts"]:
            if fact["stat"] == "score":
                fact["value"] = 0
        job_id = await submit(env, case, document)
        doc = MatchDoc.model_validate(document)
        ref = await store_document(env.s3, workspace_id=case.workspace_id, doc=doc, producer="decoded")
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob).where(models.IngestJob.id == job_id).values(document_ref=ref)
            )
            await session.commit()
        assert await process_job(env, job_id) == Status.AWAITING_LINK

        async with db(env) as session:
            read = await process.bind_ingest_job(
                session,
                job_id=job_id,
                request=BindIngestRequest(
                    encounter_game_id=case.game_id,
                    teams={"t1": first, "t2": second},
                    expected_revision=0,
                    replaced_map_id=reported,
                ),
                user=admin(),
                s3=env.s3,
            )
        assert read.status == Status.DONE

        async def stored():
            async with db(env) as session:
                scores = team_scores(discipline="overwatch", stat_code="score")
                rows = await session.execute(
                    sa.select(scores.c.encounter_team_id, scores.c.value)
                    .join(models.StatsMatch, models.StatsMatch.id == scores.c.match_id)
                    .where(models.StatsMatch.encounter_game_id == case.game_id)
                )
                return dict(rows.tuples().all())

        async def games_changed(**game):
            """The match layer's write to the game, then its event; the event types the consumer staged."""
            async with db(env) as session:
                await session.execute(
                    sa.update(models.EncounterGame).where(models.EncounterGame.id == case.game_id).values(**game)
                )
                await session.commit()
                before = await session.scalar(sa.select(sa.func.max(models.EventOutbox.id))) or 0
            with (
                patch.object(consumers.db, "async_session_maker", env.sf),
                patch.object(consumers, "s3_client", env.s3),
            ):
                await consumers.process_tournament_encounter_games_changed(
                    {"tournament_id": case.tournament_id, "encounter_id": case.encounter_id},
                    SimpleNamespace(headers={}, message_id=None, raw_message=None),
                    logger=logger,
                )
            async with db(env) as session:
                return set(
                    await session.scalars(
                        sa.select(models.EventOutbox.event_type).where(models.EventOutbox.id > before)
                    )
                )

        assert await stored() == {first: 1.0, second: 0.0}

        # The organizer corrects the open game before the match layer gave it the log's map.
        async with db(env) as session:
            for seat, score in zip(case.team_ids, (0, 1), strict=True):
                await session.execute(
                    sa.update(models.EncounterGameTeam)
                    .where(
                        models.EncounterGameTeam.game_id == case.game_id,
                        models.EncounterGameTeam.encounter_team_id == seat,
                    )
                    .values(score=score)
                )
            await session.commit()
        assert await games_changed(map_id=reported) == set()
        assert await stored() == {first: 1.0, second: 0.0}, "the game still names another map"

        staged = await games_changed(map_id=case.map_id)
        assert await stored() == {first: 0.0, second: 1.0}
        assert "cache_invalidated" in staged and "achievement_evaluate" not in staged
        assert await games_changed(map_id=case.map_id) == set(), "a redelivery changes nothing"

        await games_changed(state=enums.EncounterGameState.CANCELLED)
        assert await stored() == {first: 0.0, second: 0.0}

    run(ingest_database, scenario)
