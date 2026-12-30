"""Where the map in play stands, for the match page: kept as the game's log tells it, shown late.

The delay lives here, not in the browser: a fresh report never leaves the server, whoever asks. Redis only, because the
log itself is the record.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from shared.repository import StreamChronologyRepository
from src.schemas.cast import LiveMatchRead, LiveMatchState

__all__ = ("LIVE_DELAY_S", "LIVE_KEEP_S", "LiveMatchService", "live_match_service", "match_key")

#: Who has an ultimate must be of no use to a player any more: by then a whole fight has begun and ended.
LIVE_DELAY_S = 120
#: The longest ``pov_stream_delay_s`` (900) and a minute.
LIVE_KEEP_S = 960


def match_key(encounter_id: int) -> str:
    return f"cast:match:{encounter_id}"


class LiveMatchService:
    def __init__(self, *, chronology: StreamChronologyRepository = StreamChronologyRepository()) -> None:
        self._chronology = chronology

    async def keep(self, redis: Redis, encounter_id: int, state: LiveMatchState, now: datetime) -> None:
        key, at = match_key(encounter_id), now.timestamp()
        async with redis.pipeline(transaction=True) as pipe:
            # The time is part of the member: the same state told again must not move the first report forward.
            pipe.zadd(key, {f"{at} {state.model_dump_json()}": at})
            pipe.zremrangebyscore(key, "-inf", at - LIVE_KEEP_S)
            pipe.expire(key, LIVE_KEEP_S)
            await pipe.execute()

    async def read(
        self, session: AsyncSession, redis: Redis, encounter_id: int, tournament_id: int, now: datetime
    ) -> LiveMatchRead:
        """The newest report past the delay. Caller MUST have gated visibility already."""
        delay_s = max(LIVE_DELAY_S, await self._chronology.pov_stream_delay_s(session, tournament_id))
        until = (now - timedelta(seconds=delay_s)).timestamp()
        found = await redis.zrevrangebyscore(match_key(encounter_id), until, "-inf", start=0, num=1, withscores=True)
        if not found:
            return LiveMatchRead(delay_s=delay_s, silent_s=None, state=None)
        [(report, at)] = found
        return LiveMatchRead(
            delay_s=delay_s,
            silent_s=round(until - at),
            state=LiveMatchState.model_validate_json(report.split(" ", 1)[1]),
        )


live_match_service = LiveMatchService()
