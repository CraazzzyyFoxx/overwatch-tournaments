"""One Redis request window and cooldown for player, season and match requests."""

from __future__ import annotations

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
    """RivalsTracker does not know the player."""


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


async def _send(http: Any, method: str, path: str, *, redis: Any, limit: int) -> httpx.Response:
    """One request inside the shared window; every answer but 200 raises."""
    wait = await reserve(redis, limit)
    if wait:
        raise OverBudget(wait)
    response = await http.request(method, path)
    status = response.status_code
    if status == 200:
        return response
    if status == 429:
        raw = response.headers.get("Retry-After", "")
        retry_after = float(raw) if raw.isdigit() else None
        await redis.set(COOLDOWN_KEY, "1", ex=int(retry_after or DEFAULT_COOLDOWN_SECONDS))
        raise RateLimited(retry_after)
    if status == 404:
        raise NotFound()
    raise MarvelRivalsError(f"RivalsTracker answered {status}")


async def get_json(http: Any, path: str, *, redis: Any, limit: int) -> Any:
    response = await _send(http, "GET", path, redis=redis, limit=limit)
    try:
        return response.json()
    except ValueError as exc:
        raise MarvelRivalsError("RivalsTracker returned invalid JSON") from exc


async def request_update(http: Any, uid: str, *, redis: Any, limit: int) -> bool:
    """Ask RivalsTracker to re-read the player from the game; a later poll sees the result.

    The answer carries the player's ranks even when the profile is hidden, so nothing but its status is used.
    """
    key = f"marvel_rivals:update:{uid}"
    if not await redis.set(key, "1", nx=True, ex=UPDATE_LOCK_SECONDS):
        return False
    try:
        await _send(http, "POST", f"/update-player/{uid}", redis=redis, limit=limit)
    except BaseException as exc:
        await redis.delete(key)
        if isinstance(exc, (RateLimited, NotFound, MarvelRivalsError, OverBudget, httpx.HTTPError, CircuitBreakerOpen)):
            return False
        raise
    return True
