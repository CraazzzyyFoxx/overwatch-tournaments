"""Scores of the maps whose match log carries no result.

The Workshop log writes ``match_end`` and ``round_end`` of a Push (and Clash)
map as 0:0 whoever won, and nothing else in the log names the winner. So the
log is never trusted for these modes: the score comes from the accepted result
of the game the log is bound to, or -- when there is none -- by exclusion from the
completed series score and the other maps' logged results. Anything that cannot
be decided exactly stays 0:0; nothing is guessed.

Both sides speak participations (``encounter_team_id``): a game's accepted
numbers are ``encounter.game_team.score``, the series total is
``encounter.team.score``, and an observation names the participation of each side
it lists. The answer retains the log's own orientation.

Exclusion is a two-sided argument ("the wins left over must land somewhere"),
so an encounter that does not seat exactly two participations decides nothing.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

__all__ = (
    "OBJECTIVELESS_GAMEMODES",
    "AcceptedGame",
    "LoggedMap",
    "Series",
    "resolve_scores",
)

#: Gamemode slugs whose log ``match_end`` is always 0:0.
OBJECTIVELESS_GAMEMODES = frozenset({"push", "clash"})

UNKNOWN = (0, 0)


@dataclass(frozen=True)
class Series:
    """One encounter, as its active participations."""

    #: Decided, and by wins: only then do ``scores`` say who won the maps left over.
    completed: bool
    #: ``encounter.team.score`` per participation -- wins, under the ``wins`` preset.
    scores: Mapping[int, float]


@dataclass(frozen=True)
class LoggedMap:
    """One observed match; scores retain the log's own orientation."""

    match_id: int
    #: The ``encounter.game`` the observation is bound to.
    game_id: int
    #: The participation the log lists first.
    home_seat_id: int
    home_score: int
    away_score: int
    objectiveless: bool
    #: Its game was played and then annulled: no win of the series is its.
    annulled: bool = False


@dataclass(frozen=True)
class AcceptedGame:
    """A confirmed ``encounter.game``, as its ``game_team`` rows."""

    game_id: int
    #: ``encounter.game_team.score`` per participation. A seat with no number
    #: entered leaves the game undecided.
    scores: Mapping[int, int | None]


def resolve_scores(
    series: Series, maps: Sequence[LoggedMap], games: Sequence[AcceptedGame]
) -> dict[int, tuple[int, int]]:
    """``match_id -> (home, away)`` in the match's orientation, for every
    objectiveless map; ``(0, 0)`` where the result cannot be decided."""
    objectiveless = {m.match_id: UNKNOWN for m in maps if m.objectiveless}
    if len(series.scores) != 2:
        return objectiveless
    first, second = sorted(series.scores)

    def orient(m: LoggedMap, score: tuple[int, int]) -> tuple[int, int]:
        return score if m.home_seat_id == first else (score[1], score[0])

    accepted: dict[int, tuple[int, int]] = {}
    for game in games:
        ours, theirs = game.scores.get(first), game.scores.get(second)
        if ours is None or theirs is None:
            continue
        accepted[game.game_id] = (ours, theirs)

    resolved: dict[int, tuple[int, int]] = {}
    unknown: list[LoggedMap] = []
    for m in maps:
        if not m.objectiveless:
            continue
        if m.game_id in accepted:
            resolved[m.match_id] = orient(m, accepted[m.game_id])
        elif not m.annulled:
            unknown.append(m)

    # The accepted games take their wins first, logged or not; the logs no game names (a series reported whole) share
    # what is left. A game accepted without a winner and without a log may hold any of it.
    undecided = {game.game_id for game in games} - {key for key, (ours, theirs) in accepted.items() if ours != theirs}
    if unknown and series.completed and undecided <= {m.game_id for m in maps}:
        # Encounter-oriented scores of every map whose result is known.
        known = [
            *accepted.values(),
            *(
                orient(m, (m.home_score, m.away_score))
                for m in maps
                if m.game_id not in accepted and not m.objectiveless and not m.annulled
            ),
        ]
        winners = _by_exclusion(
            (series.scores[first], series.scores[second]),
            known,
            len(unknown),
        )
        if winners is not None:
            for m in unknown:
                resolved[m.match_id] = orient(m, winners)

    return {match_id: resolved.get(match_id, UNKNOWN) for match_id in objectiveless}


def _by_exclusion(
    series_scores: tuple[float, float],
    known: Sequence[tuple[int, int]],
    unknown: int,
) -> tuple[int, int] | None:
    """The one score every unknown map must have, or ``None`` if it is not forced."""
    first_left = series_scores[0] - sum(1 for first, second in known if first > second)
    second_left = series_scores[1] - sum(1 for first, second in known if second > first)
    # Wins left over must account for every unknown map exactly: fewer means a
    # draw somewhere (or a missing log), more means a log is missing.
    if first_left < 0 or second_left < 0 or first_left + second_left != unknown:
        return None
    # Both sides still owed wins over several maps: which map is whose is open.
    if first_left and second_left:
        return None
    return (1, 0) if first_left else (0, 1)
