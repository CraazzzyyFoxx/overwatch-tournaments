"""The Challonge API request quota, counted here because Challonge reports none of it until it is spent.

Every answered call with this service's key lands in one Redis sorted set (score = epoch seconds) over a sliding
window (``CHALLONGE_REQUEST_WINDOW_DAYS``, 30 on the free plan) against ``CHALLONGE_REQUEST_LIMIT`` (500). A 429 with
``Retry-After`` is Challonge's own word that the quota is spent: it is kept until then, and every call before it is
refused without a request. The count is advisory -- calls made before it existed are unknown -- so only that 429
blocks; Redis being down blocks nothing.
"""

from __future__ import annotations

import time
import uuid
from datetime import UTC, datetime

import sqlalchemy as sa
from loguru import logger
from redis import asyncio as redis_async
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.clients.challonge import quota_exhausted
from src import schemas
from src.core import config

_CALLS_KEY = "challonge:budget:calls"
_SPENT_UNTIL_KEY = "challonge:budget:spent_until"


async def _redis() -> redis_async.Redis:
    # Imported here: the sync package imports the client, which is built with this budget.
    from src.services.challonge.sync.locking import _get_redis

    return await _get_redis()


def _window_seconds() -> int:
    return config.settings.challonge_request_window_days * 24 * 3600


async def _spent_until(redis: redis_async.Redis, now: float) -> datetime | None:
    raw = await redis.get(_SPENT_UNTIL_KEY)
    if raw is None or float(raw) <= now:
        return None
    return datetime.fromtimestamp(float(raw), UTC)


class ChallongeRequestBudget:
    async def before(self) -> None:
        try:
            spent_until = await _spent_until(await _redis(), time.time())
        except RedisError as exc:
            logger.warning("Challonge budget unreadable, calling anyway: {}", exc)
            return
        if spent_until is not None:
            raise quota_exhausted(spent_until)

    async def after(self, status_code: int, retry_after: int | None) -> None:
        now = time.time()
        try:
            redis = await _redis()
            if status_code == 429:
                if retry_after is not None:
                    await redis.set(_SPENT_UNTIL_KEY, str(now + retry_after), ex=retry_after)
                return
            async with redis.pipeline(transaction=True) as pipe:
                pipe.zadd(_CALLS_KEY, {f"{now}:{uuid.uuid4().hex[:8]}": now})
                pipe.zremrangebyscore(_CALLS_KEY, "-inf", now - _window_seconds())
                pipe.expire(_CALLS_KEY, _window_seconds())
                await pipe.execute()
        except RedisError as exc:
            logger.warning("Challonge budget not recorded: {}", exc)

    async def status(self, session: AsyncSession, tournament_id: int) -> schemas.ChallongeBudgetRead:
        sources = await session.scalar(
            sa.select(sa.func.count()).where(models.ChallongeSource.tournament_id == tournament_id)
        )
        now = time.time()
        redis = await _redis()
        used = await redis.zcount(_CALLS_KEY, now - _window_seconds(), "+inf")
        spent_until = await _spent_until(redis, now)
        limit = config.settings.challonge_request_limit
        return schemas.ChallongeBudgetRead(
            limit=limit,
            window_days=config.settings.challonge_request_window_days,
            used=used,
            remaining=0 if spent_until is not None else max(limit - used, 0),
            spent_until=spent_until,
            # An import fetches participants and matches of every source.
            import_cost=2 * max(sources or 0, 1),
        )


request_budget = ChallongeRequestBudget()
