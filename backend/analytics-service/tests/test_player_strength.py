"""Player strength on hand-made maps: impact against the field with the same result, shrunk by the maps played."""

from __future__ import annotations

import pandas as pd
import pytest

from tests.ow_analytics import exports as ow


def _maps(*rows: tuple[int, int, int, float | None, float]) -> pd.DataFrame:
    """``(match, player, score_delta, impact, seconds)`` rows, the impact split 3:-2 between two stats."""
    frame = pd.DataFrame(rows, columns=["match_id", "player_id", "score_delta", "impact_points", "hero_time_played"])
    return frame.assign(
        tournament_id=1,
        role="damage",
        rank=2500,
        impact_points=frame["impact_points"].astype(float),
        contrib_deaths=frame["impact_points"].astype(float) * -2,
        contrib_eliminations=frame["impact_points"].astype(float) * 3,
    )


def _strength(maps: pd.DataFrame) -> dict[int, float]:
    return ow.player_strength(maps, {}).set_index("player_id")["raw_value"].to_dict()


def test_one_map_is_the_distance_to_the_own_sides_mean_at_a_quarter() -> None:
    result = ow.player_strength(
        _maps((1, 1, 1, 5.0, 600), (1, 2, 1, 1.0, 600), (1, 3, -1, 2.0, 600), (1, 4, -1, -4.0, 600)), {1: "support"}
    ).set_index("player_id")

    # Winners average 3, losers -1; one map of evidence is worth 1 / (1 + 3).
    assert result["raw_value"].to_dict() == pytest.approx({1: 0.5, 2: -0.5, 3: 0.75, 4: -0.75})
    assert result["confidence"].tolist() == [0.25] * 4 and result["match_count"].tolist() == [1] * 4
    # The played role replaces the roster's only where it is known.
    assert result["role"].to_dict() == {1: "support", 2: "damage", 3: "damage", 4: "damage"}


def test_draws_are_compared_with_draws_and_tournaments_with_themselves() -> None:
    maps = _maps((1, 1, 0, 4.0, 600), (1, 2, 0, 2.0, 600), (2, 1, 2, 50.0, 600), (2, 2, 1, 50.0, 600))
    other = _maps((9, 8, 0, -100.0, 600)).assign(tournament_id=2)

    # Two maps each: the draw is 1 above or below, the won map nothing, whatever the margin.
    assert _strength(pd.concat([maps, other], ignore_index=True)) == pytest.approx({1: 0.2, 2: -0.2, 8: 0.0})


def test_winning_adds_nothing() -> None:
    maps = _maps(
        (1, 1, 1, 5.0, 600), (1, 2, -1, 1.0, 500), (2, 1, -2, 2.0, 700), (2, 2, 2, -4.0, 600), (3, 1, 1, 0.5, 300)
    )
    richer = maps.assign(impact_points=maps["impact_points"] + 2.0 * (maps["score_delta"] > 0))

    assert _strength(richer) == pytest.approx(_strength(maps))


def test_a_short_stint_hardly_moves_the_mean() -> None:
    full = [(match, player, 1, impact, 600) for match in (1, 2, 3) for player, impact in ((1, 3.0), (2, 1.0))]
    stint = [(4, 1, 1, -9.0, 60), (4, 2, 1, 1.0, 600)]
    before, after = _strength(_maps(*full)), _strength(_maps(*full, *stint))

    # Per map, i.e. before shrinking: a tenth of a map at -9 costs 0.4, an unweighted mean would lose about 3.
    per_map = {"before": before[1] * 6 / 3, "after": after[1] * 7 / 4}
    assert per_map["before"] == pytest.approx(1.0)
    assert per_map["after"] > 0.6


def test_contributions_go_through_the_same_steps_as_the_impact_and_come_largest_first() -> None:
    result = ow.player_strength(
        _maps((1, 1, 1, 5.0, 600), (1, 2, 1, 1.0, 300), (2, 1, -1, 2.0, 600), (2, 2, -1, -4.0, 450)), {}
    )

    for row in result.itertuples():
        assert [entry["feature"] for entry in row.contributions] == ["eliminations", "deaths"]
        # Three times the impact and minus twice the impact, map by map.
        assert [entry["shap"] for entry in row.contributions] == pytest.approx([3 * row.raw_value, -2 * row.raw_value])
        assert all(entry["value"] is None for entry in row.contributions)


def test_an_unscored_map_lowers_the_coverage_only() -> None:
    scored = [(1, 1, 1, 5.0, 600), (1, 2, 1, 1.0, 600)]
    unscored = [(2, 1, 1, None, 600), (3, 1, -1, 4.0, 0), (2, 3, 1, None, 600)]
    result = ow.player_strength(_maps(*scored, *unscored), {}).set_index("player_id")

    assert result["raw_value"].to_dict() == pytest.approx(_strength(_maps(*scored)))
    assert result["log_coverage"].to_dict() == pytest.approx({1: 1 / 3, 2: 1.0})  # player 3 never got a scored map
    assert result["match_count"].to_dict() == {1: 1, 2: 1}

    for nothing in (pd.DataFrame(), _maps(*unscored)):
        empty = ow.player_strength(nothing, {})
        assert empty.empty and {"player_id", "role", "raw_value", "contributions"} <= set(empty.columns)


def test_a_flex_field_without_any_role_is_rated_as_one_cohort() -> None:
    # Production tournament 84: nobody holds a rated role, and here no hero has a class either.
    result = ow.player_strength(_maps((1, 1, 1, 5.0, 600), (1, 2, 1, 1.0, 600)).assign(role=None), {})

    assert result["role"].isna().all()
    rated = ow.attach_local_performance(result.assign(impact_score=ow.impact_score_within_role(result), division=None))
    assert ow.stabilize_small_cohort_impact(rated)["impact_score"].is_monotonic_decreasing
    assert rated["local_reference_n"].tolist() == [1, 1]
