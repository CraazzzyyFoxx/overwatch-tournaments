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


class _ScriptedRng:
    """Deterministic stand-in: ``random()`` yields scripted values in order."""

    def __init__(self, values: list[float]) -> None:
        self._values = values
        self._i = 0

    def random(self) -> float:
        value = self._values[self._i]
        self._i += 1
        return value

    def shuffle(self, seq) -> None:  # identity — keep insertion order
        return None


class RoundRobinTieBreakTests(TestCase):
    def test_map_diff_breaks_equal_win_ties(self) -> None:
        # Two winners with one win each; team 1 wins by 2 maps, team 3 by 1.
        # Per match the ranker draws the winner first, then the margin (scaled
        # by the winner's win probability: 2*0.9-1 = 0.8).
        matches = [(1, 2, 0.9), (3, 4, 0.9)]
        # match1: win 0.0(<0.9 ⇒ home 1), margin 0.0(<0.8 ⇒ 2)
        # match2: win 0.0(<0.9 ⇒ home 3), margin 0.99(≥0.8 ⇒ 1)
        rng = _ScriptedRng([0.0, 0.0, 0.0, 0.99])

        standing = standings_forecast._round_robin_standings([1, 2, 3, 4], matches, rng)

        self.assertEqual(1, standing[1])  # 1 win, +2 map diff
        self.assertEqual(2, standing[3])  # 1 win, +1 map diff
        self.assertEqual(3, standing[4])  # 0 wins, -1 map diff
        self.assertEqual(4, standing[2])  # 0 wins, -2 map diff

    def test_upset_win_is_narrow_so_expected_winner_outranks_it(self) -> None:
        # Both team 2 and team 3 finish with one win:
        #   - team 2 wins an UPSET (was a 0.1 underdog) ⇒ narrow 1-map margin
        #   - team 3 wins as EXPECTED (0.9 favourite)    ⇒ 2-map margin
        # The convincing winner must edge ahead on map differential.
        matches = [(1, 2, 0.9), (3, 4, 0.9)]
        # match1: win 0.95(≥0.9 ⇒ away 2 upsets), margin draw 0.0 (2*0.1-1<0 ⇒ 1)
        # match2: win 0.0(<0.9 ⇒ home 3 expected), margin 0.0(<0.8 ⇒ 2)
        rng = _ScriptedRng([0.95, 0.0, 0.0, 0.0])

        standing = standings_forecast._round_robin_standings([1, 2, 3, 4], matches, rng)

        self.assertEqual(1, standing[3])  # expected winner, +2 map diff
        self.assertEqual(2, standing[2])  # upset winner, +1 map diff

    def test_win_count_dominates_map_diff(self) -> None:
        # Team 1 wins twice, team 2 once: more wins must outrank any map diff.
        matches = [(1, 2, 0.9), (1, 3, 0.9), (2, 3, 0.9)]
        rng = _ScriptedRng([0.0, 0.0] * 3)  # every margin 2, every home wins

        standing = standings_forecast._round_robin_standings([1, 2, 3], matches, rng)

        self.assertEqual(1, standing[1])
        self.assertEqual(2, standing[2])
        self.assertEqual(3, standing[3])

    def test_produces_valid_permutation_with_real_rng(self) -> None:
        rng = np.random.default_rng(0)
        matches = [(1, 2, 0.7), (2, 3, 0.4), (1, 3, 0.55), (3, 4, 0.6), (1, 4, 0.8)]

        standing = standings_forecast._round_robin_standings([1, 2, 3, 4], matches, rng)

        self.assertEqual({1, 2, 3, 4}, set(standing.keys()))
        self.assertEqual([1, 2, 3, 4], sorted(standing.values()))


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
