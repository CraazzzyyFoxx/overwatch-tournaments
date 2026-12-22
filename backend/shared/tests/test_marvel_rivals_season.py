"""Only a profile entry updated in the independently resolved current season carries a rank."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime

import pytest

from shared.disciplines.marvel_rivals import quota
from shared.disciplines.marvel_rivals.season import (
    SEASON_CACHE_KEY,
    SeasonWindow,
    current_season,
    instant,
    season_window,
    select_entry,
)
from shared.tests.test_marvel_rivals_quota import NOW, _Http, _Redis

J = datetime(2026, 1, 1, tzinfo=UTC)
SEASON = {"season": 7, "starts_at": "2026-10-01T00:00:00Z", "ends_at": "2027-01-01T00:00:00Z"}
WINDOW = SeasonWindow(datetime(2026, 10, 1, tzinfo=UTC), datetime(2027, 1, 1, tzinfo=UTC))
LAST = {"level": 20, "update_time": "2026-09-20T00:00:00Z"}
CURRENT = {"level": 10, "update_time": "2026-12-01T00:00:00Z"}


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (1767225600, J),
        ("1767225600", J),
        ("2026-01-01T00:00:00Z", J),
        ("2026-01-01T00:00:00+00:00", J),
        (None, None),
        ("soon", None),
    ],
)
def test_instant_reads_epoch_seconds_and_iso(value, expected):
    assert instant(value) == expected


def test_season_window_reads_a_dict_or_the_first_of_a_list():
    assert season_window(SEASON) == season_window([SEASON]) == WINDOW
    assert season_window([None, SEASON]) == WINDOW
    assert season_window({"season": 7}) is None
    assert WINDOW.holds(WINDOW.starts_at)
    assert not WINDOW.holds(datetime(2027, 1, 1, tzinfo=UTC))


def test_the_current_seasons_entry_is_read_and_last_season_only_is_no_rank():
    seasons = {"1001001": LAST, "1001002": CURRENT}
    assert select_entry(seasons, season_key=None, window=WINDOW) == (1001002, CURRENT)
    assert select_entry({"1001001": LAST}, season_key=None, window=WINDOW) is None
    assert select_entry(seasons, season_key=None, window=None) is None
    earlier = {"level": 15, "update_time": "2026-10-01T00:00:00Z"}
    assert select_entry({"1001003": earlier, "1001002": CURRENT}, season_key=None, window=WINDOW) == (1001002, CURRENT)


def test_a_configured_season_key_reads_exactly_that_entry():
    seasons = {"1001001": LAST, "1001002": CURRENT}
    assert select_entry(seasons, season_key="1001001", window=WINDOW) == (1001001, LAST)
    assert select_entry(seasons, season_key="1001003", window=WINDOW) is None


def test_current_season_is_cached_for_a_day_and_none_when_unreachable(monkeypatch):
    monkeypatch.setattr(quota, "_now", lambda: NOW)
    redis = _Redis()
    http = _Http({"/api/v2/seasons": (200, SEASON, None)})
    assert asyncio.run(current_season(http, redis=redis, limit=10)) == WINDOW
    assert redis.expiry[SEASON_CACHE_KEY] == 86400
    assert asyncio.run(current_season(http, redis=redis, limit=10)) == WINDOW
    assert http.calls == ["/api/v2/seasons"]
    assert http.params == [{"current": "true"}]

    redis = _Redis()
    http = _Http({"/api/v2/seasons": (503, {}, None)})
    assert asyncio.run(current_season(http, redis=redis, limit=10)) is None
    assert SEASON_CACHE_KEY not in redis.values


def test_a_season_reset_discards_the_cached_window_and_rejects_an_expired_response(monkeypatch):
    redis = _Redis()
    http = _Http({"/api/v2/seasons": (200, SEASON, None)})
    monkeypatch.setattr(quota, "_now", lambda: datetime(2026, 12, 31, 23, 59, tzinfo=UTC))
    assert asyncio.run(current_season(http, redis=redis, limit=10)) == WINDOW
    assert redis.expiry[SEASON_CACHE_KEY] == 60

    # Simulate the cache surviving the reset and the API still returning the previous season.
    monkeypatch.setattr(quota, "_now", lambda: datetime(2027, 1, 1, tzinfo=UTC))
    window = asyncio.run(current_season(http, redis=redis, limit=10))
    assert select_entry({"1001001": CURRENT}, season_key=None, window=window) is None
    assert window is None
    assert http.calls == ["/api/v2/seasons", "/api/v2/seasons"]
    assert SEASON_CACHE_KEY not in redis.values
