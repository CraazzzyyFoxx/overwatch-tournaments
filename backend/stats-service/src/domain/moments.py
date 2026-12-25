"""A tournament's moments: one player's burst of kills inside one round. Pure; the rows come from ``stats.event``."""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from typing import NamedTuple

__all__ = ("Kill", "Moment", "find_moments")

MIN_VICTIMS = 4
WINDOW_S = 12.0


class Kill(NamedTuple):
    match_id: int
    segment: int
    t: float
    player_id: int
    #: ``encounter.team`` seats, as the event stores them.
    team_id: int
    victim_id: int
    victim_team_id: int
    character_id: int | None


class Moment(NamedTuple):
    match_id: int
    segment: int
    #: The first kill's match time.
    t: float
    duration_s: float
    #: Distinct victims.
    kills: int
    player_id: int
    team_id: int
    opponent_team_id: int
    #: The character of the first kill.
    character_id: int | None


def _best_windows(run: list[Kill]) -> Iterator[Moment]:
    """The windows of one player's kills in a round, best first (most victims, then shortest), none sharing a kill."""
    windows: list[tuple[int, float, int, int]] = []
    for first, start in enumerate(run):
        victims: set[int] = set()
        for last in range(first, len(run)):
            # Log times carry two decimals; unrounded, an exact 12 s reads as 12.000000000000028.
            duration = round(run[last].t - start.t, 2)
            if duration > WINDOW_S:
                break
            victims.add(run[last].victim_id)
            if len(victims) >= MIN_VICTIMS:
                windows.append((-len(victims), duration, first, last))
    taken: list[tuple[int, int]] = []
    for victim_count, duration, first, last in sorted(windows):
        if all(last < taken_first or first > taken_last for taken_first, taken_last in taken):
            taken.append((first, last))
            start = run[first]
            yield Moment(
                match_id=start.match_id,
                segment=start.segment,
                t=start.t,
                duration_s=duration,
                kills=-victim_count,
                player_id=start.player_id,
                team_id=start.team_id,
                opponent_team_id=start.victim_team_id,
                character_id=start.character_id,
            )


def find_moments(kills: Iterable[Kill]) -> list[Moment]:
    """Every moment of ``kills`` (ordered by time within a round), best first: at least ``MIN_VICTIMS`` distinct
    victims of one enemy team, the first and the last kill at most ``WINDOW_S`` apart."""
    runs: dict[tuple[int, ...], list[Kill]] = {}
    for kill in kills:
        if kill.team_id != kill.victim_team_id:
            key = (kill.match_id, kill.segment, kill.player_id, kill.team_id, kill.victim_team_id)
            runs.setdefault(key, []).append(kill)
    return sorted(
        (moment for run in runs.values() for moment in _best_windows(run)),
        key=lambda moment: (-moment.kills, moment.duration_s, moment.match_id, moment.t),
    )
