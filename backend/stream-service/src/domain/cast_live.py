"""What a report of the game's log means: whose side it is about, which map of the series it is, what the plate says.

Pure: no session, no I/O. ``src.services.cast_live`` loads, checks and stores. The log names players by their BattleTag
without its number, and the PC that writes it knows neither the series nor its teams.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Collection, Iterable, Mapping
from datetime import datetime, timedelta
from typing import Any, NamedTuple

from shared.core.social import SocialProvider, normalize_social_handle
from shared.repository.cast import CastAccountRow, CastGameRow
from src.schemas.cast import CastLiveReport, LiveMatchKill, LiveMatchSide, LiveMatchState

__all__ = (
    "KILLS_BANNER_TIME",
    "LIVE_LOGS_LIMIT",
    "RosterPlayer",
    "falls_behind",
    "killer",
    "kills_banner",
    "lobby_tag",
    "log_position",
    "reported_team",
    "standing",
    "streak_key",
)

#: How long the plate of a kill streak stays on screen.
KILLS_BANNER_TIME = timedelta(seconds=8)
#: Logs of one match on air that are remembered: more than its maps, restarts included, ever need.
LIVE_LOGS_LIMIT = 20


class RosterPlayer(NamedTuple):
    team_id: int
    user_id: int
    #: As the site shows him.
    name: str
    #: As he is entered in the tournament.
    entered_as: str
    accounts: list[CastAccountRow]
    #: A substitute plays instead of him.
    replaced: bool

    def answers_to(self, bare: str) -> bool:
        return any(_bare(name) == bare for name in (self.name, self.entered_as, *(a.username for a in self.accounts)))


def _bare(name: str) -> str:
    return normalize_social_handle(SocialProvider.BATTLENET, name).split("#", 1)[0]


def lobby_tag(accounts: Iterable[CastAccountRow]) -> str | None:
    """Whom to invite: the primary account, else a verified one; ``accounts`` come in that order."""
    return next((a.username for a in accounts if "#" in a.username and (a.is_primary or a.is_verified)), None)


def reported_team(names: Collection[str], opponents: Collection[str], roster: Collection[RosterPlayer]) -> int | None:
    """The team of ``names``; ``None`` unless the two sides are the two teams of the match.

    A team that warms up against itself and one that plays strangers write logs too.
    """
    team_id, other = _team_of(names, roster), _team_of(opponents, roster)
    return None if other is None or other == team_id else team_id


def _team_of(names: Collection[str], roster: Collection[RosterPlayer]) -> int | None:
    """The team that has strictly more of these players, and at least two of them unless the side is one player."""
    found = Counter(
        team_id
        for bare in {_bare(name) for name in names} - {""}
        for team_id in {player.team_id for player in roster if player.answers_to(bare)}
    ).most_common(2)
    if not found or found[0][1] < min(2, len(names)) or (len(found) == 2 and found[0][1] == found[1][1]):
        return None
    return found[0][0]


def killer(name: str, team_id: int, roster: Iterable[RosterPlayer]) -> RosterPlayer | None:
    """The one player of the team who answers to the log's name; ``None`` when none or several do."""
    bare = _bare(name)
    known = [player for player in roster if player.team_id == team_id and player.answers_to(bare)]
    return known[0] if len(known) == 1 else None


def standing(report: CastLiveReport, team_id: int, other_id: int, roster: Collection[RosterPlayer]) -> LiveMatchState:
    """The state with the names the site shows. A name nobody on the rosters answers to comes from a client: left out."""
    state = report.state
    assert state is not None  # the caller has a report of this kind
    sides = dict.fromkeys(report.opponents, other_id) | dict.fromkeys(report.team, team_id)
    names = {name: player.name for name, side in sides.items() if (player := killer(name, side, roster))}
    return LiveMatchState(
        map=report.map,
        time=state.time,
        round=state.round,
        finished=state.finished,
        sides=[
            LiveMatchSide(
                team_id=side,
                score=score,
                kills=kills,
                ready=[names[name] for name in state.ready if name in names and sides[name] == side],
            )
            for side, score, kills in zip((team_id, other_id), state.score, state.kills, strict=True)
        ],
        feed=[
            LiveMatchKill(at=kill.at, team_id=sides[kill.player], player=names[kill.player], victim=names[kill.victim])
            for kill in state.feed
            if kill.player in names and kill.victim in names
        ],
    )


def falls_behind(state: LiveMatchState, last: LiveMatchState) -> bool:
    """Whether ``state`` is from before ``last``: earlier on the same map, or the end of another one.

    Match time stands still between rounds.
    """

    def reached(of: LiveMatchState) -> tuple[float, bool, int, int]:
        return of.time, of.finished, sum(side.score for side in of.sides), sum(side.kills for side in of.sides)

    return reached(state) < reached(last) if state.map == last.map else state.finished


def streak_key(log: str, player: RosterPlayer, at: float) -> str:
    """Which streak it is: the player's in that log that began at ``at`` seconds of match time."""
    return f"{log}/{player.user_id}/{at}"


def log_position(
    log: str,
    *,
    map_ids: Collection[int],
    games: Collection[CastGameRow],
    best_of: int,
    marks: Mapping[str, int],
    live_logs: Mapping[str, int],
) -> int | None:
    """Which map of the series this log is; ``None`` when it is none of them or every map is already decided.

    By the map's name, else by the order: the first map nobody has decided. A map the caster marked before its log was
    heard of is that log's: he was faster.
    """
    if log in live_logs:
        return live_logs[log]
    if len(live_logs) >= LIVE_LOGS_LIMIT:
        return None
    followed = set(live_logs.values())
    official = {game.position for game in games if game.confirmed}
    named = [game.position for game in games if game.map_id in map_ids]
    if named:
        # A map may come twice in a series; the second log is the second time.
        return min(named, key=lambda position: (position in followed, position in official, position))
    marked = {int(position) for position in marks}
    last = max(marked - official, default=None)
    if last is not None and last not in followed:
        position = last
    else:
        count = max(best_of, *(game.position for game in games), 0)
        position = next((position for position in range(1, count + 1) if position not in official | marked), None)
    # The log names a map of the catalog, and here another one is played.
    if map_ids and any(game.position == position and game.map_id is not None for game in games):
        return None
    return position


def kills_banner(
    revision: int,
    *,
    title: str,
    kills: int,
    seconds: float,
    team_id: int,
    character_id: int | None,
    now: datetime,
) -> dict[str, Any]:
    """The plate as ``cast_state`` keeps it."""
    return {
        "id": revision,
        "title": title,
        "detail": None,
        "kills": kills,
        "seconds": seconds,
        "team_id": team_id,
        "character_id": character_id,
        "until": (now + KILLS_BANNER_TIME).isoformat(),
    }
