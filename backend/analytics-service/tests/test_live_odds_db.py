"""Title odds on real rows: what they are computed from, when, and who replaces whom.

Real Postgres. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, Mock, patch

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.core import enums
from shared.disciplines.overwatch.analytics.features.team_elo import load_rosters, load_series
from shared.disciplines.overwatch.analytics.models.win_model import WinModel
from shared.repository import AnalyticsTournamentOddsRepository
from shared.services.encounter.result import reopen
from shared.testing.db import real_db_sessionmaker
from src.domain import odds
from src.services import live_odds
from src.services.analytics.read_queries import analytics_read_service
from src.services.ml.inference import runner
from src.worker.live_odds import refresh_live_odds
from tests.field import Field, run_rolled_back, sessions_on
from tests.ow_analytics import exports as ow_exports

odds_repo = AnalyticsTournamentOddsRepository()


@contextmanager
def _trained(session: AsyncSession, model: WinModel | None = None) -> Iterator[None]:
    """The worker on the test's connection, with this win model."""
    model = model or WinModel(rank_weight=0.24, elo_weight=0.7, spread=0.9)
    with (
        patch("src.core.db.async_session_maker", sessions_on(session.bind)),
        patch.object(runner, "load_artifact_or_none", return_value=model),
    ):
        yield


async def _register_model(session: AsyncSession) -> None:
    standings = ow_exports.MODELS["standings"]
    algorithm = await runner.registry_service.ensure_algorithm(session, standings.algorithm_name)
    await runner.registry_service.register_artifact(
        session,
        discipline="overwatch",
        algorithm_id=algorithm.id,
        model_kind=standings.model_kind,
        role_id=None,
        version=standings.model_version,
        storage_uri="file:///nowhere",
        feature_version="test",
        training_cutoff_tournament_id=None,
        metrics={"trained_through": "2000-01-01"},
        feature_importance=None,
    )


async def _tick(session: AsyncSession, *moved: Field) -> None:
    """The standings of these tournaments complete one more generation; then the scheduler fires."""
    for field in moved:
        await field.recalculated()
    await session.commit()
    await refresh_live_odds()


async def _odds(session: AsyncSession, field: Field) -> sa.Row:
    """The stored columns, which a later run cannot change under the test."""
    stored = models.AnalyticsTournamentOdds
    return (
        await session.execute(
            sa.select(stored.status, stored.generation, stored.teams, stored.start, stored.computed_at).where(
                stored.tournament_id == field.tournament.id
            )
        )
    ).one()


async def _group_of_four(session: AsyncSession, **columns) -> tuple[Field, list[int], list[models.Encounter]]:
    """Four equal teams in one round robin with every series drawn."""
    field = await Field(session).open(**columns)
    teams = [await field.team(3000, 3000) for _ in range(4)]
    a, b, c, d = teams
    stage = await field.stage("round_robin")
    group = await field.item(stage, *teams)
    rounds = [((a, b), (c, d)), ((a, c), (b, d)), ((a, d), (b, c))]
    drawn = [await field.series(stage, n, pair, item=group) for n, pairs in enumerate(rounds, 1) for pair in pairs]
    return field, teams, drawn


def test_the_series_are_read_in_order_and_a_technical_loss_counts_only_its_maps() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        red, blue, green = [await field.team(3000, 3100) for _ in range(3)]
        playoff = await field.stage("single_elimination", order=2)
        group = await field.stage("round_robin", order=1)
        await field.series(playoff, 1, (red, blue), (2, 1))
        await field.series(group, 2, (blue, green), (1, 1), best_of=2)
        await field.series(group, 1, (green, red), (0, 2))
        await field.series(group, 3, (red, blue))  # not played
        await field.series(group, 3, (red, None))  # half seated
        lost_in_the_room = await field.series(group, 4, (red, green), (2, 3), best_of=5)
        lost_before_it = await field.series(group, 5, (red, green), (0, 2))
        replayed = await field.series(group, 6, (red, green), (2, 0))
        now = datetime.now(UTC)
        await field.add(
            *(
                models.EncounterRoomEvent(
                    encounter_id=encounter.id, action="technical_loss", source="admin", created_at=now
                )
                for encounter in (lost_in_the_room, lost_before_it, replayed)
            )
        )
        await field.confirmed_map(lost_in_the_room, 1, 1, 2, places=True)
        await field.confirmed_map(lost_in_the_room, 2, 3, 2, places=False)
        await field.confirmed_map(lost_in_the_room, 3, 2, 2, places=False)  # a drawn map is nobody's
        await field.add(
            models.EncounterResultAudit(
                encounter_id=replayed.id,
                result_version=2,
                snapshot_scope="encounter",
                action=enums.EncounterResultAuditAction.CONFIRM,
                to_result_status=enums.EncounterResultStatus.CONFIRMED,
                after=[],
                source="admin",
                created_at=now + timedelta(hours=1),
            )
        )

        series = await load_series(session, [field.tournament.id])
        assert [tuple(row[1:]) for row in series.itertuples(index=False)] == [
            (green, red, 0, 2),
            (blue, green, 1, 1),
            (red, green, 2, 0),
            (red, green, 2, 0),
            (red, blue, 2, 1),
        ]

        rosters = await load_rosters(session, [field.tournament.id])
        assert {team: len(people) for team, people in rosters.items()} == {red: 2, blue: 2, green: 2}

    run_rolled_back(check)


def test_a_map_of_a_lineup_that_was_replaced_says_nothing_about_the_new_one() -> None:
    """A beat B on a map; a correction upstream put C in B's seat, and C forfeited."""

    async def check(session) -> None:
        field = await Field(session).open()
        a, b, c = [await field.team(3000) for _ in range(3)]
        stage = await field.stage("single_elimination")
        series = await field.series(stage, 1, (a, b))
        await field.confirmed_map(series, 1, 1, 2, places=True)
        (_, old) = await field.seats(series)
        old.active = False
        await session.flush()
        await field.add(
            models.EncounterTeam(
                encounter_id=series.id, tournament_id=field.tournament.id, slot=2, team_id=c, name=str(c)
            ),
            models.EncounterRoomEvent(
                encounter_id=series.id, action="technical_loss", source="admin", created_at=datetime.now(UTC)
            ),
        )
        await field.finish(series, 2, 0)
        assert (await load_series(session, [field.tournament.id])).empty

        # A map the two of them did play counts.
        await field.confirmed_map(series, 2, 2, 1, places=True)
        rows = (await load_series(session, [field.tournament.id])).itertuples(index=False)
        assert [tuple(row[1:]) for row in rows] == [(a, c, 0, 1)]

    run_rolled_back(check)


def test_an_older_generation_never_replaces_a_newer_one() -> None:
    async def check(session) -> None:
        tournament = (await Field(session).open()).tournament
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        assert await odds_repo.upsert(session, {**row, "generation": 5})
        assert not await odds_repo.upsert(session, {**row, "generation": 4, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "ready"
        # The same generation may be stored again.
        assert await odds_repo.upsert(session, {**row, "generation": 5, "status": "waiting"})
        assert (await odds_repo.get(session, tournament.id)).status == "waiting"

    run_rolled_back(check)


def test_a_failed_run_never_replaces_the_ready_odds_of_its_generation() -> None:
    async def check(session) -> None:
        tournament = (await Field(session).open()).tournament
        row = {"tournament_id": tournament.id, "generation": 8, "teams": [{"team_id": 1}]}
        failed = {"tournament_id": tournament.id, "status": "failed", "teams": []}
        assert await odds_repo.upsert(session, {**failed, "generation": 8})
        assert await odds_repo.upsert(session, {**row, "status": "ready"})
        assert not await odds_repo.upsert(session, {**failed, "generation": 8})
        stored = await odds_repo.get(session, tournament.id)
        assert (stored.status, stored.teams) == ("ready", [{"team_id": 1}])
        assert await odds_repo.upsert(session, {**failed, "generation": 9})

    run_rolled_back(check)


def test_a_run_without_start_chances_keeps_the_stored_ones() -> None:
    async def check(session) -> None:
        tournament = (await Field(session).open()).tournament
        row = {"tournament_id": tournament.id, "status": "ready", "teams": []}
        await odds_repo.upsert(session, {**row, "generation": 1, "start": {"7": 0.25}})
        await odds_repo.upsert(session, {**row, "generation": 2, "start": {"7": 0.5}})
        await odds_repo.upsert(session, {**row, "generation": 3, "start": None})
        await odds_repo.upsert(session, {**row, "generation": 4})
        stored = await odds_repo.get(session, tournament.id)
        assert (stored.generation, stored.start) == (4, {"7": 0.5})

    run_rolled_back(check)


def test_a_tick_picks_the_live_tournaments_of_verified_workspaces_whose_results_moved() -> None:
    async def check(session) -> None:
        live = await Field(session).open(tier="verified")
        hidden = await Field(session).open(is_hidden=True)
        current = await Field(session).open()
        others = [
            await Field(session).open(tier="unverified"),
            await Field(session).open(status=enums.TournamentStatus.COMPLETED),
            await Field(session).open(status=enums.TournamentStatus.ANNOUNCEMENT),
            await Field(session).open(discipline="lol"),
        ]
        await Field(session).open()  # nothing has been calculated for it
        for field in (live, hidden, current, *others):
            await field.recalculated()
        await odds_repo.upsert(
            session, {"tournament_id": current.tournament.id, "generation": 1, "status": "failed", "teams": []}
        )

        async def stale() -> list[tuple[int, int, int]]:
            return sorted(tuple(row) for row in await live_odds.live_odds_service.stale(session))

        def row(field: Field, generation: int) -> tuple[int, int, int]:
            return field.tournament.id, field.workspace.id, generation

        assert await stale() == [row(live, 1), row(hidden, 1)]
        await current.recalculated()
        assert await stale() == [row(live, 1), row(hidden, 1), row(current, 2)]

    run_rolled_back(check)


def test_every_result_and_correction_moves_the_odds_and_the_chances_before_the_start_stay() -> None:
    async def check(session) -> None:
        field, (a, b, c, d), drawn = await _group_of_four(session)
        await _register_model(session)

        async def title(team: int) -> float:
            return {row["team_id"]: row["title"] for row in (await _odds(session, field)).teams}[team]

        with _trained(session):
            await _tick(session, field)
            before = await _odds(session, field)
            assert (before.status, before.generation) == ("ready", 1)
            start = before.start
            assert start is not None and set(start) == {str(team) for team in (a, b, c, d)}
            assert sum(start.values()) == pytest.approx(1)
            assert all(row["place"] is None for row in before.teams)
            computed_at = before.computed_at
            assert not await analytics_read_service.has_finished_series(session, field.tournament.id)

            await _tick(session)  # nothing moved: nothing runs
            assert (await _odds(session, field)).computed_at == computed_at

            await field.finish(drawn[0], 2, 0)
            await _tick(session, field)
            won = await title(a)
            assert won > start[str(a)] + 0.1
            assert await analytics_read_service.has_finished_series(session, field.tournament.id)

            await field.finish(drawn[0], 0, 2)
            await _tick(session, field)
            assert await title(a) < start[str(a)] - 0.1
            assert (await _odds(session, field)).start == start

            for encounter, score in zip(drawn, [(2, 0), (2, 0), (2, 0), (2, 0), (2, 0), (2, 0)], strict=True):
                await field.finish(encounter, *score)
            await _tick(session, field)
            last = await _odds(session, field)
            assert {row["team_id"]: row["place"] for row in last.teams} == {a: 1, b: 2, c: 3, d: 4}
            assert await title(a) == 1

        event = models.WorkspaceEvent
        sent = await session.scalars(sa.select(event.payload).where(event.tournament_id == field.tournament.id))
        assert list(sent) == [{"resources": ["tournament.odds"]}] * 4

    run_rolled_back(check)


Step = tuple[int, list[tuple[int, int | None]], dict[str, float]]


async def _steps(session: AsyncSession, field: Field) -> list[Step]:
    """``(generation, [(encounter, winner)], title)`` of every stored step, in order."""
    return [
        (step.generation, [(one["encounter_id"], one["winner"]) for one in step.results], step.title)
        for step in await odds_repo.steps(session, field.tournament.id)
    ]


def test_a_step_is_kept_per_change_and_only_results_are_credited_to_a_series() -> None:
    async def check(session) -> None:
        field, (a, _, c, _), drawn = await _group_of_four(session)
        await _register_model(session)
        first, second, third, *_, last = drawn

        async def now() -> dict[str, float]:
            return {str(row["team_id"]): row["title"] for row in (await _odds(session, field)).teams}

        with _trained(session):
            await _tick(session, field)
            assert await _steps(session, field) == []  # the start is in the odds row

            await field.confirm(first, 2, 0)
            await _tick(session, field)
            assert await _steps(session, field) == [(2, [(first.id, a)], await now())]
            one = await now()

            # A generation that moves nothing leaves nothing.
            await _tick(session, field)
            assert await _steps(session, field) == [(2, [(first.id, a)], one)]

            # No result, other chances: a step of its own, and the next such change replaces it.
            for generation, best_of in ((4, 1), (5, 5)):
                last.best_of = best_of
                await _tick(session, field)
                changed = await now()
                assert changed != one
                assert await _steps(session, field) == [(2, [(first.id, a)], one), (generation, [], changed)]
            await _tick(session, field)
            assert await _steps(session, field) == [(2, [(first.id, a)], one), (5, [], changed)]

            # Two results before the next run are one step.
            await field.confirm(second, 2, 1)
            await field.confirm(third, 1, 1)
            await _tick(session, field)
            assert await _steps(session, field) == [
                (2, [(first.id, a)], one),
                (5, [], changed),
                (7, [(second.id, c), (third.id, None)], await now()),
            ]

            # A correction keeps the change before it, or takes it along with the result it came after.
            await reopen(session, second, actor_user_id=None, reason="not played")
            await _tick(session, field)
            steps = await _steps(session, field)
            assert steps[:2] == [(2, [(first.id, a)], one), (5, [], changed)]
            assert steps[2:] == [(8, [(third.id, None)], await now())]
            await reopen(session, first, actor_user_id=None, reason="not played")
            await _tick(session, field)
            assert await _steps(session, field) == [(9, [(third.id, None)], await now())]

            # Without a result only the change is left, and with it undone the start alone.
            await reopen(session, third, actor_user_id=None, reason="not played")
            await _tick(session, field)
            assert await _steps(session, field) == [(10, [], await now())]
            last.best_of = 3
            await _tick(session, field)
            assert await _steps(session, field) == []

    run_rolled_back(check)


def test_a_corrected_or_revoked_result_takes_back_the_steps_that_counted_it() -> None:
    async def check(session) -> None:
        field, (a, b, c, d), drawn = await _group_of_four(session)
        await _register_model(session)
        first, second, third, *_ = drawn

        async def counted() -> list[list[tuple[int, int | None]]]:
            steps = await _steps(session, field)
            assert not steps or steps[-1][2] == {
                str(row["team_id"]): row["title"] for row in (await _odds(session, field)).teams
            }
            return [results for _, results, _ in steps]

        with _trained(session):
            await _tick(session, field)
            for encounter in (first, second, third):
                await field.confirm(encounter, 2, 0)
                await _tick(session, field)
            assert await counted() == [[(first.id, a)], [(second.id, c)], [(third.id, a)]]
            kept = (await _steps(session, field))[0]

            # The winner stays, the score does not: the chances rest on the maps too.
            await reopen(session, second, actor_user_id=None, reason="wrong score")
            await field.confirm(second, 2, 1)
            await _tick(session, field)
            assert await counted() == [[(first.id, a)], [(second.id, c), (third.id, a)]]
            assert (await _steps(session, field))[0] == kept

            # Taken back with nothing after it: the step before holds the chances of now.
            for encounter in (second, third):
                await reopen(session, encounter, actor_user_id=None, reason="not played")
            await _tick(session, field)
            assert await counted() == [[(first.id, a)]]

            await field.confirm(second, 0, 2)
            await _tick(session, field)
            await reopen(session, first, actor_user_id=None, reason="not played")
            await _tick(session, field)
            assert await counted() == [[(second.id, d)]]

            await reopen(session, second, actor_user_id=None, reason="not played")
            await _tick(session, field)
            assert await counted() == []

    run_rolled_back(check)


def test_only_the_run_whose_odds_are_written_keeps_a_step() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        await field.recalculated()
        store, tournament_id = live_odds.live_odds_service.store, field.tournament.id

        def result(encounter_id: int) -> dict[str, Any]:
            return {"encounter_id": encounter_id, "winner": 1, "teams": [1, 2], "scores": [2.0, 0.0]}

        def teams(title: float) -> list[dict[str, Any]]:
            return [{"team_id": 1, "title": title}, {"team_id": 2, "title": 1 - title}]

        await store(session, tournament_id, 5, "ready", teams=teams(0.6), results=[result(1)])
        five = (5, [(1, 1)], {"1": 0.6, "2": 0.4})
        assert await _steps(session, field) == [five]
        # An older run that ends late, one that failed, and one the tournament moved on from.
        await store(session, tournament_id, 4, "ready", teams=teams(0.9), results=[])
        await store(session, tournament_id, 6, "failed")
        outdated = await store(
            session, tournament_id, 7, "ready", teams=teams(0.9), results=[result(1), result(2)], snapshot=99
        )
        assert outdated == "outdated"
        assert await _steps(session, field) == [five]
        await store(session, tournament_id, 7, "ready", teams=teams(0.9), results=[result(1), result(2)])
        assert await _steps(session, field) == [five, (7, [(2, 1)], {"1": 0.9, "2": pytest.approx(0.1)})]

    run_rolled_back(check)


def test_a_crash_waits_for_the_next_result_and_holds_up_nobody() -> None:
    async def check(session) -> None:
        broken, _, _ = await _group_of_four(session)
        healthy, _, _ = await _group_of_four(session)
        await _register_model(session)
        simulate = live_odds.simulate

        def crash(*args, seed: int, **options):
            if seed == broken.tournament.id:
                raise RuntimeError("no such bracket")
            return simulate(*args, seed=seed, **options)

        with _trained(session):
            await _tick(session, broken)
            start = (await _odds(session, broken)).start
            with patch.object(live_odds, "simulate", side_effect=crash) as called:
                await _tick(session, broken, healthy)
                assert called.call_count == 2
                failed = await _odds(session, broken)
                assert (failed.status, failed.generation, failed.teams) == ("failed", 2, [])
                assert failed.start == start
                assert (await _odds(session, healthy)).status == "ready"
                await _tick(session)
                assert called.call_count == 2
            await _tick(session, broken)
            assert (await _odds(session, broken)).status == "ready"

    run_rolled_back(check)


def test_without_a_model_or_an_honest_simulation_there_are_no_numbers() -> None:
    async def check(session) -> None:
        untrained, _, _ = await _group_of_four(session)
        waiting = await Field(session).open()
        await waiting.stage("single_elimination")
        lobbies = await Field(session).open()
        await lobbies.stage("ffa_league")
        points, _, _ = await _group_of_four(session)
        points.rule.preset = "points"
        with _trained(session):
            await _tick(session, untrained, waiting, lobbies, points)
        stored = [await _odds(session, field) for field in (untrained, waiting, lobbies, points)]
        assert [row.status for row in stored] == ["failed", "waiting", "unsupported", "unsupported"]
        assert all(row.teams == [] and row.start is None for row in stored)

    run_rolled_back(check)


def test_a_bracket_that_gives_a_team_two_places_has_no_numbers_until_it_is_put_right(caplog) -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        a, b, c, d = [await field.team(3000 + 100 * i) for i in range(4)]
        stage = await field.stage("single_elimination")
        first, second = await field.series(stage, 1, (a, b)), await field.series(stage, 1, (a, c))
        final = await field.series(stage, 2, (None, None))
        await field.add(
            *(
                models.EncounterLink(
                    tournament_id=field.tournament.id,
                    source_encounter_id=source.id,
                    source_position=1,
                    target_encounter_id=final.id,
                    target_slot=slot,
                )
                for slot, source in enumerate((first, second), 1)
            )
        )
        await _register_model(session)
        with _trained(session):
            await _tick(session, field)
            broken = await _odds(session, field)
            assert (broken.status, broken.teams) == ("failed", [])
            assert f"Tournament {field.tournament.id} has no odds" in caplog.text

            seat = models.EncounterTeam
            await session.execute(
                sa.update(seat).where(seat.encounter_id == second.id, seat.team_id == a).values(team_id=d)
            )
            await _tick(session, field)
            right = await _odds(session, field)
            assert right.status == "ready"
            assert sum(row["title"] for row in right.teams) == pytest.approx(1)

    run_rolled_back(check)


def test_the_plan_follows_the_flow_from_the_formation_to_the_playoff() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        teams = [await field.team(3000 + 100 * i) for i in range(6)]
        group = await field.stage("swiss", order=1, max_rounds=3)
        await field.item(group)
        playoff = await field.stage("double_elimination", order=2)
        kind = enums.FlowNodeKind
        formation, table, top, bracket = [
            models.FlowNode(tournament_id=field.tournament.id, name=str(i), kind=kind_, stage_id=stage, **columns)
            for i, (kind_, stage, columns) in enumerate(
                [
                    (kind.FORMATION, None, {"status": "completed"}),
                    (kind.STAGE, group.id, {"status": "draft"}),
                    (kind.FILTER, None, {"status": "draft", "config": {"mode": "top", "n": 4, "upper": 2}}),
                    (kind.STAGE, playoff.id, {"status": "draft"}),
                ]
            )
        ]
        await field.add(formation, table, top, bracket)
        await field.add(
            *(
                models.FlowEdge(
                    tournament_id=field.tournament.id,
                    source_node_id=source.id,
                    source_port=port,
                    target_node_id=target.id,
                    target_port=into,
                )
                for source, port, target, into in [
                    (formation, "teams", table, "participants"),
                    (table, "ranking", top, "ranking"),
                    (top, "passed", bracket, "participants"),
                ]
            ),
            *(
                models.FlowNodeResult(node_id=formation.id, port="teams", rank=i, team_id=team, state="final")
                for i, team in enumerate(teams, 1)
            ),
        )
        await _register_model(session)
        with _trained(session):
            await _tick(session, field)
            planned = await _odds(session, field)
            assert planned.status == "ready"
            assert {row["team_id"] for row in planned.teams} == set(teams)
            assert sum(row["title"] for row in planned.teams) == pytest.approx(1)

            # The group is played, the bracket is drawn, and one team of the formation never entered.
            a, b, c, d, e, _ = teams
            seats = await field.item(group, a, b, c, d, e, order=1)
            await session.execute(
                sa.delete(models.StageItem).where(
                    models.StageItem.stage_id == group.id, models.StageItem.id != seats.id
                )
            )
            for number, pairs in enumerate([((a, b), (c, d)), ((a, c), (b, e)), ((a, d), (b, c))], 1):
                for pair in pairs:
                    await field.series(group, number, pair, (2, 0), item=seats)
            table.status, top.status, bracket.status = "completed", "completed", "live"
            first = await field.series(playoff, 1, (a, b))
            second = await field.series(playoff, -1, (c, d), (2, 1))
            lower_final = await field.series(playoff, -2, (None, None))
            final = await field.series(playoff, 2, (None, None), best_of=5)
            await field.add(
                *(
                    models.EncounterLink(
                        tournament_id=field.tournament.id,
                        source_encounter_id=source.id,
                        source_position=position,
                        target_encounter_id=target.id,
                        target_slot=slot,
                    )
                    for source, position, target, slot in [
                        (first, 1, final, 1),
                        (first, 2, lower_final, 1),
                        (second, 1, lower_final, 2),
                        (lower_final, 1, final, 2),
                    ]
                )
            )
            await _tick(session, field)
            drawn = await _odds(session, field)
            assert drawn.status == "ready"
            places = {row["team_id"]: row["place"] for row in drawn.teams}
            assert places == {a: None, b: None, c: None, d: 4, e: 5}
            assert drawn.start == planned.start

    run_rolled_back(check)


@contextmanager
def _committed_worker(factory: Any) -> Iterator[None]:
    """The worker on connections of its own, with a trained model nobody has to register."""
    artifact = SimpleNamespace(storage_uri="file:///nowhere", metrics={"trained_through": "2000-01-01"})
    with (
        patch("src.core.db.async_session_maker", factory),
        patch.object(runner.registry_service, "load_active_artifact", AsyncMock(return_value=artifact)),
        patch.object(
            runner, "load_artifact_or_none", return_value=WinModel(rank_weight=0.24, elo_weight=0.7, spread=0.9)
        ),
    ):
        yield


def test_a_result_that_lands_during_a_run_is_in_neither_half_of_it_and_the_run_is_dropped() -> None:
    async def main() -> None:
        async with real_db_sessionmaker() as factory, factory() as session, factory() as captain:
            await runner.registry_service.ensure_algorithm(session, ow_exports.MODELS["standings"].algorithm_name)
            field, (a, *_), drawn = await _group_of_four(session)
            await field.recalculated()
            await session.commit()
            try:
                with _committed_worker(factory):
                    await refresh_live_odds()
                    before = await _odds(session, field)
                    assert (before.status, before.generation) == ("ready", 1)
                    await field.recalculated()  # a round got longer
                    await session.commit()

                    load_plan, play_out = live_odds.LiveOddsService.load_plan, live_odds._play_out
                    runs = []

                    async def then_a_result(*args: Any) -> Any:
                        plan = await load_plan(*args)
                        if not runs:
                            other = Field(captain)
                            other.workspace, other.tournament = field.workspace, field.tournament
                            await other.confirm(await captain.get_one(models.Encounter, drawn[0].id), 2, 0)
                            await other.recalculated()
                            await captain.commit()
                        return plan

                    def spy(plan: Any, series: Any, *args: Any, **options: Any) -> Any:
                        finished = sum(e.completed for stage in plan.stages for e in stage.encounters)
                        runs.append((finished, len(series)))
                        return play_out(plan, series, *args, **options)

                    with (
                        patch.object(live_odds.LiveOddsService, "load_plan", then_a_result),
                        patch.object(live_odds, "_play_out", spy),
                    ):
                        await refresh_live_odds()
                        assert runs == [(0, 0)]
                        assert await _odds(session, field) == before
                        await refresh_live_odds()
                    assert runs == [(0, 0), (1, 1)]
                    after = await _odds(session, field)
                    assert (after.status, after.generation, after.start) == ("ready", 3, before.start)
                    title = {row["team_id"]: row["title"] for row in after.teams}
                    assert title[a] > before.start[str(a)] + 0.1
            finally:
                await field.remove()

    asyncio.run(main())


def test_the_start_is_over_once_a_result_was_confirmed_even_if_it_was_taken_back() -> None:
    async def check(session) -> None:
        field, _, drawn = await _group_of_four(session)
        await _register_model(session)
        with _trained(session):
            await _tick(session, field)
            start = (await _odds(session, field)).start
            await field.confirm(drawn[0], 2, 0)
            await reopen(session, drawn[0], actor_user_id=None, reason="wrong score")
            drawn[1].best_of = 1  # the odds do change
            await _tick(session, field)
            again = await _odds(session, field)
            assert (again.status, again.generation, again.start) == ("ready", 2, start)
            assert {str(row["team_id"]): row["title"] for row in again.teams} != start

    run_rolled_back(check)


def test_a_tournament_that_vanished_costs_the_others_nothing() -> None:
    async def check(session) -> None:
        gone, _, _ = await _group_of_four(session)
        healthy, _, _ = await _group_of_four(session)
        await _register_model(session)
        stale = live_odds.live_odds_service.stale

        async def then_deleted(worker: AsyncSession) -> Any:
            rows = await stale(worker)
            await worker.commit()
            await session.execute(sa.delete(models.Tournament).where(models.Tournament.id == gone.tournament.id))
            await session.commit()
            return rows

        with _trained(session), patch.object(live_odds.live_odds_service, "stale", then_deleted):
            await _tick(session, gone, healthy)
        assert (await _odds(session, healthy)).status == "ready"
        assert await odds_repo.get(session, gone.tournament.id) is None

        # Nor does one whose failure cannot be stored.
        with (
            _trained(session),
            patch.object(live_odds.live_odds_service, "refresh", side_effect=RuntimeError("broken")) as refresh,
            patch.object(live_odds.live_odds_service, "store", side_effect=RuntimeError("the database is away")),
        ):
            other, _, _ = await _group_of_four(session)
            await _tick(session, healthy, other)
            assert refresh.await_count == 2

    run_rolled_back(check)


def test_one_deadline_covers_the_whole_run_of_a_tournament() -> None:
    async def check(session) -> None:
        field, _, _ = await _group_of_four(session)
        await _register_model(session)
        with _trained(session):
            # Loading alone may take it all ...
            async def hangs(*args: Any) -> None:
                await asyncio.sleep(60)

            with patch.object(live_odds, "RUN_SECONDS", 1), patch.object(live_odds, "load_pins", hangs):
                await _tick(session, field)
            assert (await _odds(session, field)).status == "failed"

            # ... and what the forecast took is missing for the simulations.
            forecast = live_odds.run_standings_for_tournament

            async def slow(*args: Any, **options: Any) -> int:
                written = await forecast(*args, **options)
                clock.monotonic.return_value += live_odds.RUN_SECONDS + 1
                return written

            clock = Mock(monotonic=Mock(return_value=1000.0))
            with (
                patch.object(live_odds, "time", clock),
                patch.object(odds, "time", clock),
                patch.object(live_odds, "run_standings_for_tournament", slow),
            ):
                await _tick(session, field)
            assert (await _odds(session, field)).status == "failed"
            await _tick(session, field)
            assert (await _odds(session, field)).status == "ready"

    run_rolled_back(check)


def test_a_draft_stage_is_seated_from_its_formation_again_unless_an_import_named_its_seats() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        a, b, c = [await field.team(3000) for _ in range(3)]
        stage = await field.stage("single_elimination")
        await field.item(stage, a, b, kind="single_bracket")
        match = await field.series(stage, 1, (a, b))
        kind = enums.FlowNodeKind
        formation, node = [
            models.FlowNode(tournament_id=field.tournament.id, name=kind_, kind=kind_, stage_id=stage_id, status=status)
            for kind_, stage_id, status in ((kind.FORMATION, None, "completed"), (kind.STAGE, stage.id, "draft"))
        ]
        await field.add(formation, node)
        await field.add(
            models.FlowEdge(
                tournament_id=field.tournament.id,
                source_node_id=formation.id,
                source_port="teams",
                target_node_id=node.id,
                target_port="participants",
            ),
            # The formation was opened again: c took the place of b.
            *(
                models.FlowNodeResult(node_id=formation.id, port="teams", rank=i, team_id=team, state="final")
                for i, team in enumerate((a, c), 1)
            ),
        )
        await _register_model(session)

        async def contenders() -> set[int]:
            with _trained(session):
                await _tick(session, field)
            row = await _odds(session, field)
            assert row.status == "ready"
            return {team["team_id"] for team in row.teams if team["title"] > 0}

        assert await contenders() == {a, c}
        source = models.ChallongeSource(tournament_id=field.tournament.id, stage_id=stage.id, challonge_tournament_id=1)
        await field.add(source)
        await field.add(models.ChallongeMatchMapping(source_id=source.id, challonge_match_id=1, encounter_id=match.id))
        assert await contenders() == {a, b}

    run_rolled_back(check)
