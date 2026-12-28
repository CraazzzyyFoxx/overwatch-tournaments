"""Marvel Rivals rank collection against a fixed clock, in-memory state and recorded RivalsTracker profiles."""

from __future__ import annotations

import asyncio
import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from shared.disciplines.marvel_rivals import collector, quota
from shared.disciplines.marvel_rivals.season import SEASON_CACHE_KEY, SeasonEntry
from shared.models.ranks.rank import RankFetchLog, UserRankSnapshot
from shared.schemas.settings import settings_schema
from shared.tests.test_marvel_rivals_quota import _Http, _Redis
from shared.tests.test_marvel_rivals_season import PROFILES, STATS

NOW = datetime(2026, 12, 26, 12, tzinfo=UTC)
PLAYER = "GET /player/123456789"
UPDATE = "POST /update-player/123456789"
#: What an earlier poll stored while the player's profile was open and ranked.
STORED = collector.AccountRank("Grandmaster", 1, 4900, 50, 22, 4799, True)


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


class _Session:
    def __init__(self) -> None:
        self.added: list = []
        self.committed = 0

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def add(self, row) -> None:
        self.added.append(row)

    def add_all(self, rows) -> None:
        self.added.extend(rows)

    async def commit(self) -> None:
        self.committed = len(self.added)


def _arrange(monkeypatch, state, *, profile="open", latest=None):
    config = collector.MarvelRivalsRankCollectionConfig(enabled=True, jitter_fraction=0, rate_limit_per_minute=10)
    monkeypatch.setattr(collector, "collection_config", AsyncMock(return_value=config))
    monkeypatch.setattr(collector, "_load_target", AsyncMock(return_value=collector._Target(10, 7, "123456789")))
    monkeypatch.setattr(collector, "ensure_state", AsyncMock(return_value=state))
    monkeypatch.setattr(collector, "_latest_rank", AsyncMock(return_value=latest))
    monkeypatch.setattr(collector, "_now", lambda: NOW)
    monkeypatch.setattr(quota, "_now", lambda: NOW)
    routes = {
        STATS: (200, {"season": 23}, None),
        PLAYER: (200, PROFILES[profile], None),
        # RivalsTracker answers an update with the stored ranks, a hidden profile's included.
        UPDATE: (200, {"status": "success", "info": PROFILES["open"]["player"]["info"]}, None),
    }
    return _Session(), _Redis(), _Http(routes)


def _open_profile(*dropped, **changes):
    """The recorded open profile with fields of its current season's entry dropped or changed."""
    profile = deepcopy(PROFILES["open"])
    seasons = profile["player"]["info"]["rank_game_season"]
    entry = {**json.loads(seasons["1001023"]), **changes}
    seasons["1001023"] = json.dumps({key: value for key, value in entry.items() if key not in dropped})
    return profile


def _entry(level, score, wins):
    return SeasonEntry(rank_game_id=23, level=level, rank_score=score, update_time=1, fixed_finished=1, win_count=wins)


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
    platinum = collector.account_rank(_entry(10, 3950.7, 31))
    assert platinum == collector.AccountRank("Platinum", 3, 3950, 31, 23, 3950, True)
    apex = collector.account_rank(_entry(23, 6100.9, 9))
    assert apex == collector.AccountRank("One Above All", None, 6100, 9, 23, 6100, True)
    assert collector.account_rank(None) == collector.UNRANKED


def test_only_a_change_is_written_and_a_lost_rank_writes_one_unranked_row():
    rank = collector.AccountRank("Platinum", 3, 3950, 31, 23, 3950, True)
    previous = collector.AccountRank("Platinum", 3, 3940, 30, 23, 3940, True)
    assert collector.changed_rank(rank, None) == rank
    assert collector.changed_rank(rank, previous) == rank
    assert collector.changed_rank(rank, rank) is None
    assert collector.changed_rank(collector.UNRANKED, rank) == collector.UNRANKED
    assert collector.changed_rank(collector.UNRANKED, collector.UNRANKED) is None
    assert collector.changed_rank(collector.UNRANKED, None) is None


def test_defaults_and_the_settings_key(monkeypatch):
    monkeypatch.delenv("MARVEL_RIVALS_REQUESTS_PER_MINUTE", raising=False)
    config = collector.MarvelRivalsRankCollectionConfig()
    assert (config.enabled, config.interval_seconds, config.scope, config.rate_limit_per_minute) == (
        True,
        21600,
        "registrations_only",
        15,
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
        "Grandmaster",
        1,
        4746,
        37,
        23,
        4746,
    )
    assert (row.handle, row.queue, row.role, row.is_ranked) == ("123456789", None, None, True)
    assert state.status == "ok"
    log = _log(session)
    assert (log.status, log.snapshots_written) == ("ok", 1)
    assert http.calls == [STATS, PLAYER, UPDATE]
    assert "marvel_rivals:update:123456789" in redis.values
    assert not any(key.startswith("marvel_rivals_rank:fetch:") for key in redis.values)


@pytest.mark.parametrize("profile", ["placing", "placeholders"])
def test_an_unfinished_placement_writes_no_rank(monkeypatch, profile):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, profile=profile)
    _fetch(session, redis, http)
    assert session.added == [_log(session)]
    assert state.status == _log(session).status == "ok"


@pytest.mark.parametrize("win_count", ["N/A", True])
def test_an_invalid_win_count_does_not_discard_the_rank(monkeypatch, win_count):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    http.routes[PLAYER] = (200, _open_profile(win_count=win_count), None)
    _fetch(session, redis, http)
    row = _snapshot(session)
    assert (row.is_ranked, row.rank_value, row.wins) == (True, 4746, None)
    assert state.status == _log(session).status == "ok"


def test_a_profile_hidden_since_loses_the_rank_collected_while_it_was_open(monkeypatch):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, profile="hidden", latest=STORED)
    _fetch(session, redis, http)
    row, log = _snapshot(session), _log(session)
    assert (row.is_ranked, row.rank_value, row.division, row.lp) == (False, None, None, None)
    assert (state.status, state.consecutive_failures) == ("not_found", 0)
    assert (log.status, log.error, log.snapshots_written) == ("not_found", "private profile", 1)
    # Asked for all the same: this is how a profile the player opens again is noticed.
    assert http.calls == [STATS, PLAYER, UPDATE]


def test_a_poll_is_stored_before_the_update_is_asked_for(monkeypatch):
    session, redis, http = _arrange(monkeypatch, _state(), profile="hidden", latest=STORED)
    monkeypatch.setattr(quota, "request_update", AsyncMock(side_effect=ConnectionError("redis is gone")))
    with pytest.raises(ConnectionError):
        _fetch(session, redis, http)
    assert _snapshot(session).is_ranked is False
    assert session.committed == len(session.added) == 2


@pytest.mark.parametrize(
    ("status", "body", "headers", "outcome", "failures", "error"),
    [
        (404, "player not found", None, "not_found", 0, None),
        (429, {}, {"Retry-After": "30"}, "rate_limited", 1, "429"),
        (503, {}, None, "error", 1, "503"),
    ],
)
def test_a_fetch_without_a_profile_keeps_the_stored_rank(monkeypatch, status, body, headers, outcome, failures, error):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, latest=STORED)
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
    assert http.calls == [STATS, PLAYER]


@pytest.mark.parametrize(
    "body",
    [
        [],
        None,
        {**PROFILES["open"], "player": {"info": None}},
        {**PROFILES["open"], "player": {"info": {}}},
        {**PROFILES["open"], "player": {"info": {"rank_game_season": {}}}},
        # Whether the player hides the rank has to be said outright.
        {"player": PROFILES["open"]["player"]},
        {**PROFILES["open"], "visibility": {"overview": "false"}},
        {**PROFILES["open"], "player": {"info": {"rank_game_season": {"1001023": "not json"}}}},
        _open_profile("fixed_finished"),
        _open_profile(fixed_finished=None),
        _open_profile(fixed_finished="0"),
        _open_profile("update_time"),
        _open_profile(update_time="1797994800"),
        _open_profile("rank_game_id"),
        _open_profile(level=24),
        _open_profile(rank_score="high"),
        _open_profile(rank_score=float("inf")),
    ],
)
def test_a_profile_of_an_unknown_shape_keeps_the_stored_rank(monkeypatch, body):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, latest=STORED)
    http.routes[PLAYER] = (200, body, None)
    _fetch(session, redis, http)
    log = _log(session)
    assert (state.status, state.consecutive_failures) == (log.status, 1) == ("error", 1)
    assert log.error.startswith("unreadable profile")
    assert session.added == [log]
    assert http.calls == [STATS, PLAYER]


@pytest.mark.parametrize(
    ("body", "error"),
    [
        ({"player": PROFILES["open"]["player"]}, "KeyError 'visibility'"),
        ({**PROFILES["open"], "visibility": {"overview": {"of": "SECRET"}}}, "visibility.overview is not a boolean"),
        ({**PROFILES["open"], "player": {"info": {"rank_game_season": {"1001023": "SECRET"}}}}, "JSONDecodeError"),
        (
            _open_profile("update_time", rank_score="SECRET", fixed_finished="SECRET"),
            "rank_score float_type, update_time missing, fixed_finished literal_error",
        ),
    ],
)
def test_the_error_names_what_changed_and_never_the_players_data(monkeypatch, body, error):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state)
    http.routes[PLAYER] = (200, body, None)
    _fetch(session, redis, http)
    assert _log(session).error == state.last_error == f"unreadable profile: {error}"


def test_an_unknown_season_defers_and_writes_nothing(monkeypatch):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, latest=STORED)
    http.routes[STATS] = (503, {}, None)
    _fetch(session, redis, http)
    assert state.next_eligible_at == NOW + timedelta(seconds=60)
    assert state.status == "pending"
    assert session.added == []
    assert http.calls == [STATS]


def test_a_new_season_ends_last_seasons_rank(monkeypatch):
    state = _state()
    session, redis, http = _arrange(monkeypatch, state, latest=STORED)
    http.routes[STATS] = (200, {"season": 24}, None)
    _fetch(session, redis, http)
    row = _snapshot(session)
    assert row.is_ranked is False and row.rank_value is None
    assert state.status == "ok"


def test_a_spent_window_defers_the_account_without_a_failure(monkeypatch):
    state = _state(consecutive_failures=2)
    session, redis, http = _arrange(monkeypatch, state)
    redis.values[SEASON_CACHE_KEY] = "23"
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


def test_a_collected_rank_stands_for_every_role() -> None:
    from shared.disciplines.marvel_rivals.ranks import best_per_user

    roles = ("vanguard", "duelist", "strategist")
    assert best_per_user([(7, 3500), (7, 4200), (8, 3100)]) == {
        7: dict.fromkeys(roles, 4200),
        8: dict.fromkeys(roles, 3100),
    }
