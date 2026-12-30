"""The win model and the Elo replay behind it, without a database."""

from __future__ import annotations

from datetime import date

import numpy as np
import pandas as pd
import pytest

from shared.disciplines.overwatch.analytics.features.team_elo import replay_elo
from shared.disciplines.overwatch.analytics.models.win_model import (
    WinModel,
    field_features,
    posterior,
    train_win_model,
)

MODEL = WinModel(rank_weight=0.24, elo_weight=0.7, spread=0.9)


def test_the_sides_are_symmetric_and_a_missing_value_is_the_fields_mean() -> None:
    teams = pd.DataFrame({"team_id": [1, 2, 3], "rank": [2500.0, None, 3500.0], "elo": [0.2, -0.2, None]})
    strengths = MODEL.prior(teams)
    assert strengths == pytest.approx([0.24 * -5 + 0.7 * 0.2, 0.7 * -0.2, 0.24 * 5])

    features = field_features(teams).set_index("team_id")
    home, away = features.loc[[1, 2, 3]].reset_index(), features.loc[[2, 3, 1]].reset_index()
    there = pd.DataFrame(
        {"home_rank": home["rank"], "away_rank": away["rank"], "home_elo": home["elo"], "away_elo": away["elo"]}
    )
    back = pd.DataFrame(
        {"home_rank": away["rank"], "away_rank": home["rank"], "home_elo": away["elo"], "away_elo": home["elo"]}
    )
    p = MODEL.predict_proba(there)
    assert p == pytest.approx(1 - MODEL.predict_proba(back))
    assert (p > 0.5).tolist() == [bool(h > a) for h, a in zip(strengths, strengths[[1, 2, 0]], strict=True)]
    assert MODEL.predict_proba(pd.DataFrame({"home_rank": [None]})) == pytest.approx([0.5])


def test_a_win_moves_both_teams_and_makes_both_surer() -> None:
    mean = np.array([0.3, 0.0, -0.3])
    nothing = np.array([], dtype=int)
    strengths, covariance = posterior(mean, 0.9, nothing, nothing, nothing.astype(float), nothing.astype(float))
    assert strengths == pytest.approx(mean)
    assert covariance == pytest.approx(np.eye(3) * 0.81)

    strengths, covariance = posterior(mean, 0.9, np.array([1]), np.array([0]), np.array([2.0]), np.array([2.0]))
    assert strengths[1] > mean[1] and strengths[0] < mean[0]
    assert covariance[0, 0] < 0.81 and covariance[1, 1] < 0.81
    assert strengths[2] == pytest.approx(mean[2]) and covariance[2, 2] == pytest.approx(0.81)


def test_training_recovers_the_weights_the_series_were_drawn_with() -> None:
    rng = np.random.default_rng(3)
    frames = []
    for tournament in range(60):
        rank, elo = rng.normal(0, 3, 24), rng.normal(0, 1, 24)
        strength = 0.3 * rank + 0.8 * elo + rng.normal(0, 0.9, 24)
        home, away = np.triu_indices(24, 1)
        won = rng.binomial(3, 1 / (1 + np.exp(strength[away] - strength[home])))
        frames.append(
            pd.DataFrame(
                {
                    "tournament_id": tournament,
                    "started_at": pd.Timestamp("2026-01-01", tz="UTC"),
                    "home_team_id": tournament * 100 + home,
                    "away_team_id": tournament * 100 + away,
                    "home_maps": won.astype(float),
                    "away_maps": 3.0 - won,
                    "home_rank": rank[home],
                    "away_rank": rank[away],
                    "home_elo": elo[home],
                    "away_elo": elo[away],
                }
            )
        )
    result = train_win_model(pd.concat(frames), val_df=frames[0])
    model = result.model
    assert (model.rank_weight, model.elo_weight, model.spread) == pytest.approx((0.3, 0.8, 0.9), abs=0.1)
    assert result.metrics["n_rows"] == 60 * 276
    assert result.metrics["logloss_val"] < np.log(2)


ROSTERS = {11: (1, 2), 12: (3, 4), 21: (1, 3), 22: (2, 4), 31: (1, 2), 32: (3, 4)}


def _series(*rows: tuple[int, int, int, int, int]) -> pd.DataFrame:
    return pd.DataFrame(rows, columns=["tournament_id", "home_team_id", "away_team_id", "home_maps", "away_maps"])


def _days(**periods: tuple[int, int]) -> dict[int, tuple[date, date]]:
    """``t1=(1, 2)``: tournament 1 is played on the 1st and the 2nd."""
    return {int(name[1:]): (date(2034, 1, first), date(2034, 1, last)) for name, (first, last) in periods.items()}


def test_a_teams_elo_knows_only_earlier_tournaments() -> None:
    first, second, third = (1, 11, 12, 2, 0), (2, 21, 22, 2, 1), (3, 31, 32, 0, 2)
    days = _days(t1=(1, 1), t2=(2, 2), t3=(3, 3))
    elo = replay_elo(_series(first, second, third), ROSTERS, days)
    assert elo[11] == elo[12] == 0.0
    # Both second teams mix a winner and a loser of the first tournament.
    assert elo[21] == elo[22] == 0.0
    assert elo[31] > 0 > elo[32]

    corrected = replay_elo(_series(first, (2, 21, 22, 0, 2), (3, 31, 32, 2, 0)), ROSTERS, days)
    assert {team: corrected[team] for team in (11, 12, 21, 22)} == {team: elo[team] for team in (11, 12, 21, 22)}
    # Its people were split between the two sides of the second tournament, so the third pair is untouched as well.
    assert corrected[31] == pytest.approx(elo[31])
    # A tournament without a period is not replayed, and the field about to start reads the ratings after the last one.
    alone = _days(t1=(1, 1))
    assert replay_elo(_series(first, second), ROSTERS, alone) == pytest.approx(
        replay_elo(_series(first), ROSTERS, alone)
    )
    assert replay_elo(_series(first), ROSTERS, alone)[31] == pytest.approx(elo[31])


@pytest.mark.parametrize(("last", "known"), [(1, True), (2, True), (3, False), (10, False)])
def test_a_tournament_still_running_when_another_starts_is_not_its_past(last: int, known: bool) -> None:
    """The third tournament starts on the 3rd: results of the same day or later were not known to anybody."""
    series = _series((1, 11, 12, 2, 0), (3, 31, 32, 0, 2))
    elo = replay_elo(series, ROSTERS, _days(t1=(1, last), t3=(3, 3)))
    assert (elo[31] > 0) is known
