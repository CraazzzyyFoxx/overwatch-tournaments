"""The season rule (``src.domain.season``): points for places and the best six tournaments."""

from __future__ import annotations

import pytest

from src.domain.season import SeasonResult, points, season_table


def result(player: int, tournament: int, placement: int, field_size: int = 10) -> SeasonResult:
    return SeasonResult(player, f"p{player}", tournament, f"T{tournament}", f"t{tournament}", placement, field_size)


@pytest.mark.parametrize(
    ("placement", "expected"),
    [(1, 100), (2, 70), (3, 50), (4, 40), (5, 25), (8, 25), (9, 10), (16, 10), (17, 5), (90, 5)],
)
def test_points_of_a_place(placement: int, expected: int) -> None:
    assert points(placement, 10) == expected


@pytest.mark.parametrize(("field_size", "expected"), [(9, 13), (10, 25), (19, 25), (20, 38)])
def test_the_field_scales_the_points_and_a_half_rounds_up(field_size: int, expected: int) -> None:
    assert points(5, field_size) == expected


def test_only_the_best_six_tournaments_make_the_sum() -> None:
    places = [5, 1, 9, 2, 3, 4, 17]
    (player,) = season_table(result(1, tournament, place) for tournament, place in enumerate(places, 1))
    assert [(entry.tournament_id, entry.points) for entry in player.counted] == [
        (2, 100),
        (4, 70),
        (5, 50),
        (6, 40),
        (1, 25),
        (3, 10),
    ]
    assert (player.points, player.tournaments, player.titles, player.podiums) == (295, 7, 1, 3)


def test_equal_points_share_a_rank_ordered_by_titles_podiums_and_id() -> None:
    table = season_table(
        [
            result(9, 1, 1, 20),  # 150
            result(8, 1, 1),  # 100
            result(8, 2, 5),  # +25
            result(5, 3, 3),  # 50, a podium
            result(4, 3, 1, 9),  # 50, a title
            result(3, 3, 5),  # 25 + 25: neither
            result(3, 4, 5),
            result(2, 5, 17),
        ]
    )
    assert [(row.rank, row.id, row.points) for row in table] == [
        (1, 9, 150),
        (2, 8, 125),
        (3, 4, 50),
        (3, 5, 50),
        (3, 3, 50),
        (6, 2, 5),
    ]
