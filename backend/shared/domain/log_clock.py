"""The clock an Overwatch Workshop log carries: its file name, on the wall clock of the host PC."""

from __future__ import annotations

import re
from datetime import UTC, datetime

__all__ = ("UTC_OFFSET_HOURS", "log_clock")

_LOG_CLOCK = re.compile(r"Log-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})")
#: UTC-12 .. UTC+14: the whole-hour offsets a host PC's clock may have.
UTC_OFFSET_HOURS = range(-12, 15)


def log_clock(filename: str | None) -> datetime | None:
    """The host's wall clock at the log's start, carried as if it were UTC until an offset is chosen."""
    found = _LOG_CLOCK.search(filename or "")
    if found is None:
        return None
    try:
        return datetime(*(int(part) for part in found.groups()), tzinfo=UTC)
    except ValueError:
        return None
