"""The moment rule (``src.domain.moments``): four or more different enemies of one round within 12 seconds."""

from __future__ import annotations

from src.domain.moments import Kill, find_moments

HOME, AWAY = 10, 20


def kills(*feed: tuple[float, int], match: int = 1, segment: int = 1, player: int = 1, enemy: int = AWAY) -> list[Kill]:
    """``(time, victim)`` kills of one ``HOME`` player."""
    return [Kill(match, segment, t, player, HOME, victim, enemy, 7) for t, victim in feed]


def found(feed: list[Kill]) -> list[tuple[int, float, float]]:
    return [(moment.kills, moment.t, moment.duration_s) for moment in find_moments(feed)]


def test_the_window_is_twelve_seconds_inclusive() -> None:
    # 354.67 - 342.67 is 12.000000000000057 in floats.
    assert found(kills((342.67, 1), (345, 2), (350, 3), (354.67, 4))) == [(4, 342.67, 12.0)]
    assert found(kills((342.67, 1), (345, 2), (350, 3), (354.77, 4))) == []


def test_a_repeated_victim_counts_once() -> None:
    assert found(kills((0, 1), (1, 2), (2, 3), (3, 1))) == []
    # The window that starts at the second kill of victim 1 is the shorter one.
    assert found(kills((0, 1), (1, 1), (2, 2), (3, 3), (4, 4))) == [(4, 1, 3)]


def test_a_run_does_not_cross_rounds() -> None:
    assert found(kills((0, 1), (1, 2)) + kills((2, 3), (3, 4), segment=2)) == []


def test_a_five_kill_run_is_one_moment() -> None:
    assert found(kills((0, 1), (2, 2), (4, 3), (6, 4), (8, 5))) == [(5, 0, 8)]
    # Longer than the window: its best part, not every part.
    assert found(kills((0, 1), (5, 2), (8, 3), (10, 4), (13, 5))) == [(4, 5, 8)]


def test_separate_bursts_of_a_round_are_separate_moments() -> None:
    early = kills((0, 1), (1, 2), (2, 3), (3, 4))
    late = kills((60, 1), (61, 2), (62, 3), (64, 4))
    assert found(early + late) == [(4, 0, 3), (4, 60, 4)]


def test_only_kills_of_one_enemy_team_count() -> None:
    assert found(kills((0, 1), (1, 2), (2, 3)) + kills((3, 4), enemy=HOME)) == []
    assert found(kills((0, 1), (1, 2), (2, 3)) + kills((3, 4), enemy=30)) == []


def test_more_kills_then_shorter_then_match_and_time_lead() -> None:
    four = [(0, 1), (1, 2), (2, 3), (3, 4)]
    feed = [
        *kills(*four, match=3),
        *kills(*four, match=2),
        *kills(*[(t + 50, victim) for t, victim in four], match=2),
        *kills((0, 1), (1, 2), (2, 3), (2.5, 4), match=5),
        *kills((0, 1), (3, 2), (6, 3), (9, 4), (12, 5), match=9),
    ]
    assert [(m.match_id, m.t) for m in find_moments(feed)] == [(9, 0), (5, 0), (2, 0), (2, 50), (3, 0)]
