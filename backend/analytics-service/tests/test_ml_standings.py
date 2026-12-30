"""Tests for the Monte Carlo standings tie-break (Phase 3.1) and what Match Quality takes from the win model.

The round-robin ranker used to break win-count ties with a pure random shuffle.
It now breaks them by a sampled **map differential** (a 2-map sweep is more
likely the more lopsided the matchup), so an equal-win team that wins more
dominantly ranks ahead — only exact ``(wins, map_diff)`` ties stay random.
"""

from __future__ import annotations

import importlib
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, patch

import numpy as np
import pandas as pd

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "analytics-service"))


from tests.ow_analytics import exports as ow_exports  # noqa: E402
from tests.ow_analytics import module as ow_module  # noqa: E402

standings_forecast = ow_module("models.standings_forecast")
runner = importlib.import_module("src.services.ml.inference.runner")
match_quality_runner = importlib.import_module("src.services.ml.inference.match_quality_runner")


class BuildMatchupsTests(TestCase):
    """``_build_matchups`` must survive bracket placeholder encounters.

    Semis/finals/byes are stored as ``Encounter`` rows with NULL team ids long
    before the feeding matches finish. pandas reads those NULLs as NaN in a
    float64 column; the old ``.astype(int)`` blew up with
    ``IntCastingNaNError``. Such rows can't form a matchup and must be dropped.
    """

    def test_drops_encounters_with_unassigned_teams(self) -> None:
        feature_frame = pd.DataFrame(
            {
                "home_team_id": [2080.0, float("nan"), 2099.0],
                "away_team_id": [2074.0, 2078.0, float("nan")],
            }
        )
        p_home = np.array([0.6, 0.5, 0.7])

        matchups = runner._build_matchups(feature_frame, p_home)

        self.assertEqual(1, len(matchups))
        self.assertEqual([2080], matchups["home_team_id"].tolist())
        self.assertEqual([2074], matchups["away_team_id"].tolist())
        # p_home stayed aligned to the surviving row (not the dropped ones).
        self.assertAlmostEqual(0.6, float(matchups["p_home_wins"].iloc[0]))
        self.assertTrue(str(matchups["home_team_id"].dtype).startswith("int"))

    def test_all_teams_known_keeps_every_row_in_order(self) -> None:
        feature_frame = pd.DataFrame({"home_team_id": [1.0, 2.0], "away_team_id": [3.0, 4.0]})

        matchups = runner._build_matchups(feature_frame, np.array([0.4, 0.8]))

        self.assertEqual(2, len(matchups))
        self.assertEqual([0.4, 0.8], matchups["p_home_wins"].tolist())

    def test_empty_frame_yields_empty_matchups(self) -> None:
        empty = pd.DataFrame({"home_team_id": [], "away_team_id": []})

        matchups = runner._build_matchups(empty, np.zeros(0, dtype=float))

        self.assertTrue(matchups.empty)


class RoundRobinTieBreakTests(TestCase):
    """A certain win (p = 1) is always a sweep of two maps, a coin toss (p = 0.5) always one map."""

    def _simulate(self, *matches: tuple[int, int, float]) -> pd.DataFrame:
        matchups = pd.DataFrame(matches, columns=["home_team_id", "away_team_id", "p_home_wins"])
        teams = sorted({*matchups["home_team_id"], *matchups["away_team_id"]})
        rows = standings_forecast.simulate_standings(matchups, teams, n_iter=2000, rng=np.random.default_rng(0))
        return rows.set_index("team_id")

    def test_map_diff_breaks_equal_win_ties(self) -> None:
        rows = self._simulate((1, 2, 1.0), (3, 4, 0.5))

        self.assertEqual(1.0, rows["mean_position"][1])  # 1 win, +2
        self.assertEqual({"2", "3"}, set(rows["position_histogram"][3]))  # the win by one map, or the loss by one
        self.assertEqual(4.0, rows["mean_position"][2])  # 0 wins, -2

    def test_upset_win_is_narrow_so_expected_winner_outranks_it(self) -> None:
        rows = self._simulate((1, 2, 0.7), (3, 4, 1.0))

        self.assertEqual(0.0, rows["prob_top1"][2])
        self.assertAlmostEqual(0.3, rows["position_histogram"][2]["2"] / 2000, delta=0.05)

    def test_win_count_dominates_map_diff(self) -> None:
        # Team 1 wins twice and is swept three times (-2 maps); teams 4 to 7 win once and never lose (+2).
        rows = self._simulate((1, 2, 1.0), (1, 3, 1.0), (4, 1, 1.0), (5, 1, 1.0), (6, 1, 1.0), (7, 8, 1.0))

        self.assertEqual(1.0, rows["mean_position"][1])
        self.assertAlmostEqual(3.5, rows["mean_position"][4], delta=0.15)

    def test_every_run_places_every_team_once_whatever_the_batch(self) -> None:
        with patch.object(standings_forecast, "_BATCH", 7):  # one or two runs at a time
            rows = self._simulate((1, 2, 0.7), (2, 3, 0.4), (1, 3, 0.55), (3, 4, 0.6), (1, 4, 0.8))

        places = pd.DataFrame(rows["position_histogram"].tolist()).sum()
        self.assertEqual({"1": 2000, "2": 2000, "3": 2000, "4": 2000}, places.to_dict())


class MatchQualityExpectationTests(IsolatedAsyncioTestCase):
    """``predictability`` and ``skill_balance`` need the win model: neutral only without a usable artifact."""

    ENCOUNTERS = pd.DataFrame({"encounter_id": [1, 2], "home_team_id": [10, 20], "away_team_id": [20, None]})

    async def _expected(self, *, algorithm_id: int | None = 18, artifact=None, model=None) -> pd.DataFrame:
        teams = pd.DataFrame({"team_id": [10, 20], "rank": [3500.0, 2500.0], "elo": [0.0, 0.0]})
        with (
            patch.object(
                match_quality_runner.registry_service, "load_active_artifact", AsyncMock(return_value=artifact)
            ),
            patch.object(match_quality_runner, "load_artifact_or_none", return_value=model),
            patch.object(match_quality_runner, "build_team_priors", AsyncMock(return_value=teams)),
        ):
            return await match_quality_runner._with_expectations(
                SimpleNamespace(scalar=AsyncMock(return_value=algorithm_id)),
                self.ENCOUNTERS,
                7,
                discipline="overwatch",
                workspace_id=3,
                exports=ow_exports,
            )

    async def test_no_usable_model_stays_neutral(self) -> None:
        artifact = SimpleNamespace(storage_uri="s3://gone")
        for case in ({"algorithm_id": None}, {}, {"artifact": artifact}):
            self.assertNotIn("p_home_wins", (await self._expected(**case)).columns, case)

    async def test_the_model_gives_chances_and_strengths_per_encounter(self) -> None:
        model = ow_exports.WinModel(rank_weight=0.2, elo_weight=0.7, spread=1.0)
        expected = await self._expected(artifact=SimpleNamespace(storage_uri="s3://x"), model=model)
        self.assertGreater(expected["p_home_wins"][0], 0.7)
        self.assertEqual([1.0, -1.0], expected["home_strength"].round(9).tolist())
        self.assertEqual(-1.0, round(expected["away_strength"][0], 9))
        self.assertTrue(np.isnan(expected["away_strength"][1]))
