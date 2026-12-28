"""The current season's number, asked for independently of any player, and a player's rank in it."""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field

from shared.clients.circuit_breaker import CircuitBreakerOpen
from shared.disciplines.marvel_rivals import ladder, quota

SEASON_CACHE_KEY = "marvel_rivals:season:number"
SEASON_CACHE_SECONDS = 21_600
#: Hero statistics of the current season: the one answer that names it without naming a player.
SEASON_PATH = "/heroes/stats"


class SeasonEntry(BaseModel):
    """What the game files for a season on one platform. Strict, so that a changed API is an error and not a rank."""

    model_config = ConfigDict(strict=True, allow_inf_nan=False)

    rank_game_id: int
    level: int = Field(ge=1, le=ladder.LEVELS)
    rank_score: float
    update_time: float
    #: Absent before season 10, which had no placement matches.
    fixed_finished: Literal[0, 1]
    win_count: Any = None


def select_entry(seasons: Mapping[str, str], season: int) -> SeasonEntry | None:
    """The player's rank of the current season; of several platforms' ranks, the one updated last.

    ``seasons`` holds one JSON string per season and platform, and is never empty. The game files an entry before there
    is a rank in it: a default tier with no games, then an estimate while the placement matches last; only
    ``fixed_finished`` tells either from a rank. Last season's rank stands until RivalsTracker switches ``season``,
    unless the player already has a newer one.
    """
    if not seasons:
        raise ValueError("no seasons")
    entries = [json.loads(entry) for entry in seasons.values()]
    current = [SeasonEntry.model_validate(entry) for entry in entries if entry["rank_game_id"] >= season]
    return max((entry for entry in current if entry.fixed_finished), key=lambda entry: entry.update_time, default=None)


async def current_season(http: Any, *, redis: Any, limit: int) -> int | None:
    cached = await redis.get(SEASON_CACHE_KEY)
    if cached is not None:
        return int(cached)
    try:
        payload = await quota.get_json(http, SEASON_PATH, redis=redis, limit=limit)
    except (
        quota.RateLimited,
        quota.NotFound,
        quota.MarvelRivalsError,
        quota.OverBudget,
        httpx.HTTPError,
        CircuitBreakerOpen,
    ):
        return None
    season = payload.get("season") if isinstance(payload, Mapping) else None
    if type(season) is not int:
        return None
    await redis.set(SEASON_CACHE_KEY, str(season), ex=SEASON_CACHE_SECONDS)
    return season
