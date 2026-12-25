"""Which matches a broadcast contains, and how far into its recording each one starts.

Pure: no session, no I/O. The reader (``src.services.chronology``) loads the facts; this module decides.

A map's start, first source that answers:

1. the log's own start (``played_at``), unless it is the decoder's fallback — the upload time of a log that carried
   no usable timestamp (``played_at == uploaded_at``);
2. the log's file name: Overwatch's game client names its Workshop logs ``Log-YYYY-MM-DD-HH-MM-SS.txt`` on the host
   PC's local clock. That clock's UTC offset is unknown and differs per host, so it is chosen from server-side
   events: the map starts right after the pre-game room finished the bans of its round, and ends before its result
   was reported, the series confirmed or the log uploaded;
3. no usable log: the moment the pre-game room finished the bans of the map's round — a little before the map
   actually starts, which is the safe side for a viewer.

A Workshop log also says how long after its start each round's play began (``rounds``), so its chapter starts at the
first round's play instead of the lobby, and a match time of any round has its second of the VOD. The log stands still
while the game is paused and keeps no trace of it: a moment is never earlier than its second, and may be up to
``pause_s`` later.

An encounter with no map timed that way gets one series chapter: the pre-game phase's start (the room opening, else
the last team confirming it is ready), else the organizer's start. Its end is the organizer's end, else the result
confirmation. ``scheduled_at`` is never used: it says when a match was planned, not when anybody played.

The broadcast covers ``[started_at - delay, last_seen_at - delay]`` of match time: a stream on a delay shows a moment
``delay`` seconds after it happened, so the content window is the stream window shifted back by it.

The tournament's own broadcast shows one match at a time, so ``broadcast_chapters`` cuts it by when the caster had the
match on air: a map played while another match was on air is not on the recording.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from shared.repository.stream_session import ON_AIR_LIMIT
from src.schemas.cast import KILL_PAUSE_SECONDS

__all__ = (
    "Chapter",
    "EncounterTiming",
    "LoggedMap",
    "Moment",
    "OnAir",
    "PlayedGame",
    "RoundOffset",
    "broadcast_chapters",
    "chapters",
)

_LOG_CLOCK = re.compile(r"Log-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})")
#: UTC-12 .. UTC+14 in whole hours. ponytail: a :30/:45 zone (India, Nepal) lands its remainder off; try quarter
#: hours only against a round's end, the one anchor tight enough to tell them apart.
_UTC_OFFSETS = tuple(timedelta(hours=hours) for hours in range(-12, 15))
#: How far a host PC's clock may run ahead of the server's and its map still count as ended before an anchor.
_CLOCK_SKEW = timedelta(minutes=5)
#: A Workshop log is named as the map starts loading and its clock starts when it has: 17 to 24 s on six maps
#: checked against a VOD. The least of them, so that a moment is never missed.
_LOADING = timedelta(seconds=17)
#: Captains usually report a map about this long after it ends; the rest of the wait was a pause. Below the first
#: bound it is only a slow report, above the second it says nothing.
_REPORTING_S = 25
_PAUSED_FROM_S, _PAUSED_TO_S = 65, 300


@dataclass(frozen=True, slots=True)
class LoggedMap:
    """One parsed log of the encounter."""

    #: The series position (``encounter.game``) the log is bound to; ``None`` for an unbound log.
    position: int | None
    map_name: str | None
    #: The decoder's start: the upload time when the log carried no usable timestamp.
    played_at: datetime | None
    duration_s: float | None
    #: When the log was handed over (its ingest job's creation); ``None`` once the job is gone.
    uploaded_at: datetime | None
    filename: str | None
    #: Round -> seconds from the log's start to where its match time would read zero; empty when the log has no clock.
    round_clocks: Mapping[int, float] = field(default_factory=dict)
    match_id: int | None = None


@dataclass(frozen=True, slots=True)
class PlayedGame:
    """One position of the series as the tournament decided it."""

    position: int
    map_name: str | None
    #: When its result was accepted (the captains' reports, or an admin): after the map ended.
    confirmed_at: datetime | None


@dataclass(frozen=True, slots=True)
class EncounterTiming:
    encounter_id: int
    name: str
    #: The organizer's own start and end of the series.
    started_at: datetime | None
    ended_at: datetime | None
    #: The series result's confirmation.
    confirmed_at: datetime | None = None
    #: The pre-game room's opening, and the last team confirming it is ready.
    room_opened_at: datetime | None = None
    last_ready_at: datetime | None = None
    maps: tuple[LoggedMap, ...] = ()
    games: tuple[PlayedGame, ...] = ()
    #: When the pre-game room finished each round's bans, keyed by round — a round is a series position.
    round_ends: Mapping[int, datetime] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class RoundOffset:
    round: int
    #: The VOD second at which the round's match time would read zero; below zero when that was before the broadcast.
    offset_s: int


@dataclass(frozen=True, slots=True)
class OnAir:
    """One stretch the caster had the encounter on air."""

    started_at: datetime
    #: ``None`` while it is still on air.
    ended_at: datetime | None

    def until(self, latest: datetime) -> datetime:
        """When it went off air, or ``latest`` if that comes first."""
        return min(self.ended_at or latest, latest, self.started_at + ON_AIR_LIMIT)


@dataclass(frozen=True, slots=True)
class Moment:
    at: datetime
    #: Of a kill streak; ``None`` for a moment the caster marked himself.
    player: str | None
    kills: int | None


@dataclass(frozen=True, slots=True)
class Chapter:
    encounter_id: int
    encounter_name: str
    kind: Literal["map", "series", "air", "moment"]
    #: Seconds into the VOD, delay applied; 0 for a match already running when the stream began.
    offset_s: int
    map_position: int | None = None
    map_name: str | None = None
    #: The logged match the chapter was timed by; ``None`` for a map without a log and for a whole series.
    match_id: int | None = None
    rounds: tuple[RoundOffset, ...] = ()
    #: How much later than its second a moment may be, when the game seems to have been paused.
    pause_s: int | None = None
    player: str | None = None
    kills: int | None = None


@dataclass(frozen=True, slots=True)
class _MapWindow:
    position: int | None
    map_name: str | None
    start: datetime
    end: datetime
    match_id: int | None = None
    #: Round -> when its match time would have read zero.
    rounds: Mapping[int, datetime] = field(default_factory=dict)
    pause_s: int | None = None


def _log_clock(filename: str | None) -> datetime | None:
    """The host's wall clock at the log's start, carried as if it were UTC until an offset is chosen."""
    found = _LOG_CLOCK.search(filename or "")
    if found is None:
        return None
    try:
        return datetime(*(int(part) for part in found.groups()), tzinfo=UTC)
    except ValueError:
        return None


def _from_log_clock(
    clock: datetime, duration: timedelta, *, round_end: datetime | None, reported: datetime | None
) -> datetime | None:
    """The map's UTC start under the host offset the server-side events agree with.

    With the round's end, the start nearest to it: the map follows its bans within a minute or two. Otherwise the
    latest start whose map still ended before ``reported`` (the earliest event known to come after it).
    """
    starts = [clock - offset for offset in _UTC_OFFSETS]
    if round_end is not None:
        return min(starts, key=lambda start: abs(start - round_end))
    if reported is not None:
        return max((start for start in starts if start + duration <= reported + _CLOCK_SKEW), default=None)
    return None


def _window(log: LoggedMap, start: datetime, duration: timedelta, game: PlayedGame | None) -> _MapWindow:
    if not log.round_clocks:
        return _MapWindow(log.position, log.map_name, start, start + duration, log.match_id)
    rounds = {number: start + _LOADING + timedelta(seconds=clock) for number, clock in sorted(log.round_clocks.items())}
    end = rounds[max(rounds)] + duration
    waited = (game.confirmed_at - end).total_seconds() if game and game.confirmed_at else 0
    return _MapWindow(
        log.position,
        log.map_name,
        rounds[min(rounds)],
        end,
        log.match_id,
        rounds,
        int(waited) - _REPORTING_S if _PAUSED_FROM_S <= waited <= _PAUSED_TO_S else None,
    )


def _map_windows(encounter: EncounterTiming) -> list[_MapWindow]:
    games = {game.position: game for game in encounter.games}
    windows: list[_MapWindow] = []
    for log in encounter.maps:
        duration = timedelta(seconds=log.duration_s or 0)
        if log.played_at is not None and log.played_at != log.uploaded_at:
            start: datetime | None = log.played_at
        elif (clock := _log_clock(log.filename)) is not None:
            game = games.get(log.position) if log.position is not None else None
            after = [game.confirmed_at if game else None, log.uploaded_at, encounter.confirmed_at]
            start = _from_log_clock(
                clock,
                duration,
                round_end=encounter.round_ends.get(log.position) if log.position is not None else None,
                reported=min((moment for moment in after if moment is not None), default=None),
            )
        else:
            start = None
        if start is not None:
            game = games.get(log.position) if log.position is not None else None
            windows.append(_window(log, start, duration, game))

    timed = {window.position for window in windows}
    for game in encounter.games:
        start = encounter.round_ends.get(game.position)
        if start is not None and game.position not in timed:
            windows.append(_MapWindow(game.position, game.map_name, start, max(start, game.confirmed_at or start)))
    return windows


def chapters(
    encounters: Iterable[EncounterTiming],
    *,
    started_at: datetime,
    last_seen_at: datetime,
    delay_s: int,
) -> list[Chapter]:
    """The chapters of one broadcast, sorted by ``(offset_s, encounter_id, map_position nulls last)``.

    A map is in when it overlaps the content window. A series with an end is in on the same overlap; one with no
    end yet is in only when it started inside the window — an open series that began before the stream is not
    evidence the stream shows any of it.
    """
    window_start = started_at - timedelta(seconds=delay_s)
    window_end = last_seen_at - timedelta(seconds=delay_s)

    def seconds(moment: datetime) -> int:
        return int((moment - window_start).total_seconds())

    def chapter(encounter: EncounterTiming, start: datetime, game: _MapWindow | None) -> Chapter:
        return Chapter(
            encounter_id=encounter.encounter_id,
            encounter_name=encounter.name,
            kind="map" if game is not None else "series",
            map_position=game.position if game is not None else None,
            map_name=game.map_name if game is not None else None,
            offset_s=max(0, seconds(start)),
            match_id=game.match_id if game else None,
            rounds=tuple(RoundOffset(number, seconds(zero)) for number, zero in game.rounds.items()) if game else (),
            pause_s=game.pause_s if game else None,
        )

    found: list[Chapter] = []
    for encounter in encounters:
        if windows := _map_windows(encounter):
            for window in windows:
                if window.start <= window_end and window.end >= window_start:
                    found.append(chapter(encounter, window.start, window))
            continue
        start = encounter.room_opened_at or encounter.last_ready_at or encounter.started_at
        if start is None:
            continue
        end = encounter.ended_at or encounter.confirmed_at
        if end is not None:
            included = start <= window_end and end >= window_start
        else:
            included = window_start <= start <= window_end
        if included:
            found.append(chapter(encounter, start, None))

    found.sort(key=lambda c: (c.offset_s, c.encounter_id, c.map_position is None, c.map_position or 0))
    return found


def broadcast_chapters(
    encounter: EncounterTiming,
    *,
    on_air: Iterable[OnAir],
    moments: Sequence[Moment],
    started_at: datetime,
    last_seen_at: datetime,
) -> list[Chapter]:
    """One encounter's chapters in the tournament's own recording, in order of time; none when it was never on air there.

    Every stretch on air is a chapter. A map is listed once, where the viewer first sees it: its start, or the moment
    the caster switched to a match already running. A moment is listed only when it was seen; a kill streak that was
    running by then is seen from there on.
    """

    def chapter(kind: Literal["map", "air", "moment"], at: datetime, **details: Any) -> Chapter:
        return Chapter(
            encounter_id=encounter.encounter_id,
            encounter_name=encounter.name,
            kind=kind,
            offset_s=int((at - started_at).total_seconds()),
            **details,
        )

    found: list[Chapter] = []
    shown: list[tuple[datetime, datetime]] = []
    unseen = sorted(_map_windows(encounter), key=lambda window: window.start)
    for stretch in sorted(on_air, key=lambda stretch: stretch.started_at):
        start = max(stretch.started_at, started_at)
        end = stretch.until(last_seen_at)
        if start > end:
            continue
        shown.append((start, end))
        found.append(chapter("air", start))
        seen = [window for window in unseen if window.start <= end and window.end >= start]
        unseen = [window for window in unseen if window not in seen]
        found += [
            chapter("map", max(window.start, start), map_position=window.position, map_name=window.map_name)
            for window in seen
        ]
    for moment in moments:
        # How long before its last kill a streak can have begun; the caster's own moment is one second.
        running = timedelta(seconds=KILL_PAUSE_SECONDS * ((moment.kills or 1) - 1))
        seen_at = next((max(moment.at, start) for start, end in shown if start - running <= moment.at <= end), None)
        if seen_at is not None:
            found.append(chapter("moment", seen_at, player=moment.player, kills=moment.kills))
    # Stable: in the same second the match goes on air first, then its map, then the moment.
    found.sort(key=lambda c: c.offset_s)
    return found
