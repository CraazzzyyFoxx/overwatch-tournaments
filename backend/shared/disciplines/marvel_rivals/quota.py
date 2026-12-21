"""One Redis request window and cooldown for player, season and match requests."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

import httpx

from shared.clients.circuit_breaker import CircuitBreakerOpen

COOLDOWN_KEY = "marvel_rivals:cooldown"
UPDATE_LOCK_SECONDS = 1800
DEFAULT_COOLDOWN_SECONDS = 60

_redis: Any = None


class RateLimited(Exception):
    def __init__(self, retry_after: float | None) -> None:
        super().__init__("429 rate limited")
        self.retry_after = retry_after


class NotFound(Exception):
    """The requested resource is not available on marvelrivalsapi.com."""


class MarvelRivalsError(Exception):
    """A transient API failure or unreadable response."""


class OverBudget(Exception):
    def __init__(self, retry_after: int) -> None:
        super().__init__(f"Marvel Rivals request budget spent, next window in {retry_after}s")
        self.retry_after = retry_after


def configure(redis: Any) -> None:
    global _redis
    _redis = redis


def redis_client() -> Any:
    if _redis is None:
        raise RuntimeError("Marvel Rivals quota Redis is not configured")
    return _redis


def _now() -> datetime:
    return datetime.now(UTC)


def window_key(now: datetime) -> str:
    return f"marvel_rivals:rl:{int(now.timestamp() // 60)}"


async def reserve(redis: Any, limit: int) -> int:
    """Reserve one request; return zero if allowed, otherwise seconds until the next minute."""
    if limit <= 0:
        return 0
    now = _now()
    key = window_key(now)
    count = await redis.incr(key)
    if count == 1:
        await redis.expire(key, 70)
    return 0 if count <= limit else max(1, int(60 - (now.timestamp() % 60)))


async def cooling_down(redis: Any) -> bool:
    return await redis.get(COOLDOWN_KEY) is not None


async def get_json(http: Any, path: str, *, redis: Any, limit: int, params: Mapping[str, Any] | None = None) -> Any:
    wait = await reserve(redis, limit)
    if wait:
        raise OverBudget(wait)
    response = await http.get(path, params=params)
    status = response.status_code
    if status == 200:
        try:
            return response.json()
        except ValueError as exc:
            raise MarvelRivalsError("marvelrivalsapi returned invalid JSON") from exc
    if status == 429:
        raw = response.headers.get("Retry-After", "")
        retry_after = float(raw) if raw.isdigit() else None
        await redis.set(COOLDOWN_KEY, "1", ex=int(retry_after or DEFAULT_COOLDOWN_SECONDS))
        raise RateLimited(retry_after)
    if status == 404:
        raise NotFound()
    raise MarvelRivalsError(f"marvelrivalsapi answered {status}")


async def request_update(http: Any, uid: str, *, redis: Any, limit: int) -> bool:
    key = f"marvel_rivals:update:{uid}"
    if not await redis.set(key, "1", nx=True, ex=UPDATE_LOCK_SECONDS):
        return False
    try:
        await get_json(http, f"/api/v1/player/{uid}/update", redis=redis, limit=limit)
    except BaseException as exc:
        await redis.delete(key)
        if isinstance(exc, (RateLimited, NotFound, MarvelRivalsError, OverBudget, httpx.HTTPError, CircuitBreakerOpen)):
            return False
        raise
    return True
