"""When a Workshop log ended, against when captains confirmed a map.

The log's clock is the uploader PC's local one (``shared.domain.log_clock``) and names no zone. Captains report a map
minutes after it ends, so for a log's own game ``confirmed_at - local end`` is ``lag - offset``: a whole-hour offset
plus a small lag. An offset seen on the uploader's bound logs is therefore evidence for the next one.
"""

from __future__ import annotations

from collections.abc import Mapping, Set
from datetime import datetime, timedelta

from shared.domain.log_clock import UTC_OFFSET_HOURS, log_clock

__all__ = (
    "confirmation_window",
    "confirmed_in_time",
    "log_end",
    "pick_by_time",
    "played_next_to",
    "refuted_by_time",
    "same_play",
    "uploader_offset",
)

#: How long after the map's end its result is confirmed; below zero when the PC's clock runs ahead.
_LAG_FROM, _LAG_TO = timedelta(minutes=-2), timedelta(minutes=15)
#: With the PC's offset unknown: how far its clock may be wrong, and how late a result may still be confirmed.
_CLOCK_SLACK, _LATEST_CONFIRMATION = timedelta(minutes=15), timedelta(hours=48)
#: Two PCs' logs of one play: how far their clocks (whole hours aside) and the durations they counted may differ.
_SAME_START, _SAME_DURATION_S = timedelta(minutes=5), 60
#: The longest pause between two maps of one series.
_MAP_BREAK = timedelta(minutes=30)


def log_end(filename: str | None, duration_s: float | None) -> datetime | None:
    """The map's end on the uploader PC's wall clock, carried as if it were UTC."""
    start = log_clock(filename)
    return None if start is None or duration_s is None else start + timedelta(seconds=duration_s)


def uploader_offset(ended: datetime, confirmed_at: datetime) -> int | None:
    """The PC's UTC offset in whole hours that makes ``confirmed_at`` follow the map's end, if one does."""
    gap = confirmed_at - ended
    return next((h for h in UTC_OFFSET_HOURS if _LAG_FROM <= gap + timedelta(hours=h) <= _LAG_TO), None)


def confirmed_in_time(ended: datetime | None, confirmed_at: datetime | None, offsets: Set[int]) -> bool:
    """Whether the result was confirmed right after the map ended, under one of the uploader's known offsets."""
    return ended is not None and confirmed_at is not None and uploader_offset(ended, confirmed_at) in offsets


def confirmation_window(ended: datetime) -> tuple[datetime, datetime]:
    """When the result of a map that ended then can have been confirmed, whatever UTC offset the log's PC has."""
    earliest = ended - timedelta(hours=UTC_OFFSET_HOURS[-1])
    latest = ended - timedelta(hours=UTC_OFFSET_HOURS[0])
    return earliest - _CLOCK_SLACK, latest + _LATEST_CONFIRMATION


def refuted_by_time(ended: datetime | None, confirmed_at: datetime | None) -> bool:
    """Whether the log cannot be of a game confirmed then, whatever UTC offset its PC has: the map would end after its
    own result, or days before it. A log without a clock, or a game without a confirmation, is never refuted."""
    if ended is None or confirmed_at is None:
        return False
    earliest, latest = confirmation_window(ended)
    return not earliest <= confirmed_at <= latest


def same_play(
    started: datetime | None, duration_s: float | None, other_started: datetime | None, other_duration_s: float | None
) -> bool:
    """Whether two logs may be of one play of a map. PCs differ by whole hours, never by more than the zones do, so the
    minutes are compared; what either log does not know differs in nothing."""
    if None not in (duration_s, other_duration_s) and abs(duration_s - other_duration_s) > _SAME_DURATION_S:
        return False
    if started is None or other_started is None:
        return True
    gap = abs(started - other_started)
    apart = gap % timedelta(hours=1)
    zones = timedelta(hours=UTC_OFFSET_HOURS[-1] - UTC_OFFSET_HOURS[0])
    return gap <= zones + _SAME_START and min(apart, timedelta(hours=1) - apart) <= _SAME_START


def played_next_to(
    started: datetime, duration_s: float, other_started: datetime | None, other_duration_s: float | None
) -> bool:
    """Whether one of two logs of the same uploader began within a map break of the other's end."""
    if other_started is None or other_duration_s is None:
        return False
    after = started - other_started - timedelta(seconds=other_duration_s)
    before = other_started - started - timedelta(seconds=duration_s)
    return any(timedelta(0) <= pause <= _MAP_BREAK for pause in (after, before))


def pick_by_time(ended: datetime | None, confirmed: Mapping[int, datetime | None], offsets: Set[int]) -> int | None:
    """The one of several games (id -> its confirmation) the log can belong to. In doubt, none: a wrong binding puts
    foreign statistics into profiles, and a game without a confirmation could still be the right one."""
    if None in confirmed.values():
        return None
    in_time = [game_id for game_id, at in confirmed.items() if confirmed_in_time(ended, at, offsets)]
    return in_time[0] if len(in_time) == 1 else None
