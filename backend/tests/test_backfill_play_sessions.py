"""The play sessions told from an old dump: its text, the days Blizzard stood still, and the seam with the collector's
own sessions."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from scripts.backfill_play_sessions import (
    RECOVERED,
    STALE_FROM,
    read_dump,
    sessions_of_dump,
    sessions_since_dump,
)
from shared import models
from shared.disciplines.overwatch.collector.domain import CareerSeries

NOON = datetime(2026, 11, 20, 12, tzinfo=UTC)


def _total(won: int, lost: int, *, season: int | None = None, queue: str = "quickplay") -> CareerSeries:
    game = {"games_played": won + lost, "games_won": won, "games_lost": lost, "time_played": 600 * (won + lost)}
    return CareerSeries("pc", queue, season, "all-heroes", {"game": game}, "")


def _score(rows: list[dict]) -> list[tuple]:
    return [(row["season"], row["won"], row["lost"], row["previous_at"], row["ended_at"]) for row in rows]


def test_the_polls_are_read_out_of_the_copy_text() -> None:
    stats = json.dumps({"game": {"games_played": 3, "win_percentage": 60}, "hero_specific": {"shuriken": 7}})
    lines = [
        "SET statement_timeout = 0;\n",
        'COPY rank.career_snapshot (id, discipline, social_account_id, platform, queue, season, "character", stats,'
        " captured_at) FROM stdin;\n",
        f"1\toverwatch\t42\tpc\tcompetitive\t2666\tana\t{stats}\t2026-11-20 12:00:00.5+00\n",
        f"2\toverwatch\t42\tpc\tquickplay\t\\N\tana\t{stats}\t2026-11-20 12:00:00.5+00\n",
        f"3\tdeadlock\t42\tpc\tquickplay\t\\N\tana\t{stats}\t2026-11-20 12:00:00.5+00\n",
        "\\.\n",
        "4\tthe next table\n",
    ]
    accounts = read_dump(lines)
    (polls,) = accounts.values()
    assert list(accounts) == [42] and list(polls) == [NOON + timedelta(milliseconds=500)]
    (competitive, quickplay) = polls[NOON + timedelta(milliseconds=500)]
    assert (competitive.season, quickplay.season) == (2666, None)
    assert competitive.stats == {"game": {"games_played": 3}}


def test_a_stream_without_the_table_or_cut_short_is_refused() -> None:
    copy = "COPY rank.career_snapshot (discipline, social_account_id, platform, queue, season, character, stats, captured_at)"
    row = "overwatch\t42\tpc\tquickplay\t\\N\tana\t{}\t2026-11-20 12:00:00+00\n"
    for lines in (["nothing\n"], [f"{copy} FROM stdin;\n", row], [f"{copy} FROM stdin;\n", "\\.\n"]):
        with pytest.raises(SystemExit):
            read_dump(lines)


def test_only_what_blizzard_published_late_says_since_when_it_is() -> None:
    late = RECOVERED[0] + timedelta(hours=1)
    rows, _ = sessions_of_dump(
        1, {NOON: [_total(10, 10)], NOON + timedelta(days=3): [_total(12, 11)], late: [_total(30, 21)]}
    )
    assert _score(rows) == [
        (None, 2, 1, None, NOON + timedelta(days=3)),
        (None, 18, 10, STALE_FROM, late),
    ]
    yesterday = late - timedelta(hours=23)
    rows, _ = sessions_of_dump(1, {yesterday: [_total(10, 10)], late: [_total(12, 11)]})
    assert _score(rows) == [(None, 2, 1, None, late)]


def test_the_seam_holds_only_what_the_collector_did_not_tell_itself() -> None:
    _, stored = sessions_of_dump(1, {NOON: [_total(10, 10), _total(50, 40, season=25, queue="competitive")]})
    released, now = NOON + timedelta(days=2), NOON + timedelta(days=3)
    live = models.PlaySession(
        platform="pc", queue="quickplay", season=None, previous_at=released, ended_at=now, games=5, won=4, lost=1,
        seconds=3000, characters={}, records={},
    )  # fmt: skip
    last_seen = NOON + timedelta(days=1)
    changed = [
        (_total(17, 13), now),
        (_total(51, 40, season=25, queue="competitive"), last_seen),
        (_total(2, 0, season=26, queue="competitive"), released),
    ]
    rows = sessions_since_dump(1, stored, changed, [live], NOON)
    assert _score(rows) == [
        (None, 3, 2, NOON, released),
        (25, 1, 0, NOON, last_seen),
        (26, 2, 0, NOON, released),
    ]
    # Nothing but the collector's own sessions since the dump: nothing to add.
    assert sessions_since_dump(1, stored, [(_total(14, 11), now)], [live], NOON) == []
