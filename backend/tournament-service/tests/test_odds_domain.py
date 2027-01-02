"""Which series turned a tournament, and how its line ends."""

from __future__ import annotations

from typing import Any

from shared.domain.title_odds import standing_steps, uncounted
from src.domain.odds import OddsPoint, closed, turning_point


def won(encounter_id: int, winner: int | None, loser: int, scores: tuple[float, float] = (2.0, 1.0)) -> dict[str, Any]:
    """A series whose winner sat second."""
    return {
        "encounter_id": encounter_id,
        "winner": winner,
        "teams": [loser, winner or 9],
        "scores": [scores[1], scores[0]],
    }


START = OddsPoint({"1": 0.3, "2": 0.4, "3": 0.3})


def test_the_turning_point_is_the_single_series_that_raised_its_winner_most() -> None:
    points = [
        START,
        OddsPoint({"1": 0.4, "2": 0.35, "3": 0.25}, [won(11, 1, 2)]),
        # The biggest jump of all, but two series made it.
        OddsPoint({"1": 0.05, "2": 0.9, "3": 0.05}, [won(12, 2, 1), won(13, 2, 3)]),
        OddsPoint({"1": 0.05, "2": 0.5, "3": 0.45}, [won(14, 3, 2, (3.0, 2.0))]),
        # Team 1 gains more here than anybody by winning, without having played.
        OddsPoint({"1": 0.55, "2": 0.0, "3": 0.45}, [won(15, 3, 2)]),
    ]
    turn = turning_point(points)
    assert turn is not None
    assert (turn.encounter_id, turn.team_id, turn.opponent_id) == (14, 3, 2)
    assert (turn.team_score, turn.opponent_score, turn.before, turn.after) == (3.0, 2.0, 0.05, 0.45)


def test_a_change_without_a_series_is_credited_to_no_match() -> None:
    before, pinned = {"1": 0.4, "2": 0.35, "3": 0.25}, {"1": 0.8, "2": 0.1, "3": 0.1}
    points = [START, OddsPoint(before, [won(11, 1, 2)]), OddsPoint(pinned, []), OddsPoint(pinned, [won(12, 2, 3)])]
    turn = turning_point(points)
    assert turn is not None and (turn.encounter_id, turn.before, turn.after) == (11, 0.3, 0.4)
    # The next series starts from the chances the change left.
    turn = turning_point([*points[:3], OddsPoint({"1": 0.05, "2": 0.9, "3": 0.05}, [won(12, 2, 3)])])
    assert turn is not None and (turn.encounter_id, turn.before, turn.after) == (12, 0.1, 0.9)


def test_there_is_no_turning_point_without_a_winner_whose_chance_rose() -> None:
    assert turning_point([]) is None
    assert turning_point([START]) is None
    lower, same = {"1": 0.2, "2": 0.5, "3": 0.3}, dict(START.title)
    for title, results in (
        (lower, [won(1, 1, 2)]),  # won, and its chance fell
        (same, [won(1, 1, 2)]),
        (lower, [won(1, None, 2)]),  # a draw
        (lower, [won(1, 2, 1), won(2, 2, 3)]),
        (lower, [won(1, 7, 2)]),  # a team without a chance before
    ):
        assert turning_point([START, OddsPoint(title, results)]) is None
    # Without the start nothing says what the first step changed.
    assert turning_point([OddsPoint(lower, [won(1, 2, 1)])]) is None


def test_a_finished_line_ends_with_the_champion_and_only_once() -> None:
    last = [won(5, 2, 1)]
    end = closed([START], 2, last)
    assert end == [START, OddsPoint({"1": 0.0, "2": 1.0, "3": 0.0}, last)]
    assert closed(end, 2, []) == end
    turn = turning_point(end)
    assert turn is not None and (turn.encounter_id, turn.before, turn.after) == (5, 0.4, 1.0)


def test_the_end_takes_the_place_of_a_change_no_series_made() -> None:
    played, changed = (
        OddsPoint({"1": 0.5, "2": 0.5, "3": 0.0}, [won(5, 2, 1)]),
        OddsPoint({"1": 0.9, "2": 0.1, "3": 0.0}),
    )
    end = {"1": 0.0, "2": 1.0, "3": 0.0}
    assert closed([START, played, changed], 2, []) == [START, played, OddsPoint(end, [])]
    # A last series starts from that change, and the start always stays.
    last = [won(6, 2, 1)]
    assert closed([START, played, changed], 2, last) == [START, played, changed, OddsPoint(end, last)]
    assert closed([START], 2, []) == [START, OddsPoint(end, [])]


def test_steps_stand_up_to_the_first_result_that_changed() -> None:
    first, second, third = won(1, 1, 2), won(2, 2, 3), won(3, 3, 1)
    steps = [OddsPoint({}, [first]), OddsPoint({}, [second]), OddsPoint({}, [third])]
    assert standing_steps(steps, [first, second, third]) == steps
    for results in ([first, third], [first, {**second, "scores": [0.0, 2.0]}, third]):
        standing = standing_steps(steps, results)
        assert standing == steps[:1]
        assert uncounted(standing, results) == results[1:]


def test_a_step_without_results_stands_while_those_before_it_do() -> None:
    first, second = won(1, 1, 2), won(2, 2, 3)
    steps = [OddsPoint({}, [first]), OddsPoint({}, []), OddsPoint({}, [second])]
    assert standing_steps(steps, [first]) == steps[:2]
    assert standing_steps(steps, [second]) == []
