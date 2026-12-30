"""Stage B must forecast the field, not restate the bracket.

Two defects, one fix. ``run_standings_for_tournament`` used to simulate the
tournament's own encounters, so (a) an unplayed bracket produced no matchups,
no ``analytics.standings_distribution`` rows and therefore no predicted places
at all, and (b) a played bracket leaked its result into the forecast: pairings
in an elimination round are decided by who won the previous one, and ranking by
win count over that schedule rewards teams simply for having advanced. Stage B
now always simulates a virtual double round robin over the registered teams.
"""

from __future__ import annotations

import asyncio
import importlib
import sys
from datetime import UTC, datetime
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

import numpy as np
import pandas as pd
import sqlalchemy as sa

from shared import models
from shared.core import enums
from shared.services.encounter.result import reopen

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "analytics-service"))


standings_features = importlib.import_module("src.services.ml.features.standings_features")
from tests.field import Field, run_rolled_back  # noqa: E402
from tests.ow_analytics import exports as ow_exports  # noqa: E402
from tests.ow_analytics import module as ow_module  # noqa: E402

standings_forecast = ow_module("models.standings_forecast")
runner = importlib.import_module("src.services.ml.inference.runner")
orchestrator = importlib.import_module("src.services.ml.training.orchestrator")
splits = importlib.import_module("src.services.ml.training.splits")


class ScheduleLeakageTests(TestCase):
    """The reason Stage B may not simulate the realised bracket.

    Eight teams of *identical* strength — every win-probability is exactly 0.5,
    so a sound simulator must rank them all alike. Fed the played
    single-elimination bracket it does not: the finalists appear in three
    encounters and can bank three wins while a round-one loser appears once, so
    the ranking reproduces how far each team actually got.
    """

    QUARTER_FINAL_LOSERS = (2, 4, 6, 8)

    def _simulate(self, matchups: pd.DataFrame, teams: list[int]) -> dict[int, float]:
        distribution = standings_forecast.simulate_standings(
            matchups,
            teams,
            n_iter=40_000,
            rng=np.random.default_rng(0),
        )
        return {int(r.team_id): float(r.prob_top1) for r in distribution.itertuples(index=False)}

    def test_realised_bracket_ranks_equal_teams_by_how_far_they_advanced(self) -> None:
        teams = [1, 2, 3, 4, 5, 6, 7, 8]
        realised = pd.DataFrame(
            {
                # QF winners 1,3,5,7 → SF winners 1,5 → final won by 1.
                "home_team_id": [1, 3, 5, 7, 1, 5, 1],
                "away_team_id": [2, 4, 6, 8, 3, 7, 5],
                "p_home_wins": [0.5] * 7,
            }
        )

        top1 = self._simulate(realised, teams)
        finalists = min(top1[1], top1[5])
        eliminated = max(top1[team] for team in self.QUARTER_FINAL_LOSERS)

        # Same strength, wildly different forecast — purely from the schedule.
        self.assertGreater(finalists, eliminated * 5)

    def test_double_round_robin_ranks_equal_teams_alike(self) -> None:
        teams = [1, 2, 3, 4, 5, 6, 7, 8]
        pairs = [(home, away) for home in teams for away in teams if home != away]
        round_robin = pd.DataFrame(
            {
                "home_team_id": [home for home, _ in pairs],
                "away_team_id": [away for _, away in pairs],
                "p_home_wins": [0.5] * len(pairs),
            }
        )

        top1 = self._simulate(round_robin, teams)

        # Every team within a point of the uniform 1/8, no structural winners.
        for team, probability in top1.items():
            self.assertAlmostEqual(0.125, probability, delta=0.01, msg=f"team {team}")


MODEL = ow_exports.WinModel(rank_weight=0.24, elo_weight=0.72, spread=1.0)
STANDINGS = ow_exports.MODELS["standings"]


class ForecastFrameTests(TestCase):
    def _build(self, *teams: tuple[int, float | None, float]) -> pd.DataFrame:
        frame = pd.DataFrame(teams, columns=["team_id", "rank", "elo"])
        return standings_features.build_forecast_frame(frame, discipline="overwatch")

    def test_every_ordered_pair_is_emitted_once_with_both_sides_features(self) -> None:
        frame = self._build((10, 3000.0, 0.1), (20, 2500.0, 0.0), (30, None, -0.1))
        pairs = list(zip(frame["home_team_id"], frame["away_team_id"], strict=True))
        self.assertEqual([(10, 20), (10, 30), (20, 10), (20, 30), (30, 10), (30, 20)], pairs)
        self.assertEqual({2.5, -2.5, 0.0}, set(frame["home_rank"]))
        self.assertTrue(frame[list(MODEL.feature_order)].notna().all(axis=None))

    def test_a_single_team_yields_nothing_to_simulate(self) -> None:
        self.assertTrue(self._build((10, 3000.0, 0.0)).empty)


async def _artifact(session, version: str, *, trained_through: str = "2000-01-01") -> models.MLModelArtifact:
    algorithm = await runner.registry_service.ensure_algorithm(session, STANDINGS.algorithm_name)
    return await runner.registry_service.register_artifact(
        session,
        discipline="overwatch",
        algorithm_id=algorithm.id,
        model_kind=STANDINGS.model_kind,
        role_id=None,
        version=version,
        storage_uri=f"file:///nowhere/{version}",
        feature_version="test",
        training_cutoff_tournament_id=None,
        metrics={"trained_through": trained_through},
        feature_importance=None,
    )


async def _stored(session, tournament_id: int) -> dict[int, tuple[float, float, float]]:
    row = models.AnalyticsStandingsDistribution
    rows = await session.execute(
        sa.select(row.team_id, row.strength, row.strength_sd, row.mean_position).where(
            row.tournament_id == tournament_id
        )
    )
    return {team: (strength, sd, place) for team, strength, sd, place in rows}


def test_the_forecast_is_frozen_once_a_series_is_finished() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        strong, weak = await field.team(3500, 3500), await field.team(2500, 2500)
        group = await field.stage("round_robin")
        series = await field.series(group, 1, (strong, weak))
        await _artifact(session, STANDINGS.model_version)

        async def run(**options) -> int:
            with patch.object(runner, "load_artifact_or_none", return_value=model):
                return await runner.run_standings_for_tournament(session, field.tournament.id, n_iter=20, **options)

        model = MODEL
        assert await run() == 2
        before = await _stored(session, field.tournament.id)
        assert {team: row[:2] for team, row in before.items()} == {strong: (1.2, 1.0), weak: (-1.2, 1.0)}
        model = ow_exports.WinModel(rank_weight=0.1, elo_weight=0.72, spread=0.5)
        assert await run() == 2  # nothing is finished: the field may still change
        before = await _stored(session, field.tournament.id)
        assert before[strong][:2] == (0.5, 0.5)

        await field.finish(series, 0, 2)
        model = MODEL
        assert await run() == 0
        assert await _stored(session, field.tournament.id) == before
        assert await run(refreeze=True) == 2
        assert (await _stored(session, field.tournament.id))[strong][:2] == (1.2, 1.0)

    run_rolled_back(check)


def test_a_result_that_was_taken_back_or_lands_during_the_run_freezes_the_forecast() -> None:
    async def check(session) -> None:
        field = await Field(session).open()
        teams = await field.team(3500), await field.team(2500)
        series = await field.series(await field.stage("round_robin"), 1, teams)
        never, late = await Field(session).open(), None
        pair = await never.team(3500), await never.team(2500)
        late = await never.series(await never.stage("round_robin"), 1, pair)
        await _artifact(session, STANDINGS.model_version)

        async def run(tournament: Field, **options) -> int:
            with patch.object(runner, "load_artifact_or_none", return_value=MODEL):
                return await runner.run_standings_for_tournament(
                    session, tournament.tournament.id, n_iter=20, **options
                )

        assert await run(field) == 2
        before = await _stored(session, field.tournament.id)
        await field.confirm(series, 2, 0)
        await reopen(session, series, actor_user_id=None, reason="wrong score")
        await session.execute(sa.update(models.Player).where(models.Player.team_id == teams[1]).values(rank=5000))
        assert await run(field) == 0
        assert await _stored(session, field.tournament.id) == before

        # The first result lands while the forecast is simulated: only an operator writes one after it.
        simulate = ow_exports.simulate_standings

        def then_a_result(*args, **options):
            distribution = simulate(*args, **options)
            asyncio.run_coroutine_threadsafe(never.confirm(late, 2, 0), loop).result()
            return distribution

        loop = asyncio.get_running_loop()
        with patch.object(ow_exports, "simulate_standings", then_a_result):
            assert await run(never) == 0
        assert await _stored(session, never.tournament.id) == {}
        assert await run(never) == 0
        assert await run(never, refreeze=True) == 2

    run_rolled_back(check)


def test_an_older_run_never_replaces_the_strengths_of_a_newer_state() -> None:
    """Run A is simulating when a rank is edited and run B stores the forecast of the new state."""

    async def check(session) -> None:
        field = await Field(session).open()
        strong, weak = await field.team(3500, 3500), await field.team(2500, 2500)
        await field.series(await field.stage("round_robin"), 1, (strong, weak))
        await field.recalculated()
        await _artifact(session, STANDINGS.model_version)

        async def run() -> int:
            with patch.object(runner, "load_artifact_or_none", return_value=MODEL):
                return await runner.run_standings_for_tournament(session, field.tournament.id, n_iter=20)

        simulate, loop = ow_exports.simulate_standings, asyncio.get_running_loop()
        newer: list[dict] = []

        async def edit_and_run() -> None:
            await session.execute(sa.update(models.Player).where(models.Player.team_id == weak).values(rank=3500))
            await field.recalculated()
            assert await run() == 2
            newer.append(await _stored(session, field.tournament.id))

        def then_an_edit(*args, **options):
            distribution = simulate(*args, **options)
            if not newer:
                newer.append({})
                asyncio.run_coroutine_threadsafe(edit_and_run(), loop).result()
            return distribution

        with patch.object(ow_exports, "simulate_standings", then_an_edit):
            assert await run() == 0
        assert await _stored(session, field.tournament.id) == newer[-1]
        assert {row[0] for row in newer[-1].values()} == {0.0}

    run_rolled_back(check)


def test_an_artifact_of_another_version_or_one_that_saw_the_tournament_is_never_opened() -> None:
    async def check(session) -> None:
        field = await Field(session).open(start_date=datetime(2034, 1, 5, tzinfo=UTC))
        await field.team(3500), await field.team(2500)
        for version, trained_through, rows in (
            ("2.2.0", "2034-01-01", 0),
            (STANDINGS.model_version, "2034-01-05", 0),
            (STANDINGS.model_version, "2034-01-04", 2),
        ):
            await _artifact(session, version, trained_through=trained_through)
            with patch.object(runner, "load_artifact_or_none", return_value=MODEL) as opened:
                # Not even by an operator: the coefficients would know the results they forecast.
                for refreeze in (False, True):
                    written = await runner.run_standings_for_tournament(
                        session, field.tournament.id, n_iter=20, refreeze=refreeze
                    )
                    assert written == rows, (version, trained_through)
            assert opened.called is bool(rows)

    run_rolled_back(check)


def _day(first: int, last: int | None = None) -> dict[str, datetime]:
    return {
        "start_date": datetime(2034, 1, first, 12, tzinfo=UTC),
        "end_date": datetime(2034, 1, last or first, tzinfo=UTC),
    }


def test_a_tournament_that_overlaps_is_no_history_even_after_it_ended() -> None:
    async def check(session) -> None:
        people = [models.User(name="overlap-red"), models.User(name="overlap-blue")]
        session.add_all(people)
        await session.flush()

        async def played(*score: int, **columns) -> Field:
            field = await Field(session).open(**{"is_finished": True} | columns)
            teams = [await field.team(3000, people=[person]) for person in people]
            await field.series(await field.stage("round_robin"), 1, tuple(teams), score)
            return field

        async def elo() -> list[list[float]]:
            target = later.tournament.id
            priors = await standings_features.build_team_priors(session, target, discipline="overwatch")
            frame = await standings_features.build_series_frame(session, [target], discipline="overwatch")
            assert frame[["home_elo", "away_elo"]].to_numpy().tolist() == [priors["elo"].tolist()]
            return priors["elo"].tolist()

        await played(2, 0, **_day(1, 10))
        later = await played(0, 2, **_day(5, 6))
        assert await elo() == [0.0, 0.0]
        await played(2, 0, **_day(1, 5))  # its last day is the later one's first
        await played(2, 0, **_day(1, 2), is_finished=False)  # over by its dates, still open
        assert await elo() == [0.0, 0.0]
        await played(2, 0, **_day(3, 4))
        assert await elo() == [0.125, -0.125]

    run_rolled_back(check)


def test_a_tournament_without_an_end_date_ends_with_its_last_result_or_is_left_out() -> None:
    async def check(session) -> None:
        people = [models.User(name="endless-red"), models.User(name="endless-blue")]
        session.add_all(people)
        await session.flush()

        async def played(first: int, *results: int | None, last: int | None = None) -> Field:
            """Starts on the ``first``; its series were confirmed on these days, ``None``: nobody knows when."""
            start = datetime(2034, 1, first, tzinfo=UTC)
            end = None if last is None else datetime(2034, 1, last, tzinfo=UTC)
            field = await Field(session).open(is_finished=True, start_date=start, end_date=end)
            teams = [await field.team(3000, people=[person]) for person in people]
            stage = await field.stage("round_robin")
            for number, day in enumerate(results, 1):
                series = await field.series(stage, number, tuple(teams), (2, 0))
                series.confirmed_at = None if day is None else datetime(2034, 1, day, 20, tzinfo=UTC)
            await session.flush()
            return field

        target = (await played(5, 5, last=5)).tournament.id

        async def known() -> int:
            """How many series the target's field had behind it."""
            history = await standings_features._history(session, [target], discipline="overwatch")
            history.pop(target)
            rows = await splits.tournaments_up_to(session, target, discipline="overwatch")
            days = await splits.tournament_days(session, [row.id for row in rows])
            ended = {tournament for tournament, (_, last) in days.items() if last and last.day < 5}
            assert ended == set(history)
            return len(history)

        await played(1, 2, 6)  # still playing on the 6th
        await played(1, 2, None)
        await played(1)  # nothing was played
        assert await known() == 0
        await played(1, 2, 4)
        assert await known() == 1
        await played(1, 6, last=2)  # an end date is the organizer's word: a result confirmed late does not move it
        assert await known() == 2

    run_rolled_back(check)


def test_the_model_is_trained_on_tournaments_over_before_the_cutoff_began() -> None:
    """The runbook's cutoff is the latest tournament: a running one would be in the middle of the training."""

    async def check(session) -> None:
        async def played(**columns) -> int:
            field = await Field(session).open(**columns)
            teams = await field.team(3000), await field.team(2500)
            await field.series(await field.stage("round_robin"), 1, teams, (2, 0))
            return field.tournament.id

        over = {"is_finished": True, "status": enums.TournamentStatus.COMPLETED}
        first, second = await played(**_day(1), **over), await played(**_day(2), **over)
        running = await played(**_day(5, 9))
        overlapping = await played(**_day(4, 7), **over)
        validation = await played(**_day(10), **over)
        await played(**_day(20))
        announced = await played(**_day(21))
        seen: dict[int, tuple[set[int], str]] = {}

        for cutoff in (announced, running):
            with (
                patch.object(orchestrator, "save_artifact", return_value="file:///nowhere"),
                patch.object(orchestrator, "WIN_MODEL_TOURNAMENTS", 10),
                patch.object(orchestrator, "build_series_frame", wraps=orchestrator.build_series_frame) as frames,
            ):
                outcome = await orchestrator.train_standings_v2_for_cutoff(session, cutoff)
            assert outcome is not None
            seen[cutoff] = (
                set(frames.call_args.args[1]) & {first, second, running, overlapping, validation},
                (outcome.metrics["trained_through"]),
            )
        assert seen == {
            announced: ({first, second, overlapping, validation}, "2034-01-07"),
            running: ({first, second}, "2034-01-01"),  # the second one is its validation
        }

    run_rolled_back(check)


def test_priors_know_the_people_from_every_open_community_and_nothing_of_the_tournament_itself() -> None:
    async def check(session) -> None:
        def day(n: int) -> dict[str, datetime]:
            return {"start_date": datetime(2034, 1, n, tzinfo=UTC), "end_date": datetime(2034, 1, n, tzinfo=UTC)}

        async def played(*score: int, **columns) -> Field:
            field = await Field(session).open(is_finished=True, **columns)
            teams = [await field.team(3000, people=[person]) for person in people]
            await field.series(await field.stage("round_robin"), 1, tuple(teams), score)
            return field

        people = [models.User(name="live-odds-red"), models.User(name="live-odds-blue")]
        session.add_all(people)
        await session.flush()
        await played(2, 0, **day(2))
        await played(0, 2, **day(3), is_hidden=True)
        await played(0, 2, **day(3), hidden_workspace=True)
        await played(0, 2, **day(3), discipline="lol")
        target = await played(0, 2, **day(4))
        await played(0, 2, **day(5))

        priors = await standings_features.build_team_priors(session, target.tournament.id, discipline="overwatch")
        assert priors["elo"].tolist() == [0.125, -0.125]
        frame = await standings_features.build_series_frame(session, [target.tournament.id], discipline="overwatch")
        assert frame[["home_maps", "away_maps", "home_elo", "away_elo"]].to_numpy().tolist() == [[0, 2, 0.125, -0.125]]
        assert frame["started_at"].tolist() == [pd.Timestamp("2034-01-04", tz="UTC")]

    run_rolled_back(check)


def test_encounter_frame_is_out_of_reach_of_stage_b() -> None:
    """The leak guard: the inference runner must not even hold a reference to the frame of played series, so no edit can
    quietly route the realised bracket back into the simulation."""
    assert not hasattr(runner, "build_series_frame")
