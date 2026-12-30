"""Where the map in play stands, for the match page: kept as the game's log tells it, shown late.

The delay lives here, not in the browser: a fresh report never leaves the server, whoever asks. Redis only, because the
log itself is the record.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from redis.asyncio import Redis
from redis.asyncio.client import Pipeline
from sqlalchemy.ext.asyncio import AsyncSession

from shared.repository import StreamChronologyRepository
from src.domain.cast_live import falls_behind
from src.schemas.cast import LiveMatchRead, LiveMatchState

__all__ = ("LIVE_DELAY_S", "LIVE_KEEP_S", "LIVE_LATE_S", "LiveMatchService", "live_match_service", "match_key")

#: Who has an ultimate must be of no use to a player any more: by then a whole fight has begun and ended.
LIVE_DELAY_S = 120
#: The longest ``pov_stream_delay_s`` (900) and a minute.
LIVE_KEEP_S = 960
#: A report that falls behind the last one of its map is late, or of a second log; after this long the map is played
#: again. No report is that late: the browser gives a request up after 10 s, the gateway's deadline drops it from the
#: queue after 15 s more, and a report of the middle of a map is never sent twice. The end of a map is told up to three
#: times, so it may come after another host has begun the next one. No map begins and ends within the minute: the end of
#: a map other than the last one told of is late too.
LIVE_LATE_S = 60


def match_key(encounter_id: int) -> str:
    return f"cast:match:{encounter_id}"


def _told(report: str) -> LiveMatchState:
    return LiveMatchState.model_validate_json(report.split(" ", 1)[1])


class LiveMatchService:
    def __init__(self, *, chronology: StreamChronologyRepository = StreamChronologyRepository()) -> None:
        self._chronology = chronology

    async def keep(self, redis: Redis, encounter_id: int, state: LiveMatchState, now: datetime) -> None:
        key, at = match_key(encounter_id), now.timestamp()

        async def store(pipe: Pipeline) -> None:
            last = await pipe.zrange(key, -1, -1, withscores=True)
            pipe.multi()
            if last and at - last[0][1] < LIVE_LATE_S and falls_behind(state, _told(last[0][0])):
                return
            # The time is part of the member: the same state told again must not move the first report forward.
            pipe.zadd(key, {f"{at} {state.model_dump_json()}": at})
            pipe.zremrangebyscore(key, "-inf", at - LIVE_KEEP_S)
            pipe.expire(key, LIVE_KEEP_S)

        # Watched: of two reports at once the second one is compared with the first.
        await redis.transaction(store, key)

    async def read(
        self, session: AsyncSession, redis: Redis, encounter_id: int, tournament_id: int, now: datetime
    ) -> LiveMatchRead:
        """The newest report past the delay. Caller MUST have gated visibility already."""
        delay_s = max(LIVE_DELAY_S, await self._chronology.pov_stream_delay_s(session, tournament_id))
        until = (now - timedelta(seconds=delay_s)).timestamp()
        # Not "-inf": a fresh report keeps the key alive, and an expired one shown again would give it away.
        oldest = f"({(now - timedelta(seconds=LIVE_KEEP_S)).timestamp()}"
        found = await redis.zrevrangebyscore(match_key(encounter_id), until, oldest, start=0, num=1, withscores=True)
        if not found:
            return LiveMatchRead(delay_s=delay_s, silent_s=None, state=None)
        [(report, at)] = found
        return LiveMatchRead(
            delay_s=delay_s,
            silent_s=round(until - at),
            state=_told(report),
        )


live_match_service = LiveMatchService()
