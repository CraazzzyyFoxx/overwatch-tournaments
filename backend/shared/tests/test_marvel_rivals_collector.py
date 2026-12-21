"""Marvel Rivals rank collection against a fixed clock, in-memory state and HTTP routes."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

from shared.disciplines.marvel_rivals import collector, quota
from shared.models.ranks.rank import RankFetchLog, UserRankSnapshot
from shared.schemas.settings import settings_schema

NOW = datetime(2026, 12, 20, 12, tzinfo=UTC)
SEASONS = (
    "/api/v2/seasons",
    200,
    {"season": 7, "starts_at": "2026-10-01T00:00:00Z", "ends_at": "2027-01-01T00:00:00Z"},
)
PLAYER = "/api/v1/player/123456789"
PROFILE = {
    "isPrivate": False,
    "player": {
        "info": {
            "rank_game_season": {
                "1001001": {"level": 20, "rank_score": 4900, "win_count": 50, "update_time": "2026-09-20T00:00:00Z"},
                "1001002": {"level": 10, "rank_score": 3950.7, "win_count": 31, "update_time": "2026-12-01T00:00:00Z"},
            }
        }
    },
}


def _state(**kw):
    base = {
        "status": "pending",
        "consecutive_failures": 0,
        "last_checked_at": None,
        "last_success_at": None,
        "next_eligible_at": None,
        "last_error": None,
        "handle": "123456789",
        "external_id": None,
        "region": None,
    }
    base.update(kw)
    return SimpleNamespace(**base)


class _Redis:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.expiry: dict[str, int] = {}

    async def set(self, key, value, nx=False, ex=None):
        if nx and key in self.values:
            return None
        self.values[key] = value
        if ex is not None:
            self.expiry[key] = ex
        return True

    async def get(self, key):
        return self.values.get(key)

    async def delete(self, *keys):
        for key in keys:
            self.values.pop(key, None)

    async def incr(self, key):
        self.values[key] = str(int(self.values.get(key, "0")) + 1)
        return int(self.values[key])

    async def expire(self, key, seconds):
        self.expiry[key] = seconds


class _Session:
    def __init__(self) -> None:
        self.added: list = []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def add(self, row) -> None:
        self.added.append(row)

    def add_all(self, rows) -> None:
        self.added.extend(rows)

    async def commit(self) -> None:
        return None


class _Http:
    def __init__(self, routes) -> None:
        self.routes, self.calls = routes, []
        self.params = []

    async def get(self, path, params=None):
        self.calls.append(path)
        self.params.append(params)
        status, body, headers = self.routes.get(path, (404, {}, None))
        return httpx.Response(
            status,
            content=b"null" if body is None else None,
            json=body,
            headers=headers or {},
            request=httpx.Request("GET", f"https://h{path}"),
        )


def _arrange(monkeypatch, state, *, season_key=None, latest=None):
    config = collector.MarvelRivalsRankCollectionConfig(
        enabled=True, jitter_fraction=0, rate_limit_per_minute=10, season_key=season_key
    )
    monkeypatch.setattr(collector, "collection_config", AsyncMock(return_value=config))
    monkeypatch.setattr(collector, "_load_target", AsyncMock(return_value=collector._Target(10, 7, "123456789")))
    monkeypatch.setattr(collector, "ensure_state", AsyncMock(return_value=state))
    monkeypatch.setattr(collector, "_latest_rank", AsyncMock(return_value=latest))
    monkeypatch.setattr(collector, "_now", lambda: NOW)
    monkeypatch.setattr(quota, "_now", lambda: NOW)
    routes = {SEASONS[0]: (*SEASONS[1:], None), PLAYER: (200, PROFILE, None), f"{PLAYER}/update": (200, {}, None)}
    return _Session(), _Redis(), _Http(routes)


def _fetch(session, redis, http):
    asyncio.run(
        collector.process_fetch({"social_account_id": 10}, redis=redis, http=http, session_factory=lambda: session)
    )


def _snapshot(session):
    (row,) = [row for row in session.added if isinstance(row, UserRankSnapshot)]
    return row


def _log(session):
    (row,) = [row for row in session.added if isinstance(row, RankFetchLog)]
    return row


def test_a_season_entry_becomes_the_snapshot_row():
    platinum = collector.account_rank((1001002, {"level": 10, "rank_score": 3950.7, "win_count": 31}))
    assert platinum == collector.AccountRank("Platinum", 3, 3950, 31, 1001002, 3950, True)
    apex = collector.account_rank((1001003, {"level": 23, "rank_score": 6100.9, "win_count": 9}))
    assert apex == collector.AccountRank("One Above All", None, 6100, 9, 1001003, 6100, True)
    assert collector.account_rank(None) == collector.UNRANKED
    assert collector.account_rank((1, {"level": 0, "rank_score": 0})) == collector.UNRANKED
    assert collector.account_rank((1, {"level": 10})) == collector.UNRANKED


def test_only_a_change_is_written_and_a_lost_rank_writes_one_unranked_row():
    rank = collector.AccountRank("Platinum", 3, 3950, 31, 1001002, 3950, True)
    previous = collector.AccountRank("Platinum", 3, 3940, 30, 1001002, 3940, True)
    assert collector.changed_rank(rank, None) == rank
    assert collector.changed_rank(rank, previous) == rank
    assert collector.changed_rank(rank, rank) is None
    assert collector.changed_rank(collector.UNRANKED, rank) == collector.UNRANKED
    assert collector.changed_rank(collector.UNRANKED, collector.UNRANKED) is None
    assert collector.changed_rank(collector.UNRANKED, None) is None


def test_defaults_and_the_settings_key(monkeypatch):
    monkeypatch.delenv("MARVEL_RIVALS_REQUESTS_PER_MINUTE", raising=False)
    config = collector.MarvelRivalsRankCollectionConfig()
    assert (config.enabled, config.interval_seconds, config.scope, config.rate_limit_per_minute, config.season_key) == (
        True,
        21600,
        "registrations_only",
        15,
        None,
    )
    assert settings_schema(collector.SETTINGS_KEY) is collector.MarvelRivalsRankCollectionConfig


def test_a_fetch_writes_the_current_season_rank_and_requests_an_update(monkeypatch):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    redis.values["marvel_rivals_rank:fetch:pending:10"] = "1"
    _fetch(session, redis, http)
    row = _snapshot(session)
    assert (row.discipline, row.division, row.tier, row.lp, row.wins, row.season, row.rank_value) == (
        "marvel_rivals",
        "Platinum",
        3,
        3950,
        31,
        1001002,
        3950,
    )
    assert (row.handle, row.queue, row.role, row.is_ranked) == ("123456789", None, None, True)
    assert state.status == "ok"
    log = _log(session)
    assert (log.status, log.snapshots_written) == ("ok", 1)
    assert http.calls == [SEASONS[0], PLAYER, f"{PLAYER}/update"]
    assert "marvel_rivals:update:123456789" in redis.values
    assert not any(key.startswith("marvel_rivals_rank:fetch:") for key in redis.values)


@pytest.mark.parametrize("win_count", ["N/A", True])
def test_an_invalid_win_count_does_not_discard_the_rank(monkeypatch, win_count):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    entry = {**PROFILE["player"]["info"]["rank_game_season"]["1001002"], "win_count": win_count}
    http.routes[PLAYER] = (200, {"player": {"info": {"rank_game_season": {"1001002": entry}}}}, None)
    _fetch(session, redis, http)
    row = _snapshot(session)
    assert (row.is_ranked, row.rank_value, row.wins) == (True, 3950, None)
    assert state.status == _log(session).status == "ok"


def test_a_configured_season_key_skips_the_seasons_call(monkeypatch):
    session, redis, http = _arrange(monkeypatch, _state(), season_key="1001001")
    _fetch(session, redis, http)
    assert _snapshot(session).season == 1001001
    assert SEASONS[0] not in http.calls


@pytest.mark.parametrize(
    "status,body,headers,outcome,failures,error",
    [
        (404, {}, None, "not_found", 0, None),
        (200, {"isPrivate": True}, None, "not_found", 0, "private profile"),
        (200, [], None, "error", 1, "unreadable profile"),
        (200, None, None, "error", 1, "unreadable profile"),
        (429, {}, {"Retry-After": "30"}, "rate_limited", 1, "429"),
        (503, {}, None, "error", 1, "503"),
    ],
)
def test_outcomes(monkeypatch, status, body, headers, outcome, failures, error):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    http.routes[PLAYER] = (status, body, headers)
    _fetch(session, redis, http)
    log = _log(session)
    assert (state.status, state.consecutive_failures, log.status) == (outcome, failures, outcome)
    assert log.error is None if error is None else error in log.error
    assert (collector.COOLDOWN_KEY in redis.values) == (status == 429)
    if status == 429:
        assert redis.expiry[collector.COOLDOWN_KEY] == 30
        assert log.error == "429 rate limited"
    assert session.added == [log]
    assert http.calls == [SEASONS[0], PLAYER]


def test_an_unresolvable_season_defers_and_writes_nothing(monkeypatch):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    http.routes[SEASONS[0]] = (503, {}, None)
    _fetch(session, redis, http)
    assert state.next_eligible_at == NOW + timedelta(seconds=60)
    assert state.status == "pending"
    assert session.added == []
    assert http.calls == [SEASONS[0]]


def test_a_profile_with_only_last_seasons_entry_loses_its_rank(monkeypatch):
    state = _state()
    latest = collector.AccountRank("Grandmaster", 1, 4900, 50, 1001001, 4900, True)
    session, redis, http = _arrange(monkeypatch, state, latest=latest)
    old = PROFILE["player"]["info"]["rank_game_season"]["1001001"]
    http.routes[PLAYER] = (200, {"player": {"info": {"rank_game_season": {"1001001": old}}}}, None)
    _fetch(session, redis, http)
    row = _snapshot(session)
    assert row.is_ranked is False and row.rank_value is None
    assert state.status == "ok"


def test_a_spent_window_defers_the_account_without_a_failure(monkeypatch):
    state = _state(consecutive_failures=2)
    session, redis, http = _arrange(monkeypatch, state, season_key="1001001")
    redis.values[quota.window_key(NOW)] = "10"
    _fetch(session, redis, http)
    assert state.next_eligible_at == NOW + timedelta(seconds=60)
    assert state.consecutive_failures == 2
    assert session.added == []
    assert http.calls == []


def test_an_active_cooldown_defers_before_any_request(monkeypatch):
    session, redis, http = _arrange(monkeypatch, _state())
    redis.values[collector.COOLDOWN_KEY] = "1"
    defer = AsyncMock()
    monkeypatch.setattr(collector, "_states", SimpleNamespace(defer=defer))
    _fetch(session, redis, http)
    defer.assert_awaited_once_with(session, social_account_id=10, delay_seconds=60, now=NOW)
    assert http.calls == []
    assert session.added == []


def test_a_uid_that_is_not_digits_is_disabled_after_the_configured_count(monkeypatch):
    state = _state(consecutive_failures=4)
    session, redis, http = _arrange(monkeypatch, state)
    monkeypatch.setattr(collector, "_load_target", AsyncMock(return_value=collector._Target(10, 7, "abc")))
    _fetch(session, redis, http)
    assert state.status == "disabled"
    assert _log(session).error == collector.INVALID_UID_ERROR
    assert http.calls == []


def test_no_api_key_claims_nothing(monkeypatch):
    def _explode():
        raise AssertionError("must not open a session without an API key")

    monkeypatch.setattr(collector, "api_key", lambda: None)
    monkeypatch.setattr(collector, "_warned_missing_api_key", False)
    logger = Mock()
    monkeypatch.setattr(collector, "logger", logger)
    for _ in range(2):
        assert asyncio.run(collector.run_collection_tick(redis=_Redis(), session_factory=_explode)) == 0
    logger.warning.assert_called_once()


def test_a_collected_rank_stands_for_every_role() -> None:
    from shared.disciplines.marvel_rivals.ranks import best_per_user

    roles = ("vanguard", "duelist", "strategist")
    assert best_per_user([(7, 3500), (7, 4200), (8, 3100)]) == {
        7: dict.fromkeys(roles, 4200),
        8: dict.fromkeys(roles, 3100),
    }
