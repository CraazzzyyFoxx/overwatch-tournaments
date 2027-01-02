from __future__ import annotations

import sys
from pathlib import Path
from unittest import TestCase

import pandas as pd

backend_root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(backend_root))
sys.path.insert(0, str(backend_root / "analytics-service"))


from tests.ow_analytics import module as ow_module  # noqa: E402

local_performance = ow_module("features.local_performance")
extractors = ow_module("features.extractors")
anomalies = ow_module("models.anomalies")


class LocalPerformanceTests(TestCase):
    def test_attaches_nearby_division_baseline(self) -> None:
        frame = pd.DataFrame(
            {
                "tournament_id": [7] * 6,
                "player_id": [1, 2, 3, 4, 5, 6],
                "role": ["Damage"] * 6,
                "division": [3, 3, 4, 4, 5, 5],
                "raw_value": [-0.2, -0.1, 0.0, 0.1, 0.2, 0.9],
            }
        )

        result = local_performance.attach_local_performance(
            frame,
            initial_radius=1,
            max_radius=2,
            min_reference_n=2,
            prior_strength=0.0,
        )

        standout = result[result["player_id"] == 6].iloc[0]
        self.assertGreater(standout["local_residual"], 0)
        self.assertGreater(standout["local_zscore"], 0)
        self.assertEqual(3, standout["local_reference_n"])
        self.assertGreaterEqual(standout["local_percentile"], 80.0)


class PlayerAnomalyTests(TestCase):
    def test_troll_prefers_local_history(self) -> None:
        frame = pd.DataFrame(
            {
                "player_id": [1, 2],
                "local_zscore_history": [[-1.6, -1.8, -2.0], [0.1, -0.2, 0.0]],
            }
        )

        flags = anomalies.detect_trolls(frame)

        self.assertEqual(["troll"], [flag["kind"] for flag in flags])
        self.assertEqual(1, flags[0]["player_id"])
        self.assertIn("recent_local_zscores", flags[0]["evidence"])

    def test_troll_adds_low_confidence_single_tournament_review_signal(self) -> None:
        frame = pd.DataFrame(
            {
                "player_id": [1, 2],
                "impact_score": [12.0, 40.0],
                "local_zscore": [-2.0, -1.9],
                "local_zscore_history": [[-2.0], [-1.9]],
            }
        )

        flags = anomalies.detect_trolls(frame)

        self.assertEqual([1], [flag["player_id"] for flag in flags])
        self.assertLessEqual(flags[0]["confidence"], 0.55)

    def test_troll_ignores_borderline_single_tournament_review_signal(self) -> None:
        frame = pd.DataFrame(
            {
                "player_id": [1],
                "impact_score": [19.0],
                "local_zscore": [-1.8],
                "local_zscore_history": [[-1.8]],
            }
        )

        flags = anomalies.detect_trolls(frame)

        self.assertEqual([], flags)

    def test_sandbag_detects_sharp_current_tournament_drop(self) -> None:
        frame = pd.DataFrame(
            {
                "player_id": [1, 2],
                "confidence": [0.9, 0.9],
                "local_zscore_history": [[0.6, -1.7], [0.1, -0.3]],
            }
        )

        flags = anomalies.detect_sandbags(frame)

        self.assertEqual(["sandbag"], [flag["kind"] for flag in flags])
        self.assertEqual(1, flags[0]["player_id"])
        self.assertGreater(flags[0]["score"], 1.5)

    def test_sandbag_ignores_borderline_current_tournament_drop(self) -> None:
        frame = pd.DataFrame(
            {
                "player_id": [1],
                "confidence": [0.9],
                "local_zscore_history": [[0.1, -1.2]],
            }
        )

        flags = anomalies.detect_sandbags(frame)

        self.assertEqual([], flags)

    def test_throw_ignores_team_wide_late_drop(self) -> None:
        rows = []
        for player_id in range(1, 6):
            for source_round, value in enumerate([10.0, 10.0, 1.0, 1.0], start=1):
                rows.append(
                    {
                        "encounter_id": 100,
                        "match_id": 10,
                        "source_round": source_round,
                        "player_id": player_id,
                        "team_id": 20,
                        "impact_points": value,
                    }
                )

        residuals = extractors._normalise_round_residuals(pd.DataFrame(rows))
        flags = anomalies.detect_throws(residuals)

        self.assertEqual([], flags)

    def test_throw_detects_individual_late_drop_against_team_peers(self) -> None:
        rows = []
        for player_id in range(1, 6):
            values = [10.0, 10.0, 1.0, 1.0] if player_id == 1 else [5.0, 5.0, 5.0, 5.0]
            for source_round, value in enumerate(values, start=1):
                rows.append(
                    {
                        "encounter_id": 100,
                        "match_id": 10,
                        "source_round": source_round,
                        "player_id": player_id,
                        "team_id": 20,
                        "impact_points": value,
                    }
                )

        residuals = extractors._normalise_round_residuals(pd.DataFrame(rows))
        flags = anomalies.detect_throws(residuals)

        self.assertEqual(["throw"], [flag["kind"] for flag in flags])
        self.assertEqual(1, flags[0]["player_id"])
        self.assertGreaterEqual(flags[0]["evidence"]["post_negative_fraction"], 0.6)
