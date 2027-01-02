"""The one tournament chronology: start, then end, then id; and the one play date of a series (``played_at_*``).

Ids follow creation, not play, so the id alone never orders tournaments in time. The key is never NULL
(`created_at` is NOT NULL), so callers never add `NULLS LAST`. Descending is
`*(c.desc() for c in tournament_chrono_key())`.
"""

from datetime import UTC, date, datetime, timedelta
from typing import Protocol

import sqlalchemy as sa
from sqlalchemy.orm import InstrumentedAttribute

from shared.core import enums
from shared.models.encounter.encounter import Encounter
from shared.models.stats.match import StatsMatch
from shared.models.tournament.tournament import Tournament

__all__ = (
    "ChronoKey",
    "ChronoRow",
    "chrono_days",
    "chrono_sort_key",
    "last_maps",
    "played_at_expr",
    "played_at_order",
    "tournament_chrono_key",
)

# A decided series' own clock is trusted only near its tournament's dates: imported history carries the import's
# time in ``confirmed_at`` (a 2019 event "confirmed" in 2025), and a late confirmation lands a day or two after.
_PLAYED_EARLY_GRACE = timedelta(days=1)
_PLAYED_LATE_GRACE = timedelta(days=3)

type ChronoKey = tuple[datetime, datetime, int]


class ChronoRow(Protocol):
    """Read-only so a frozen `sa.Row` and a `SimpleNamespace` both satisfy it."""

    @property
    def id(self) -> int: ...
    @property
    def start_date(self) -> datetime | None: ...
    @property
    def end_date(self) -> datetime | None: ...
    @property
    def created_at(self) -> datetime: ...


def tournament_chrono_key() -> tuple[
    sa.ColumnElement[datetime], sa.ColumnElement[datetime], InstrumentedAttribute[int]
]:
    return (
        sa.func.coalesce(Tournament.start_date, Tournament.created_at),
        sa.func.coalesce(Tournament.end_date, Tournament.start_date, Tournament.created_at),
        Tournament.id,
    )


def chrono_sort_key(row: ChronoRow) -> ChronoKey:
    """Python mirror of `tournament_chrono_key()`."""
    start = row.start_date or row.created_at
    return (start, row.end_date or start, row.id)


def chrono_days(row: ChronoRow) -> tuple[date, date | None]:
    """The tournament's first and last day (UTC); ``None``: it has no end date. One is over before another starts when its
    last day is before the other's first: an end date is often the midnight its last day begins with."""
    start, end, _ = chrono_sort_key(row)
    last = None if row.end_date is None else max(start, end).astimezone(UTC).date()
    return start.astimezone(UTC).date(), last


def last_maps() -> sa.Subquery:
    """``last_map`` of each ``encounter_id`` with a dated parsed map: what the ``played_at_*`` below take."""
    return (
        sa.select(StatsMatch.encounter_id, sa.func.max(StatsMatch.played_at).label("last_map"))
        .group_by(StatsMatch.encounter_id)
        .subquery("last_maps")
    )


def played_at_expr(last_map: sa.ColumnElement[datetime | None]) -> sa.ColumnElement[datetime | None]:
    """When a decided series was played, or NULL when nothing trustworthy says. Needs ``Encounter`` and its
    ``Tournament`` in the query.

    The first of: the hand-set end, the last parsed map or the result confirmation (whichever is earlier), the
    hand-set start -- kept only inside the tournament's ``[start - 1 day, end + 3 days]`` (each bound only when set).
    """
    starts = Tournament.start_date
    ends = Tournament.end_date
    # A re-uploaded log is dated by its upload, so a map never counts as later than the confirmation. ``least`` skips
    # NULLs in Postgres.
    raw = sa.func.coalesce(Encounter.ended_at, sa.func.least(last_map, Encounter.confirmed_at), Encounter.started_at)
    return sa.case(
        (
            sa.and_(
                Encounter.status == enums.EncounterStatus.COMPLETED,
                raw.isnot(None),
                sa.or_(starts.is_(None), raw >= starts - _PLAYED_EARLY_GRACE),
                sa.or_(ends.is_(None), raw <= ends + _PLAYED_LATE_GRACE),
            ),
            raw,
        ),
        else_=sa.null(),
    )


def played_at_order(last_map: sa.ColumnElement[datetime | None]) -> sa.ColumnElement[datetime]:
    """The sort key of series by play date: when it was played, else when it is due, else its tournament's dates.
    Callers break ties by the encounter id in the same direction."""
    return sa.func.coalesce(
        played_at_expr(last_map),
        Encounter.scheduled_at,
        Tournament.end_date,
        Tournament.start_date,
        Encounter.created_at,
    )
