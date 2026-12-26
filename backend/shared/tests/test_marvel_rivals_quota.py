"""The request window, cooldown and player update lock shared by Marvel Rivals API consumers."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime

import httpx
import pytest

import shared.disciplines.marvel_rivals.quota as quota

NOW = datetime(2026, 12, 20, 12, tzinfo=UTC)
UPDATE = "POST /update-player/123"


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


class _Http:
    """Routes by ``"METHOD path"``: ``(status, JSON body, headers)``."""

    def __init__(self, routes) -> None:
        self.routes, self.calls = routes, []

    async def request(self, method, path):
        self.calls.append(f"{method} {path}")
        status, body, headers = self.routes.get(f"{method} {path}", (404, {}, None))
        return httpx.Response(
            status, content=json.dumps(body), headers=headers or {}, request=httpx.Request(method, f"https://h{path}")
        )


@pytest.fixture(autouse=True)
def _freeze_time(monkeypatch):
    monkeypatch.setattr(quota, "_now", lambda: NOW)


def test_the_window_counts_every_request_and_answers_seconds_to_the_next_minute():
    redis = _Redis()
    assert [asyncio.run(quota.reserve(redis, 2)) for _ in range(3)] == [0, 0, 60]
    assert redis.values[quota.window_key(NOW)] == "3"
    assert redis.expiry[quota.window_key(NOW)] == 70


@pytest.mark.parametrize(
    ("status", "body", "headers", "error"),
    [
        (200, {"ok": 1}, None, None),
        (404, {}, None, quota.NotFound),
        (429, {}, {"Retry-After": "30"}, quota.RateLimited),
        (503, {}, None, quota.MarvelRivalsError),
    ],
)
def test_get_json_maps_statuses(status, body, headers, error):
    redis = _Redis()
    http = _Http({"GET /test": (status, body, headers)})
    request = quota.get_json(http, "/test", redis=redis, limit=10)
    if error is None:
        assert asyncio.run(request) == body
    else:
        with pytest.raises(error) as caught:
            asyncio.run(request)
        if status == 429:
            assert str(caught.value) == "429 rate limited"
            assert caught.value.retry_after == 30
            assert redis.values[quota.COOLDOWN_KEY] == "1"
            assert redis.expiry[quota.COOLDOWN_KEY] == 30
    assert asyncio.run(quota.cooling_down(redis)) is (status == 429)


def test_a_spent_window_refuses_before_the_request_leaves():
    redis = _Redis()
    redis.values[quota.window_key(NOW)] = "10"
    http = _Http({})
    with pytest.raises(quota.OverBudget) as caught:
        asyncio.run(quota.get_json(http, "/test", redis=redis, limit=10))
    assert caught.value.retry_after == 60
    assert http.calls == []


def test_update_is_requested_once_per_30_minutes():
    redis = _Redis()
    http = _Http({UPDATE: (200, {}, None)})
    assert asyncio.run(quota.request_update(http, "123", redis=redis, limit=10)) is True
    assert http.calls == [UPDATE]
    assert redis.expiry["marvel_rivals:update:123"] == 1800
    assert asyncio.run(quota.request_update(http, "123", redis=redis, limit=10)) is False
    assert http.calls == [UPDATE]


def test_a_refused_update_releases_its_lock():
    redis = _Redis()
    redis.values[quota.window_key(NOW)] = "10"
    assert asyncio.run(quota.request_update(_Http({}), "123", redis=redis, limit=10)) is False
    assert "marvel_rivals:update:123" not in redis.values

    redis = _Redis()
    http = _Http({UPDATE: (429, {}, {"Retry-After": "30"})})
    assert asyncio.run(quota.request_update(http, "123", redis=redis, limit=10)) is False
    assert "marvel_rivals:update:123" not in redis.values
    assert asyncio.run(quota.cooling_down(redis))
    assert redis.expiry[quota.COOLDOWN_KEY] == 30


def test_cancelling_an_update_releases_its_lock_and_propagates(monkeypatch):
    async def cancel(key):
        raise asyncio.CancelledError

    redis = _Redis()
    monkeypatch.setattr(redis, "incr", cancel)
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(quota.request_update(_Http({}), "123", redis=redis, limit=10))
    assert "marvel_rivals:update:123" not in redis.values
