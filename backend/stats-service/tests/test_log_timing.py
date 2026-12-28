"""Time evidence that tells two games of the same teams on one map apart, against production numbers."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest

from src.domain.log_timing import log_end, pick_by_time, refuted_by_time, uploader_offset

#: tournament -> (log, {game's encounter: confirmed_at minus the log's local end, hours}, the encounter it belongs to)
T132 = [
    ("2026-12-27-15-41-17", {7412: -26.49, 7451: -2.93}, 7451),
    ("2026-12-27-19-44-29", {7411: -30.22, 7458: -4.89}, 7458),
    ("2026-12-27-19-52-35", {7430: -26.42, 7461: -2.95}, 7461),
    ("2026-12-27-20-01-18", {7432: -26.75, 7458: -4.93}, 7458),
    ("2026-12-27-21-02-23", {7452: -8.65, 7462: -2.94}, 7462),
    ("2026-12-27-21-16-06", {7452: -8.56, 7462: -2.94}, 7462),
]
T133 = [
    ("2026-12-19-18-05-26", {7228: -2.92, 7298: 21.76}, 7228),
    ("2026-12-19-18-20-38", {7228: -2.96, 7291: 18.15}, 7228),
    ("2026-12-20-15-23-48", {7228: -24.27, 7298: 0.41}, None),
    ("2026-12-20-16-19-43", {7292: -2.92, 7299: 1.93}, 7292),
    ("2026-12-20-17-25-00", {7289: -6.06, 7297: -2.93}, 7297),
    ("2026-12-20-19-21-06", {7289: -7.96, 7297: -4.82}, 7289),
    ("2026-12-20-23-43-46", {7228: -32.63, 7298: -7.95}, 7298),
    ("2026-12-21-02-06-28", {7292: -12.79, 7299: -7.93}, 7299),
]


@pytest.mark.parametrize(
    ("log", "gaps", "expected", "offsets"),
    [(*row, {3, 5}) for row in T132] + [(*row, {3, 8}) for row in T133],
    ids=lambda value: value if isinstance(value, str) else "",
)
def test_production_ties(log, gaps, expected, offsets):
    ended = log_end(f"Log-{log}.txt", 600)
    confirmed = {encounter: ended + timedelta(hours=gap) for encounter, gap in gaps.items()}
    assert pick_by_time(ended, confirmed, offsets) == expected
    # Without an offset known from the same uploader nothing is decided.
    assert pick_by_time(ended, confirmed, set()) is None


def test_doubt_leaves_the_tie():
    ended = datetime(2026, 12, 27, 15, tzinfo=UTC)
    right, wrong = ended + timedelta(hours=-3, minutes=5), ended + timedelta(hours=-20, minutes=30)
    assert pick_by_time(ended, {1: right, 2: wrong}, {3}) == 1
    assert pick_by_time(ended, {1: right, 2: None}, {3}) is None, "an unconfirmed game may be the right one"
    assert pick_by_time(ended, {1: right, 2: right + timedelta(hours=-5)}, {3, 8}) is None, "two PCs, two games"
    assert pick_by_time(None, {1: right, 2: wrong}, {3}) is None
    assert log_end("seed-0123.json", 600) is None


@pytest.mark.parametrize(
    ("lag", "offset"),
    [(-3, None), (-2, 3), (0, 3), (15, 3), (16, None)],
)
def test_the_lag_window_is_closed_at_minus_two_and_fifteen_minutes(lag, offset):
    ended = datetime(2026, 12, 27, 15, tzinfo=UTC)
    assert uploader_offset(ended, ended + timedelta(hours=-3, minutes=lag)) == offset


@pytest.mark.parametrize(
    ("gap", "refuted"),
    [
        # confirmed_at minus the log's local end; a PC at UTC+14 ends 14 hours earlier than its clock says
        (timedelta(hours=-14, minutes=-15), False),
        (timedelta(hours=-14, minutes=-16), True),
        (timedelta(hours=-3, minutes=5), False),
        # and one at UTC-12 twelve hours later, plus two days for a slow report
        (timedelta(hours=60), False),
        (timedelta(hours=60, minutes=1), True),
        (timedelta(days=42), True),
    ],
)
def test_time_refutes_only_what_no_offset_explains(gap, refuted):
    ended = datetime(2026, 11, 7, 20, tzinfo=UTC)
    assert refuted_by_time(ended, ended + gap) is refuted
    assert refuted_by_time(None, ended + gap) is False
    assert refuted_by_time(ended, None) is False


def test_time_does_not_refute_the_production_bindings():
    ended = datetime(2026, 12, 27, 15, tzinfo=UTC)
    for _, gaps, expected in (*T132, *T133):
        if expected is not None:
            assert not refuted_by_time(ended, ended + timedelta(hours=gaps[expected]))
