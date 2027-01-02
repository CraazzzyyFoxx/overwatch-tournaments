"""The title chances over a tournament's series, and the series that turned it."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from itertools import pairwise

from shared.domain.title_odds import Result

__all__ = ("OddsPoint", "TurningPoint", "closed", "turning_point")


@dataclass(frozen=True, slots=True)
class OddsPoint:
    #: Team id, as JSON keeps it -> the chance to win the tournament.
    title: Mapping[str, float]
    #: What was confirmed since the point before; nothing when something else moved the chances.
    results: Sequence[Result] = ()


@dataclass(frozen=True, slots=True)
class TurningPoint:
    """The series that raised its winner's chance the most."""

    encounter_id: int
    team_id: int
    opponent_id: int
    team_score: float
    opponent_score: float
    before: float
    after: float


def closed(points: Sequence[OddsPoint], champion_id: int, results: Sequence[Result]) -> list[OddsPoint]:
    """``points`` up to the champion's certain title. ``results``: those no point counts, as the worker stops at the
    finish. Without any, the end takes the place of a change no series made."""
    title = dict.fromkeys(points[-1].title, 0.0) | {str(champion_id): 1.0}
    if points[-1].title == title:
        return [*points]
    replaces = not results and len(points) > 1 and not points[-1].results
    return [*(points[:-1] if replaces else points), OddsPoint(title, results)]


def turning_point(points: Sequence[OddsPoint]) -> TurningPoint | None:
    """Only a point with a single series says what that series did; the earlier of two equal ones. ``None`` when no
    winner's chance rose."""
    best: TurningPoint | None = None
    for before, after in pairwise(points):
        if len(after.results) != 1:
            continue
        (result,) = after.results
        winner = str(result["winner"])
        if len(result["teams"]) != 2 or winner not in before.title or winner not in after.title:
            continue
        side = result["teams"].index(result["winner"])
        turn = TurningPoint(
            encounter_id=result["encounter_id"],
            team_id=result["winner"],
            opponent_id=result["teams"][1 - side],
            team_score=result["scores"][side],
            opponent_score=result["scores"][1 - side],
            before=before.title[winner],
            after=after.title[winner],
        )
        if turn.after - turn.before > (best.after - best.before if best else 0):
            best = turn
    return best
