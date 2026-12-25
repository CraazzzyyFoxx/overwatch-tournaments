"""The season table: points for tournament places, a player's best six tournaments of a year. Pure."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from typing import NamedTuple

__all__ = ("FIRST_SEASON", "CountedResult", "SeasonPlayer", "SeasonResult", "points", "season_table")

FIRST_SEASON = 2026
COUNTED_TOURNAMENTS = 6

#: ``(worst place, points)``, best place first; every later place earns ``_REST``.
_PLACES = ((1, 100), (2, 70), (3, 50), (4, 40), (8, 25), (16, 10))
_REST = 5


class SeasonResult(NamedTuple):
    """One player's final place in one tournament."""

    player_id: int
    player_name: str
    tournament_id: int
    tournament_name: str
    tournament_slug: str
    placement: int
    field_size: int


@dataclass(frozen=True, slots=True)
class CountedResult:
    tournament_id: int
    tournament_name: str
    tournament_slug: str
    placement: int
    field_size: int
    points: int


@dataclass(frozen=True, slots=True)
class SeasonPlayer:
    #: Competition rank by points: 1, 2, 3, 3, 5.
    rank: int
    id: int
    name: str
    points: int
    tournaments: int
    titles: int
    podiums: int
    #: The tournaments that make the sum, best first.
    counted: tuple[CountedResult, ...]


def points(placement: int, field_size: int) -> int:
    """Points of a place: x1.5 in a field of 20 or more, x0.5 below 10, a half rounded up."""
    base = next((value for worst, value in _PLACES if placement <= worst), _REST)
    halves = 3 if field_size >= 20 else 1 if field_size < 10 else 2
    return (base * halves + 1) // 2


def season_table(results: Iterable[SeasonResult]) -> list[SeasonPlayer]:
    """Every player of one season, ranked; inside a shared rank by titles, podiums, then id."""
    by_player: dict[int, list[SeasonResult]] = {}
    for result in results:
        by_player.setdefault(result.player_id, []).append(result)

    totals = []
    for player_id, played in by_player.items():
        scored = [CountedResult(*result[2:], points=points(result.placement, result.field_size)) for result in played]
        scored.sort(key=lambda result: (-result.points, result.placement, result.tournament_id))
        counted = tuple(scored[:COUNTED_TOURNAMENTS])
        titles = sum(result.placement == 1 for result in played)
        podiums = sum(result.placement <= 3 for result in played)
        totals.append((-sum(result.points for result in counted), -titles, -podiums, player_id, counted))
    totals.sort(key=lambda total: total[:4])

    table: list[SeasonPlayer] = []
    for position, (total, titles, podiums, player_id, counted) in enumerate(totals, 1):
        table.append(
            SeasonPlayer(
                rank=table[-1].rank if table and table[-1].points == -total else position,
                id=player_id,
                name=by_player[player_id][0].player_name,
                points=-total,
                tournaments=len(by_player[player_id]),
                titles=-titles,
                podiums=-podiums,
                counted=counted,
            )
        )
    return table
