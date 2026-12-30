"""Title odds on real rows: what they are computed from, when, and who replaces whom.

Real Postgres. Everything a test writes stays in one transaction that is rolled back.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shared import models
from shared.core import enums
from shared.disciplines.overwatch.analytics.features.team_elo import load_rosters, load_series
from shared.disciplines.overwatch.analytics.models.win_model import WinModel
from shared.repository import AnalyticsTournamentOddsRepository
from src.services import live_odds
from src.services.ml.inference import runner
from src.worker.live_odds import refresh_live_odds
from tests.field import Field, run_rolled_back
from tests.ow_analytics import exports as ow_exports

odds_repo = AnalyticsTournamentOddsRepository()


@contextmanager
def _trained(session: AsyncSession, model: WinModel | None = None) -> Iterator[None]:
    """The worker on the test's connection, with this win model."""
    sessions = async_sessionmaker(session.bind, expire_on_commit=False, join_transaction_mode="create_savepoint")
    model = model or WinModel(rank_weight=0.24, elo_weight=0.7, spread=0.9)
    with (
        patch("src.core.db.async_session_maker", sessions),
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
        assert await odds_repo.upsert(session, {**row, "generation": 5, "status": "failed"})
        assert (await odds_repo.get(session, tournament.id)).status == "failed"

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

            await _tick(session)  # nothing moved: nothing runs
            assert (await _odds(session, field)).computed_at == computed_at

            await field.finish(drawn[0], 2, 0)
            await _tick(session, field)
            won = await title(a)
            assert won > start[str(a)] + 0.1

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
