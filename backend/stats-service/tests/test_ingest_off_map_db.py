"""Logs of maps no game row names: a series reported whole, a map the captains named wrong, a wrong tournament.
Real PostgreSQL, the same fixtures as ``test_ingest_binding_db``."""

from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import sqlalchemy as sa

from shared import models
from shared.core import enums
from tests.ingest_seed import add_game, build_document
from tests.test_ingest_binding_db import _other_map, db, job_row, new_case, process_job, run, submit, team_map
from tests.test_ingest_link_evidence_db import LASTS, bound_game, confirm, log_name, suggestion

Status = models.IngestJobStatus
DAY = datetime(2026, 12, 20, 12, tzinfo=UTC)


async def decide(env, case, wins, *, at=DAY + timedelta(hours=2), source="admin"):
    """The series' official result, stated whole at ``at``."""
    async with db(env) as session:
        await session.execute(
            sa.update(models.Encounter)
            .where(models.Encounter.id == case.encounter_id)
            .values(
                status=enums.EncounterStatus.COMPLETED,
                result_status=enums.EncounterResultStatus.CONFIRMED,
                result_source=source,
                confirmed_at=at,
            )
        )
        for seat, score in zip(case.team_ids, wins, strict=True):
            await session.execute(
                sa.update(models.EncounterTeam).where(models.EncounterTeam.id == seat).values(score=score)
            )
        await session.commit()


async def positions(env, case, *names):
    """Cancelled positions of the series, one per map id (``None`` = unnamed)."""
    async with db(env) as session:
        ids = []
        for map_id in names:
            game_id = await add_game(session, case)
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == game_id)
                .values(map_id=map_id, state=enums.EncounterGameState.CANCELLED)
            )
            ids.append(game_id)
        await session.commit()
        return ids


async def retire(env, case):
    """The seed's planned game becomes the unnamed position every room leaves behind."""
    async with db(env) as session:
        await session.execute(
            sa.update(models.EncounterGame)
            .where(models.EncounterGame.id == case.game_id)
            .values(map_id=None, state=enums.EncounterGameState.CANCELLED)
        )
        await session.commit()


async def scored(env, game_id, scores):
    async with db(env) as session:
        for seat, score in scores.items():
            await session.execute(
                sa.update(models.EncounterGameTeam)
                .where(models.EncounterGameTeam.game_id == game_id, models.EncounterGameTeam.encounter_team_id == seat)
                .values(score=score)
            )
        await session.commit()


async def maps(env, case, *slugs):
    async with db(env) as session:
        ids = [await _other_map(session, case, slug) for slug in slugs]
        await session.commit()
        return ids


async def rematch(env, case, *, tournament_id=None):
    """Another series of the same line-ups, in this tournament or another one."""
    async with db(env) as session:
        encounter = models.Encounter(
            workspace_id=case.workspace_id,
            discipline=case.discipline,
            tournament_id=tournament_id or case.tournament_id,
            scoring_rule_id=case.scoring_rule_id,
            name="Rematch",
            slot_count=2,
            status=enums.EncounterStatus.OPEN,
        )
        session.add(encounter)
        await session.flush()
        seats = []
        for index, members in enumerate(case.member_ids):
            seat = models.EncounterTeam(
                encounter_id=encounter.id,
                tournament_id=encounter.tournament_id,
                slot=index + 1,
                name=f"Team {index + 1}",
                active=True,
            )
            session.add(seat)
            await session.flush()
            session.add_all(
                models.EncounterTeamMember(
                    encounter_id=encounter.id,
                    encounter_team_id=seat.id,
                    active=True,
                    workspace_member_id=member,
                    display_name_snapshot="player",
                    rank=800,
                )
                for member in members
            )
            seats.append(seat.id)
        other = replace(case, encounter_id=encounter.id, tournament_id=encounter.tournament_id, team_ids=seats)
        other.game_id = await add_game(session, other)
        await session.commit()
        return other


async def play(env, case, name, *, started=DAY, score=(2, 1), map=None, uploader=None, tournament_id=None, **changes):
    """A log of the case's teams, filed under the tournament and not processed yet."""
    document = build_document(case, external_id=name, **({} if map is None else {"map": map}), **changes)
    document["hint"] = {"tournament_id": tournament_id or case.tournament_id}
    for fact in document["facts"]:
        if fact["stat"] == "score":
            fact["value"] = score[0 if fact["team"] == "t1" else 1]
    job_id = await submit(env, case, document)
    async with db(env) as session:
        await session.execute(
            sa.update(models.IngestJob)
            .where(models.IngestJob.id == job_id)
            .values(uploader_user_id=uploader, filename=None if started is None else log_name(started))
        )
        await session.commit()
    return job_id


def test_a_series_reported_whole_takes_as_many_logs_as_its_result_counts(ingest_database):
    async def scenario(env):
        case = await new_case(env, "whole")
        first, second = case.team_ids
        await maps(env, case, "whole-b", "whole-c", "whole-d")
        await confirm(env, case.game_id, DAY + LASTS)
        await scored(env, case.game_id, {first: 1, second: 2})
        free = await positions(env, case, None, None, None)

        early = await play(env, case, "whole-early", map="whole-b")
        assert await process_job(env, early) == Status.AWAITING_LINK, "an undecided series has no unnamed maps"
        # 2:1, and the one named map went to the second team: both maps left are the first team's.
        await decide(env, case, (2, 1))
        lost = await play(env, case, "whole-lost", map="whole-b", score=(0, 2))
        assert await process_job(env, lost) == Status.AWAITING_LINK, "the result has no other win for that team"

        offered = await suggestion(env, early)
        assert (offered.encounter_game_id, offered.teams, offered.replaces_map) == (free[0], team_map(case), False)

        won = await play(env, case, "whole-b", map="whole-b", started=DAY + timedelta(minutes=15))
        assert await process_job(env, won) == Status.DONE
        assert await bound_game(env, won) == free[0]
        # A raw Push log carries 0:0: any map the result still counts may be its.
        push = await play(env, case, "whole-c", map="whole-c", score=(0, 0), started=DAY + timedelta(minutes=30))
        assert await process_job(env, push) == Status.DONE
        assert await bound_game(env, push) == free[1]
        extra = await play(env, case, "whole-d", map="whole-d", started=DAY + timedelta(minutes=45))
        assert await process_job(env, extra) == Status.AWAITING_LINK, "three maps were played, three are accounted for"
        stale = await play(env, case, "whole-november", map="whole-d", started=DAY - timedelta(days=40))
        assert await process_job(env, stale) == Status.AWAITING_LINK

    run(ingest_database, scenario)


def test_a_second_recording_of_a_map_takes_no_second_position(ingest_database):
    async def scenario(env):
        case = await new_case(env, "copies")
        await maps(env, case, "copies-b", "copies-c")
        await retire(env, case)
        await positions(env, case, None)
        await decide(env, case, (2, 0))
        one = await play(env, case, "copies-one", map="copies-b")
        assert await process_job(env, one) == Status.DONE
        taken = await bound_game(env, one)
        copy = await play(env, case, "copies-two", map="copies-b", started=DAY + timedelta(hours=1), duration_s=605)
        assert await process_job(env, copy) == Status.DONE
        assert await bound_game(env, copy) == taken
        second = await play(env, case, "copies-c", map="copies-c", started=DAY + timedelta(minutes=20))
        assert await process_job(env, second) == Status.DONE

    run(ingest_database, scenario)


def test_only_a_recording_of_the_same_play_joins_its_position(ingest_database):
    async def scenario(env):
        case = await new_case(env, "joins")
        await maps(env, case, "joins-b")
        await retire(env, case)
        await decide(env, case, (1, 0))
        one = await play(env, case, "joins-one", map="joins-b")
        assert await process_job(env, one) == Status.DONE
        taken = await bound_game(env, one)

        week_later = await play(env, case, "joins-week", map="joins-b", started=DAY + timedelta(days=7))
        assert await process_job(env, week_later) == Status.AWAITING_LINK, "the same hour of another day"
        two_days = await play(env, case, "joins-days", map="joins-b", started=DAY - timedelta(days=2))
        assert await process_job(env, two_days) == Status.AWAITING_LINK, "no two clocks are two days apart"
        lost = await play(env, case, "joins-lost", map="joins-b", score=(0, 2), started=DAY + timedelta(hours=1))
        assert await process_job(env, lost) == Status.AWAITING_LINK, "the other team won that one"

        # The room annuls the map: its statistics stay, and the replay has a position of its own.
        async with db(env) as session:
            await session.execute(
                sa.update(models.EncounterGame).where(models.EncounterGame.id == taken).values(confirmed_at=DAY + LASTS)
            )
            await session.commit()
        (free,) = await positions(env, case, None)
        replay = await play(env, case, "joins-replay", map="joins-b", started=DAY + timedelta(hours=1))
        assert await process_job(env, replay) == Status.DONE
        assert (await bound_game(env, replay), await bound_game(env, one)) == (free, taken)

    run(ingest_database, scenario)


def test_a_replaced_line_up_neither_takes_nor_gives_the_maps_of_the_result(ingest_database):
    async def scenario(env):
        case = await new_case(env, "replaced")
        first, second = case.team_ids
        await confirm(env, case.game_id, DAY - timedelta(hours=3))
        await scored(env, case.game_id, {first: 2, second: 0})
        (old,) = await positions(env, case, None)
        async with db(env) as session:
            await session.execute(
                sa.update(models.EncounterTeam).where(models.EncounterTeam.id == second).values(active=False)
            )
            successor = models.EncounterTeam(
                encounter_id=case.encounter_id, tournament_id=case.tournament_id, slot=2, name="Successor", active=True
            )
            session.add(successor)
            await session.flush()
            session.add_all(
                models.EncounterTeamMember(
                    encounter_id=case.encounter_id,
                    encounter_team_id=successor.id,
                    active=True,
                    workspace_member_id=member,
                    display_name_snapshot="player",
                    rank=800,
                )
                for member in case.member_ids[1]
            )
            await session.commit()
        case.team_ids = [first, successor.id]
        await maps(env, case, "replaced-b")
        await decide(env, case, (1, 0))
        scoreless = await play(env, case, "replaced-1", map="replaced-b", score=(0, 0))
        assert await process_job(env, scoreless) == Status.AWAITING_LINK, "the only position is the old line-up's"
        (free,) = await positions(env, case, None)
        won = await play(env, case, "replaced-2", map="replaced-b")
        assert await process_job(env, won) == Status.DONE, "the old line-up's map is none of the result's"
        assert await bound_game(env, won) == free != old

    run(ingest_database, scenario)


def test_an_attached_log_still_has_to_agree_with_the_series_result(ingest_database):
    async def scenario(env):
        case = await new_case(env, "agrees")
        await retire(env, case)
        await decide(env, case, (1, 0))

        async def attach(name, score):
            log = await play(env, case, name, score=score)
            async with db(env) as session:
                await session.execute(
                    sa.update(models.IngestJob)
                    .where(models.IngestJob.id == log)
                    .values(hint_encounter_id=case.encounter_id)
                )
                await session.commit()
            return await process_job(env, log)

        assert await attach("agrees-lost", (0, 2)) == Status.AWAITING_LINK
        assert await attach("agrees-won", (2, 0)) == Status.DONE

    run(ingest_database, scenario)


def test_an_annulled_game_is_no_place_for_a_log(ingest_database):
    async def scenario(env):
        case = await new_case(env, "annulled")
        await confirm(env, case.game_id, DAY + LASTS)
        async with db(env) as session:
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == case.game_id)
                .values(state=enums.EncounterGameState.CANCELLED)
            )
            await session.commit()
        await decide(env, case, (2, 0))
        log = await play(env, case, "annulled-1")
        assert await process_job(env, log) == Status.AWAITING_LINK
        (free,) = await positions(env, case, None)
        again = await play(env, case, "annulled-2")
        assert await process_job(env, again) == Status.DONE
        assert await bound_game(env, again) == free

    run(ingest_database, scenario)


def test_two_logs_of_one_series_processed_at_once_take_two_positions(ingest_database):
    async def scenario(env):
        case = await new_case(env, "parallel")
        await maps(env, case, "parallel-b", "parallel-c")
        await retire(env, case)
        await positions(env, case, None)
        await decide(env, case, (2, 0))
        logs = [await play(env, case, f"parallel-{name}", map=f"parallel-{name}") for name in "bc"]
        assert await asyncio.gather(*(process_job(env, log) for log in logs)) == [Status.DONE, Status.DONE]
        assert len({await bound_game(env, log) for log in logs}) == 2

    run(ingest_database, scenario)


def test_two_series_of_the_same_teams_are_told_apart_by_the_neighbouring_log(ingest_database):
    async def scenario(env):
        case = await new_case(env, "again")
        uploader = case.player_ids[0][0]
        named, _ = await maps(env, case, "again-b", "again-c")
        other = await rematch(env, case)
        await retire(env, case)
        await decide(env, case, (2, 0), at=DAY + timedelta(hours=1))

        live = await play(env, case, "again-live", map="again-b", uploader=uploader)
        assert await process_job(env, live) == Status.AWAITING_LINK, "the rematch is on: the log may be of it"
        await retire(env, other)
        await positions(env, case, None)
        await positions(env, other, named, None)
        await decide(env, other, (2, 0), at=DAY + timedelta(hours=4))

        by_name = await play(
            env, case, "again-named", map="again-b", started=DAY + timedelta(hours=3), uploader=uploader
        )
        assert await process_job(env, by_name) == Status.DONE
        async with db(env) as session:
            bound = await session.get_one(models.EncounterGame, await bound_game(env, by_name))
            assert (bound.encounter_id, bound.map_id) == (other.encounter_id, named), "only the rematch picked this map"

        far = await play(env, case, "again-far", map="again-c", uploader=uploader)
        stranger = await play(env, case, "again-stranger", map="again-c", started=DAY + timedelta(hours=3, minutes=12))
        for log in (far, stranger):
            assert await process_job(env, log) == Status.AWAITING_LINK, "either series has a map to spare"
        near = await play(
            env, case, "again-near", map="again-c", started=DAY + timedelta(hours=3, minutes=20), uploader=uploader
        )
        assert await process_job(env, near) == Status.DONE
        async with db(env) as session:
            assert (await session.get_one(models.EncounterGame, await bound_game(env, near))).encounter_id == (
                other.encounter_id
            )

    run(ingest_database, scenario)


def test_a_bound_log_gives_the_uploaders_logs_around_it_another_try(ingest_database):
    async def scenario(env):
        case = await new_case(env, "around")
        uploader = case.player_ids[0][0]
        await maps(env, case, "around-b")
        started = {"near": DAY + timedelta(minutes=20), "late": DAY + timedelta(hours=5), "other": DAY}
        parked = {
            name: await play(
                env, case, f"around-{name}", map="around-b", started=at, uploader=None if name == "other" else uploader
            )
            for name, at in started.items()
        }
        for log in parked.values():
            assert await process_job(env, log) == Status.AWAITING_LINK
        assert await process_job(env, await play(env, case, "around-bound", uploader=uploader)) == Status.DONE
        assert {name: (await job_row(env, log)).status for name, log in parked.items()} == {
            "near": Status.PENDING,
            "late": Status.AWAITING_LINK,
            "other": Status.AWAITING_LINK,
        }

    run(ingest_database, scenario)


def test_a_map_the_captains_named_wrong_is_the_logs(ingest_database):
    async def scenario(env):
        case = await new_case(env, "misnamed")
        first, second = case.team_ids
        reported, other = await maps(env, case, "misnamed-reported", "misnamed-other")
        async with db(env) as session:
            later = await add_game(session, case, map_id=other)
            await session.commit()
        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3), map_id=reported)
        await scored(env, case.game_id, {first: 2, second: 1})
        await confirm(env, later, DAY + timedelta(minutes=33))
        await scored(env, later, {first: 0, second: 2})
        log = await play(env, case, "misnamed-open")
        assert await process_job(env, log) == Status.AWAITING_LINK, "an undecided series keeps its maps"
        await decide(env, case, (1, 1), source="games")

        lost = await play(env, case, "misnamed-lost", score=(1, 2))
        assert await process_job(env, lost) == Status.AWAITING_LINK, "the game in time was won by the other team"
        untimed = await play(env, case, "misnamed-untimed", started=DAY + timedelta(minutes=40))
        assert await process_job(env, untimed) == Status.AWAITING_LINK

        log = await play(env, case, "misnamed-log")
        assert await process_job(env, log) == Status.DONE
        assert await bound_game(env, log) == case.game_id
        async with db(env) as session:
            event = await session.scalar(
                sa.select(models.EventOutbox.payload_json)
                .where(models.EventOutbox.event_type == "match_ingested")
                .order_by(models.EventOutbox.id.desc())
                .limit(1)
            )
        assert (event["encounter_game_id"], event["map_id"], event["replaced_map_id"]) == (
            case.game_id,
            case.map_id,
            reported,
        )

    run(ingest_database, scenario)


def test_a_position_that_names_the_logs_map_comes_before_renaming_another(ingest_database):
    async def scenario(env):
        case = await new_case(env, "picked")
        first, second = case.team_ids
        (played,) = await maps(env, case, "picked-played")
        # An hour after its result another map ends: under some time zone that result followed it.
        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3) - timedelta(hours=1), map_id=played)
        await scored(env, case.game_id, {first: 2, second: 1})
        await decide(env, case, (2, 0))
        early = await play(env, case, "picked-early")
        assert await process_job(env, early) == Status.AWAITING_LINK, "it may as well be the map nobody entered"
        (picked,) = await positions(env, case, case.map_id)
        log = await play(env, case, "picked-1")
        assert await process_job(env, log) == Status.DONE
        assert await bound_game(env, log) == picked

    run(ingest_database, scenario)


def test_a_log_without_a_winner_renames_no_map_while_the_result_counts_an_unnamed_one(ingest_database):
    async def scenario(env):
        case = await new_case(env, "scoreless")
        first, second = case.team_ids
        (reported,) = await maps(env, case, "scoreless-reported")
        await confirm(env, case.game_id, DAY + LASTS + timedelta(minutes=3), map_id=reported)
        await scored(env, case.game_id, {first: 2, second: 1})
        (free,) = await positions(env, case, None)
        await decide(env, case, (2, 0))
        scoreless = await play(env, case, "scoreless-1", score=(0, 0), started=DAY + timedelta(minutes=20))
        assert await process_job(env, scoreless) == Status.DONE
        assert await bound_game(env, scoreless) == free
        # Now every map but the misnamed one has its log.
        rest = await play(env, case, "scoreless-2", score=(0, 0))
        assert await process_job(env, rest) == Status.DONE
        assert await bound_game(env, rest) == case.game_id

    run(ingest_database, scenario)


def test_a_log_filed_under_another_tournament_goes_where_everyone_in_it_played(ingest_database):
    async def scenario(env):
        case = await new_case(env, "filed")
        async with db(env) as session:
            wrong = models.Tournament(
                workspace_id=case.workspace_id, discipline=case.discipline, name="Wrong cup", slug="filed-wrong-cup"
            )
            session.add(wrong)
            await session.commit()
            wrong_id = wrong.id
        await maps(env, case, "filed-b", "filed-c")
        await confirm(env, case.game_id, DAY + LASTS)
        await scored(env, case.game_id, {case.team_ids[0]: 2, case.team_ids[1]: 1})
        await positions(env, case, None, None)
        await decide(env, case, (3, 0))

        # Two of them met each other in the wrong cup too: that is not these teams' match.
        other = await rematch(env, case, tournament_id=wrong_id)
        async with db(env) as session:
            await session.execute(
                sa.delete(models.EncounterTeamMember).where(
                    models.EncounterTeamMember.encounter_id == other.encounter_id,
                    models.EncounterTeamMember.workspace_member_id.not_in([side[0] for side in case.member_ids]),
                )
            )
            await session.commit()
        await retire(env, other)
        plain = await play(env, case, "filed-plain", tournament_id=wrong_id)
        assert await process_job(env, plain) == Status.DONE
        assert await bound_game(env, plain) == case.game_id
        playing = await rematch(env, case)
        live = await play(env, case, "filed-live", map="filed-b", tournament_id=wrong_id)
        assert await process_job(env, live) == Status.AWAITING_LINK, "these teams are playing again right now"
        await retire(env, playing)
        unnamed = await play(env, case, "filed-unnamed", map="filed-b", tournament_id=wrong_id)
        assert await process_job(env, unnamed) == Status.DONE

        async with db(env) as session:
            await session.execute(
                sa.delete(models.EncounterTeamMember).where(
                    models.EncounterTeamMember.workspace_member_id == case.member_ids[0][0]
                )
            )
            await session.commit()
        stand_in = await play(env, case, "filed-stand-in", map="filed-c", tournament_id=wrong_id)
        assert await process_job(env, stand_in) == Status.AWAITING_LINK, "across tournaments everyone has to match"
        assert await process_job(env, await play(env, case, "filed-right", map="filed-c")) == Status.DONE

    run(ingest_database, scenario)


def test_a_log_attached_to_a_match_its_teams_never_played_goes_to_theirs(ingest_database):
    async def scenario(env):
        case = await new_case(env, "attached", players_per_team=5)
        other = await rematch(env, case)
        async with db(env) as session:
            await session.execute(
                sa.delete(models.EncounterTeamMember).where(
                    models.EncounterTeamMember.encounter_id == other.encounter_id,
                    models.EncounterTeamMember.workspace_member_id.not_in([side[0] for side in case.member_ids]),
                )
            )
            await session.commit()
        log = await play(env, case, "attached-1")
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob)
                .where(models.IngestJob.id == log)
                .values(hint_encounter_id=other.encounter_id)
            )
            await session.execute(
                sa.update(models.EncounterGame)
                .where(models.EncounterGame.id == other.game_id)
                .values(map_id=await _other_map(session, case, "attached-elsewhere"))
            )
            await session.commit()
        assert await process_job(env, log) == Status.DONE
        assert await bound_game(env, log) == case.game_id

        # Once the hint is dropped, one player a side on the only game with this map is not a match either.
        async with db(env) as session:
            await session.execute(
                sa.delete(models.EncounterTeamMember).where(
                    models.EncounterTeamMember.encounter_id == case.encounter_id,
                    models.EncounterTeamMember.workspace_member_id.not_in([side[0] for side in case.member_ids]),
                )
            )
            await session.commit()
        stray = await play(env, case, "attached-2")
        async with db(env) as session:
            await session.execute(
                sa.update(models.IngestJob)
                .where(models.IngestJob.id == stray)
                .values(hint_encounter_id=other.encounter_id)
            )
            await session.commit()
        assert await process_job(env, stray) == Status.AWAITING_LINK

    run(ingest_database, scenario)


def test_a_log_of_another_play_never_replaces_the_statistics_of_the_only_game_on_its_map(ingest_database):
    async def scenario(env):
        case = await new_case(env, "plays")
        await confirm(env, case.game_id, DAY + LASTS)
        own = await play(env, case, "plays-own")
        assert await process_job(env, own) == Status.DONE

        for name, changes in {
            "minutes": {"started": DAY + timedelta(hours=1, minutes=20)},
            "length": {"duration_s": 900},
        }.items():
            other = await play(env, case, f"plays-{name}", **changes)
            assert await process_job(env, other) == Status.AWAITING_LINK
        # The same play recorded two time zones away.
        copy = await play(env, case, "plays-copy", started=DAY + timedelta(hours=2, minutes=1), duration_s=612)
        assert await process_job(env, copy) == Status.DONE
        assert await bound_game(env, copy) == case.game_id

    run(ingest_database, scenario)


def test_the_number_of_the_log_chooses_between_series_reported_whole(ingest_database):
    async def scenario(env):
        case = await new_case(env, "numbered")
        again = await rematch(env, case)
        await maps(env, case, "numbered-b", "numbered-c")
        for series in (case, again):
            await retire(env, series)
            await decide(env, series, (1, 0))

        async def numbered(name, map, number, **kwargs):
            log = await play(env, case, name, map=map, **kwargs)
            async with db(env) as session:
                await session.execute(
                    sa.update(models.IngestJob).where(models.IngestJob.id == log).values(lobby_encounter_id=number)
                )
                await session.commit()
            return log

        parked = await numbered("numbered-1", "numbered-b", None)
        assert await process_job(env, parked) == Status.AWAITING_LINK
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

        chosen = await numbered("numbered-2", "numbered-c", again.encounter_id)
        assert await process_job(env, chosen) == Status.DONE
        assert await bound_game(env, chosen) == again.game_id
        # The lobby stayed open for the next series: its number names one that has no map left.
        stale = await numbered("numbered-3", "numbered-b", again.encounter_id, started=DAY + timedelta(minutes=30))
        assert await process_job(env, stale) == Status.DONE
        assert await bound_game(env, stale) == case.game_id

    run(ingest_database, scenario)
