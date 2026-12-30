"""The fit of the low-rank estimate: what it may learn from. No database."""

from __future__ import annotations

from datetime import date

import fit_underrated_weights as fit
import numpy as np
import pandas as pd
import pytest


def _day(day: int) -> pd.Timestamp:
    return pd.Timestamp("2026-01-01", tz="UTC") + pd.Timedelta(days=day)


def _tournament(number: int, ranks: dict[int, int]) -> list[dict]:
    """Tournament ``number`` starts on day ``10 * number``; ``ranks`` maps a person to their rank."""
    return [
        {
            "tournament_id": number,
            "workspace_id": 1,
            "player_id": number * 100 + user,
            "user_id": user,
            "role": "damage",
            "rank": rank,
            "started_at": _day(10 * number),
            "ended_at": _day(10 * number + 1),
            "wins": 3 + user % 4,
            "losses": 3,
            "shift_one": 0.0 if number > 1 else None,
            "strength": user / 10.0,
            "confidence": 0.6,
        }
        for user, rank in ranks.items()
    ]


def _rows(*tournaments: list[dict]) -> pd.DataFrame:
    rows = fit.underrated_features(pd.DataFrame([row for rows in tournaments for row in rows]))
    return fit.with_answers(fit.outcomes(rows), [])


def test_an_outcome_after_the_cut_changes_nothing_not_even_the_median() -> None:
    first = {user: 1000 + 10 * user for user in range(1, 8)}
    # Persons 1-4 return before the cut, one of them raised; 5-7 return after it, all raised by a lot.
    second = {1: first[1] + 300, 2: first[2], 3: first[3], 4: first[4]}
    third = {user: first[user] + 450 for user in (5, 6, 7)}
    cut = _day(25)

    rows = _rows(_tournament(1, first), _tournament(2, second), _tournament(3, third))
    late = rows["next_at"] >= cut
    assert late.sum() == 3 and fit.raised(rows[rows["move"].notna()]).sum() != fit.raised(fit.known(rows, cut)).sum()

    assert fit.train(rows, cut) == fit.train(rows[~late], cut)
    assert fit.train(rows, cut).outcomes == 4


def test_no_move_crosses_a_new_rank_scale() -> None:
    rows = _rows(
        _tournament(1, {1: 1000, 2: 1100, 3: 1200, 9: 1300}),
        _tournament(2, {1: 1100, 2: 1100, 3: 1200}),
        _tournament(3, {1: 3600, 2: 3600, 3: 3700}),  # everyone back at +2500: ranks to 5000 from here on
        _tournament(4, {1: 3700, 2: 3600, 9: 3800}),
    )
    moves = rows.set_index(["tournament_id", "user_id"])["move"]

    assert moves.loc[1].drop(9).to_dict() == {1: 100.0, 2: 0.0, 3: 0.0}
    assert moves.loc[2].isna().all()
    assert np.isnan(moves.loc[(1, 9)])  # skipped the tournament that opened the scale
    assert moves.loc[3].dropna().to_dict() == {1: 100.0, 2: 0.0}


def test_the_answer_weight_starts_at_the_prior_and_follows_the_outcomes() -> None:
    rng = np.random.default_rng(0)
    z, y = rng.normal(size=(400, 2)), (rng.random(400) < 0.1).astype(float)
    answers = np.zeros(400)

    assert fit.fit_logistic(z, y, answers, 2.0)[-1] == 2.0
    answers[:20], y[:20] = 1.0, 1.0
    assert fit.fit_logistic(z, y, answers, 2.0)[-1] > 2.0


def test_an_answer_counts_only_before_the_next_tournament_starts() -> None:
    rows = _rows(_tournament(1, {1: 1000, 2: 1100, 3: 1200}), _tournament(2, {1: 1000, 2: 1100, 3: 1200}))

    given = [(101, "confirmed", _day(15)), (102, "dismissed", _day(15)), (103, "confirmed", _day(21))]
    answers = fit.with_answers(rows, given).set_index("player_id")["answer"]
    assert answers[[101, 102, 103]].tolist() == [1.0, -1.0, 0.0]


def test_the_written_file_is_the_shipped_one_for_the_shipped_fit() -> None:
    rendered = fit.render(fit.SHIPPED, today=date.fromisoformat(fit.FITTED_AT))

    assert rendered == fit.WEIGHTS_FILE.read_text(encoding="utf-8")


@pytest.mark.parametrize(("feature", "weight"), [("strength", -0.1), ("rank_pct", 0.1)])
def test_a_weight_that_contradicts_its_reason_is_refused(feature: str, weight: float) -> None:
    rows = _rows(_tournament(1, {1: 1000, 2: 1100}), _tournament(2, {1: 1300, 2: 1100}))
    walked = fit.known(rows, None).assign(y=[1.0, 0.0], estimate=[0.9, 0.1], base=0.5)
    flipped = {**fit.WEIGHTS, feature: (weight, 0.0, 1.0)}

    assert fit.checks(rows, walked, fit.SHIPPED)["signs"]
    assert not fit.checks(rows, walked, fit.Fit(fit.INTERCEPT, flipped, 2.0, 1))["signs"]
