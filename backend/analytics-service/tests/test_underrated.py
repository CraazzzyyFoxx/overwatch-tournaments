"""The chance that a rank is set too low: marks, reasons and the organizer's answer. No database."""

from __future__ import annotations

import pandas as pd
import pytest

from shared.disciplines.overwatch import underrated as answers
from tests.ow_analytics import module

underrated = module("models.underrated")


@pytest.fixture(autouse=True)
def _weights(monkeypatch) -> None:
    """The benchmark's fit, so that a refit does not move the expected numbers."""
    monkeypatch.setattr(underrated, "INTERCEPT", -2.3531)
    monkeypatch.setattr(
        underrated,
        "WEIGHTS",
        {
            "map_balance": (0.5845, -0.0545, 0.2824),
            "first": (0.2089, 0.1953, 0.3964),
            "strength": (0.1834, -0.0062, 0.7646),
            "rank_pct": (-0.1744, 0.5158, 0.2843),
            "wide": (0.2276, 0.053, 0.2241),
        },
    )
    monkeypatch.setattr(answers, "ANSWER", 2.0)


def _field(size: int = 10, **first_player: object) -> pd.DataFrame:
    """One role of one tournament, ranks 100, 200, ...; ``first_player`` overrides the lowest-ranked one."""
    rows = [
        {
            "player_id": n,
            "tournament_id": 1,
            "workspace_id": 1,
            "user_id": n,
            "role": "damage",
            "rank": 100 * n,
            "wins": 3,
            "losses": 3,
            "shift_one": 0.0,
            "strength": 0.0,
            "confidence": 0.6,
        }
        for n in range(1, size + 1)
    ]
    rows[0].update(first_player)
    return pd.DataFrame(rows)


STANDOUT = {"wins": 9, "losses": 3, "shift_one": None, "strength": 1.5}


@pytest.mark.parametrize(
    ("kind", "score", "verdict", "expected"),
    [
        ("underrated", 0.3, "confirmed", 0.760),
        ("underrated", 0.3, "dismissed", 0.055),
        ("underrated", 0.3, None, 0.3),
        ("throw", 2.5, "confirmed", 2.5),
    ],
)
def test_an_answer_moves_only_the_estimate(kind: str, score: float, verdict: str | None, expected: float) -> None:
    assert answers.answered_estimate(kind, score, verdict) == pytest.approx(expected, abs=0.0005)


def test_only_the_standout_is_marked_with_its_reasons() -> None:
    (mark,) = underrated.estimate_underrated(_field(**STANDOUT))

    assert (mark["player_id"], mark["kind"]) == (1, "underrated")
    assert mark["score"] == pytest.approx(0.395, abs=0.001)
    assert mark["confidence"] == 0.6
    assert mark["reasons"][0] == "strong_team_result"
    assert "low_rank" in mark["reasons"]


def test_a_player_without_a_log_gets_no_mark_but_stays_in_the_field() -> None:
    field = _field(**{**STANDOUT, "strength": None, "confidence": None})

    assert underrated.estimate_underrated(field) == []
    # Second lowest of ten: the unscored player still counts below them.
    assert underrated.underrated_features(field).set_index("player_id").at[2, "rank_pct"] == 0.2


def test_at_most_a_fifth_of_the_field_is_marked() -> None:
    field = _field(40).assign(wins=9, losses=0, shift_one=None)

    assert len(underrated.estimate_underrated(field)) == 8
    assert (underrated.underrated_features(field)["map_balance"] == 0.75).all()


def test_a_league_player_with_two_slots_counts_once_by_the_last_one() -> None:
    field = pd.concat([_field(shift_one=None), _field(1, player_id=99, rank=150, wins=9)], ignore_index=True)

    rows = underrated.underrated_features(field).set_index("player_id")
    assert 1 not in rows.index
    assert rows.at[99, "rank"] == 150 and rows.at[99, "first"] == 1.0
