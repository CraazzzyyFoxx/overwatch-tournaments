"""Resolve the current season independently of a player's last ranked game."""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx

from shared.clients.circuit_breaker import CircuitBreakerOpen
from shared.disciplines.marvel_rivals import quota

SEASON_CACHE_KEY = "marvel_rivals:season:current"
SEASON_CACHE_SECONDS = 86400
SEASONS_PATH = "/api/v2/seasons"


@dataclass(frozen=True, slots=True)
class SeasonWindow:
    starts_at: datetime
    ends_at: datetime | None

    def holds(self, at: datetime) -> bool:
        return self.starts_at <= at and (self.ends_at is None or at < self.ends_at)


def instant(value: object) -> datetime | None:
    if isinstance(value, bool):
        return None
    try:
        if isinstance(value, str) and value.isdigit():
            value = int(value)
        if isinstance(value, (int, float)):
            return datetime.fromtimestamp(value, UTC)
        if isinstance(value, str):
            at = datetime.fromisoformat(value)
            return at.replace(tzinfo=UTC) if at.tzinfo is None else at.astimezone(UTC)
    except ValueError, OverflowError, OSError:
        return None
    return None


def season_window(payload: object) -> SeasonWindow | None:
    if isinstance(payload, list):
        payload = next((item for item in payload if isinstance(item, dict)), None)
    if not isinstance(payload, dict):
        return None
    starts_at = instant(payload.get("starts_at"))
    if starts_at is None:
        return None
    return SeasonWindow(starts_at, instant(payload.get("ends_at")))


def select_entry(
    seasons: Mapping[str, Any], *, season_key: str | None, window: SeasonWindow | None
) -> tuple[int, Mapping[str, Any]] | None:
    if season_key is not None:
        entry = seasons.get(season_key)
        return (int(season_key), entry) if isinstance(entry, Mapping) else None
    if window is None:
        return None
    held = [
        (at, key, entry)
        for key, entry in seasons.items()
        if key.isdigit()
        and isinstance(entry, Mapping)
        and (at := instant(entry.get("update_time"))) is not None
        and window.holds(at)
    ]
    if not held:
        return None
    _, key, entry = max(held, key=lambda item: item[0])
    return int(key), entry


async def current_season(http: Any, *, redis: Any, limit: int) -> SeasonWindow | None:
    cached = await redis.get(SEASON_CACHE_KEY)
    if cached is not None:
        window = season_window(json.loads(cached))
        if window is not None and (window.ends_at is None or window.ends_at > quota._now()):
            return window
        await redis.delete(SEASON_CACHE_KEY)
    try:
        payload = await quota.get_json(http, SEASONS_PATH, redis=redis, limit=limit, params={"current": "true"})
    except (
        quota.RateLimited,
        quota.NotFound,
        quota.MarvelRivalsError,
        quota.OverBudget,
        httpx.HTTPError,
        CircuitBreakerOpen,
    ):
        return None
    window = season_window(payload)
    if window is None:
        return None
    ttl = SEASON_CACHE_SECONDS
    if window.ends_at is not None:
        now = quota._now()
        if window.ends_at <= now:
            return None
        ttl = min(ttl, int((window.ends_at - now).total_seconds()))
    if ttl > 0:
        await redis.set(SEASON_CACHE_KEY, json.dumps(payload), ex=ttl)
    return window
