"""The rule that numbers the historical logs of a series (``scripts/bind_match_history.py``)."""

import asyncio
from types import SimpleNamespace

import pytest

from scripts.bind_match_history import (
    _LOGS,
    Log,
    Series,
    load,
    make_decided_plan,
    make_plan,
    meeting_order,
    play_order,
    settle,
)

A, B = 10, 20


def log(match_id: int, a: int, b: int, at: str = "2024-06-08-18-00-00", *, blind: bool = False, name: str = "") -> Log:
    return Log(match_id, 100 + match_id, 1, blind, name or f"logs/32/Log-{at}.txt", {A: a, B: b})


def series(
    encounter_id: int, a: int, b: int, *logs: Log, order: int = 0, round_: int = 1, blocked: str | None = None
) -> Series:
    return Series(encounter_id, (32, frozenset({A, B})), meeting_order(order, round_), {A: a, B: b}, logs, blocked)


def read(positions) -> list[tuple[int | None, int, int]]:
    return [(p.log.match_id if p.log else None, p.scores[A], p.scores[B]) for p in positions]


def test_a_proven_series_is_numbered_by_start_time_and_keeps_its_draw() -> None:
    # INDIGO vs ShaMan, tournament 32: King's Row 3:3, Suravasa 3:0, Ilios 2:1, official 2:0.
    made = make_plan(
        [
            series(
                2522,
                2,
                0,
                log(1885, 2, 1, "2024-06-08-19-07-38"),
                log(1856, 3, 3, "2024-06-08-18-28-12"),
                log(1877, 3, 0, "2024-06-08-18-58-03"),
            )
        ]
    )
    assert read(made.bound[2522]) == [(1856, 3, 3), (1877, 3, 0), (1885, 2, 1)]
    assert not made.left
    assert not made.moves


def test_renamed_files_are_ordered_by_the_numbers_in_their_names() -> None:
    logs = [
        log(1, 1, 0, name="message (10).txt"),
        log(2, 1, 0, name="message (9).txt"),
        log(3, 1, 0, name="message.txt"),
    ]
    assert [item.match_id for item in play_order(logs)] == [3, 2, 1]


def test_push_and_a_map_without_a_log_are_won_by_the_only_team_that_can() -> None:
    verdict = settle({A: 3, B: 1}, [log(1, 0, 0, blind=True), log(2, 1, 2, "2024-06-08-19-00-00")])
    assert read(verdict.positions) == [(1, 1, 0), (2, 1, 2), (None, 1, 0), (None, 1, 0)]


def test_a_push_either_team_could_have_won_leaves_the_whole_series_alone() -> None:
    made = make_plan([series(1, 1, 1, log(1, 0, 0, blind=True), log(2, 0, 0, "2024-06-08-19-00-00", blind=True))])
    assert not made.bound
    assert made.left[1][0] == "winner_unknown"


def test_more_wins_than_the_official_score_is_never_bound() -> None:
    made = make_plan([series(1, 1, 0, log(1, 2, 0), log(2, 2, 0, "2024-06-08-19-00-00"))])
    assert not made.bound
    assert made.left[1][0] == "score_contradicts_logs"


def test_an_extra_push_beyond_the_official_score_is_never_bound() -> None:
    made = make_plan([series(1, 1, 0, log(1, 2, 0), log(2, 0, 0, "2024-06-08-19-00-00", blind=True))])
    assert made.left[1][0] == "score_contradicts_logs"


def test_two_meetings_on_one_encounter_are_split_between_the_evenings() -> None:
    logs = (
        log(1, 2, 0, "2024-06-08-18-00-00"),
        log(2, 0, 2, "2024-06-08-18-30-00"),
        log(3, 3, 0, "2024-06-09-20-00-00"),
        log(4, 3, 1, "2024-06-09-20-30-00"),
    )
    group, playoff = series(1, 1, 1, order=0), series(2, 2, 0, *logs, order=1)
    made = make_plan([group, playoff])
    assert read(made.bound[1]) == [(1, 2, 0), (2, 0, 2)]
    assert read(made.bound[2]) == [(3, 3, 0), (4, 3, 1)]
    assert made.moves == {1: 1, 2: 1}


def test_a_lower_bracket_rematch_is_the_later_meeting() -> None:
    # Averet vs fopaK, tournament 32: 2:0 in upper round 2, 0:2 in lower round 6, all four logs on the first.
    logs = (
        log(2050, 2, 1, "2024-06-09-17-12-00"),
        log(2054, 4, 3, "2024-06-09-17-31-00"),
        log(2074, 2, 3, "2024-06-09-22-22-00"),
        log(2070, 4, 5, "2024-06-09-23-09-00"),
    )
    made = make_plan([series(2614, 2, 0, *logs, round_=2), series(2630, 0, 2, round_=-6)])
    assert made.moves == {2074: 2630, 2070: 2630}
    assert read(made.bound[2614]) == [(2050, 2, 1), (2054, 4, 3)]


def test_equal_scores_are_dealt_by_the_bracket_not_by_the_sign_of_the_round() -> None:
    logs = (log(1, 2, 0, "2024-06-09-17-00-00"), log(2, 2, 0, "2024-06-09-22-00-00"))
    made = make_plan([series(1, 1, 0, *logs, round_=2), series(2, 1, 0, round_=-6)])
    assert made.moves == {2: 2}


def test_two_evenings_that_add_up_to_one_score_are_questioned_when_the_pair_met_again() -> None:
    logs = (log(1, 2, 0, "2024-06-08-18-00-00"), log(2, 0, 2, "2024-06-09-20-00-00"))
    played_out = series(3, 1, 1, *logs, order=1)
    # A lone meeting: nothing to question.
    assert read(make_plan([played_out]).bound[3]) == [(1, 2, 0), (2, 0, 2)]
    # Saturday could as well be the only log left of the 2:0.
    made = make_plan([series(1, 2, 0), played_out])
    assert made.left[3][0] == "several_splits"
    # An evening for each meeting, and every map explained.
    made = make_plan([series(1, 1, 0), series(2, 0, 1, order=1), series(3, 1, 1, *logs, order=2)])
    assert made.moves == {1: 1, 2: 2}


def test_a_split_with_two_answers_is_left_to_a_person() -> None:
    logs = (log(1, 2, 0), log(2, 2, 0, "2024-06-08-18-30-00"), log(3, 2, 0, "2024-06-08-19-00-00"))
    made = make_plan([series(1, 2, 0, *logs), series(2, 2, 0, order=1)])
    assert not made.bound
    assert made.left[1][0] == "several_splits"


def test_maps_the_organizer_entered_are_not_renumbered() -> None:
    made = make_plan([series(1, 1, 0, log(1, 2, 0), blocked="maps_already_entered")])
    assert made.left[1][0] == "maps_already_entered"


def test_two_maps_without_a_log_that_both_teams_could_have_won_are_not_numbered() -> None:
    made = make_plan([series(1, 2, 1, log(1, 2, 0))])
    assert not made.bound
    assert made.left[1][0] == "winner_unknown"


def test_two_series_with_the_same_only_way_out_both_stay() -> None:
    free = series(3, 1, 0, order=2)
    first, second = series(1, 0, 1, log(1, 2, 0)), series(2, 0, 1, log(2, 3, 0), order=1)
    for order in ([first, second, free], [second, first, free]):
        made = make_plan(order)
        assert not made.bound
        assert not made.moves
        assert {reason for reason, _ in made.left.values()} == {"several_splits"}


def stored_log(
    match_id: int, encounter_id: int, map_id: int, at: str, scores: dict[int, int], *, bound: bool = False
) -> SimpleNamespace:
    return SimpleNamespace(
        id=match_id,
        encounter_id=encounter_id,
        tournament_id=47,
        game_id=1000 + match_id if bound else None,
        map_entity_id=map_id,
        mode_entity_id=1,
        mode="hybrid",
        filename=f"logs/47/Log-{at}.txt",
        teams=list(scores),
        scores=list(scores.values()),
    )


def stored_series(encounter_id: int, score: dict[int, int], loose: int, *, occupied: bool = False) -> SimpleNamespace:
    return SimpleNamespace(
        id=encounter_id,
        tournament_id=47,
        stage_order=0,
        round=1,
        teams=list(score),
        scores=list(score.values()),
        occupied=occupied,
        loose=loose,
    )


def loaded(logs: list[SimpleNamespace], encounters: list[SimpleNamespace]) -> list[Series]:
    class Stored:
        async def execute(self, query):
            return logs if str(query) == _LOGS else encounters

    return asyncio.run(load(Stored()))


def plan_of(logs: list[SimpleNamespace], encounters: list[SimpleNamespace]):
    return make_plan(loaded(logs, encounters))


@pytest.mark.parametrize("applied", [False, True])
def test_a_copy_of_another_series_log_proves_nothing(applied: bool) -> None:
    # Tournament 47: the group's two logs were uploaded to the playoff rematch too, and happen to fit its 2:1. They
    # stay copies after the first apply has bound the originals.
    made = plan_of(
        [
            stored_log(4427, 3964, 1, "2025-03-01-19-12-14", {A: 3, B: 4}, bound=applied),
            stored_log(4442, 3964, 2, "2025-03-01-19-40-38", {A: 2, B: 0}, bound=applied),
            stored_log(4520, 4071, 1, "2025-03-01-19-12-14", {B: 4, A: 3}),
            stored_log(4521, 4071, 2, "2025-03-01-19-40-38", {B: 0, A: 2}),
        ],
        [
            stored_series(3964, {A: 1, B: 1}, 0 if applied else 2, occupied=applied),
            stored_series(4071, {B: 2, A: 1}, 2),
        ],
    )
    assert set(made.bound) == (set() if applied else {3964})
    assert [(encounter, reason) for encounter, (reason, _) in made.left.items()] == [(4071, "copied_log")]
    assert not made.moves


def entered_wrong(*, applied: bool = False) -> list[Series]:
    # Encounter 6285: the second map had its log bound, the first was entered as another map, and the evening's last
    # log belongs to the pair's next meeting.
    return loaded(
        [
            stored_log(7483, 6285, 2, "2026-09-05-18-38-10", {A: 2, B: 0}, bound=True),
            stored_log(7512, 6285, 1, "2026-09-05-18-20-00", {A: 3, B: 0}, bound=applied),
            stored_log(7515, 6345 if applied else 6285, 3, "2026-09-05-22-02-20", {A: 2, B: 0}, bound=applied),
        ],
        [
            stored_series(6285, {A: 2, B: 0}, 0 if applied else 2, occupied=True),
            stored_series(6345, {B: 0, A: 2}, 0, occupied=applied),
        ],
    )


def test_a_decision_renumbers_an_entered_series_and_moves_the_rest() -> None:
    made = make_decided_plan(entered_wrong(), {6285: (7483, 7512), 6345: (7515,)}, ())
    assert read(made.bound[6285]) == [(7512, 3, 0), (7483, 2, 0)]
    assert read(made.bound[6345]) == [(7515, 2, 0), (None, 1, 0)]
    assert made.moves == {7515: 6345}
    assert made.decided == {6285, 6345}


def test_a_decision_is_carried_out_once() -> None:
    made = make_decided_plan(entered_wrong(applied=True), {6285: (7483, 7512), 6345: (7515,)}, ())
    assert not (made.bound or made.moves or made.dropped or made.decided)


def test_a_decision_the_score_contradicts_is_refused() -> None:
    with pytest.raises(SystemExit, match="6285"):
        make_decided_plan(entered_wrong(), {6285: (7483, 7512, 7515)}, ())


def test_only_a_second_upload_is_deleted() -> None:
    logs = [
        stored_log(4427, 3964, 1, "2025-03-01-19-12-14", {A: 3, B: 4}),
        stored_log(4520, 4071, 1, "2025-03-01-19-12-14", {A: 3, B: 4}),
    ]
    encounters = [stored_series(3964, {A: 0, B: 1}, 1), stored_series(4071, {A: 1, B: 2}, 1)]
    made = make_decided_plan(loaded(logs, encounters), {}, {4520})
    assert (made.dropped, set(made.bound), made.left) == ({4520: 4071}, {3964}, {})
    with pytest.raises(SystemExit, match="4427"):
        make_decided_plan(loaded(logs, encounters), {}, {4427})


def test_a_log_no_decision_names_stays_without_a_number() -> None:
    logs = [
        stored_log(1, 7, 1, "2026-03-28-19-00-00", {A: 2, B: 1}),
        stored_log(2, 7, 2, "2026-03-29-19-00-00", {A: 0, B: 2}),
    ]
    made = make_decided_plan(loaded(logs, [stored_series(7, {A: 1, B: 0}, 2)]), {7: (1,)}, ())
    assert read(made.bound[7]) == [(1, 2, 1)]
    assert [(reason, [log.match_id for log in left]) for reason, left in made.left.values()] == [
        ("decided_to_leave", [2])
    ]


def test_two_lobbies_may_start_one_map_at_the_same_second() -> None:
    made = plan_of(
        [
            stored_log(1, 1, 1, "2025-03-01-19-12-14", {A: 2, B: 0}),
            stored_log(2, 2, 1, "2025-03-01-19-12-14", {30: 3, 40: 1}),
        ],
        [stored_series(1, {A: 1, B: 0}, 1), stored_series(2, {30: 1, 40: 0}, 1)],
    )
    assert set(made.bound) == {1, 2}


def test_logs_are_never_moved_to_a_blocked_meeting() -> None:
    logs = (log(1, 2, 0), log(2, 2, 0, "2024-06-09-18-00-00"))
    made = make_plan([series(1, 1, 0, *logs), series(2, 1, 0, order=1, blocked="unreadable_log")])
    assert not made.moves


def test_another_meeting_with_its_own_logs_is_not_a_destination() -> None:
    logs = (log(1, 2, 0), log(2, 2, 0, "2024-06-09-18-00-00"))
    made = make_plan([series(1, 1, 0, *logs), series(2, 1, 0, log(3, 2, 0, "2024-06-09-21-00-00"), order=1)])
    assert made.left[1][0] == "score_contradicts_logs"
    assert read(made.bound[2]) == [(3, 2, 0)]
