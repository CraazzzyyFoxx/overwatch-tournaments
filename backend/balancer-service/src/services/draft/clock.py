"""Server-authoritative draft clock (runs in the FastStream worker).

A single owner per LIVE session (Redis token lock + heartbeat renewal) sleeps
until the on-clock pick's absolute ``clock_expires_at`` and then fires autopick.
The clock is DB-resumable: on owner failover the new owner reads
``clock_expires_at`` from the DB and resumes/fires accordingly — no time is lost
or double-counted. A manual pick/pause publishes to ``draft:{id}:control`` to
cancel the pending autopick wake instantly.
"""

from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from loguru import logger
from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncSession

from shared.core.enums import DraftPickStatus, DraftStatus
from shared.core.errors import ApiHTTPException
from shared.repository.draft import DraftPickRepository, DraftSessionRepository
from shared.services.distributed_lock import (
    DistributedLockUnavailable,
    acquire_distributed_lock,
    release_distributed_lock,
    renew_distributed_lock,
)
from src.services.draft import realtime as draft_rt
from src.services.draft.selection import DraftSelectionService, selection_service

LOCK_TTL_SECONDS = 10
RENEW_INTERVAL_SECONDS = 3
SUPERVISOR_POLL_SECONDS = 2
# Relaxed discovery poll while no session is LIVE; start/resume wakes the
# supervisor instantly via SUPERVISOR_CONTROL_CHANNEL, so the slow poll is
# only the fallback (e.g. a missed publish or a crashed clock loop).
SUPERVISOR_IDLE_POLL_SECONDS = 10
SUPERVISOR_CONTROL_CHANNEL = "draft:clock:supervisor"
# An overdue pick that was not resolved is tried again after this long (a nudge cuts it short), never in a busy loop.
AUTOPICK_RETRY_SECONDS = 1
# The 409s of an autopick somebody beat to it: the pick was made, extended, paused or cancelled meanwhile
# (``rules.validate_current_pick`` and ``rules.pick_conflict``).
_LOST_RACE_CODES = frozenset(
    {"draft_not_live", "pick_not_on_clock", "pick_already_resolved", "draft_pick_stale_version"}
)

SessionFactory = Callable[[], AsyncSession]


def control_channel(session_id: int) -> str:
    return f"draft:{int(session_id)}:control"


def lock_key(session_id: int) -> str:
    return f"draft:{int(session_id)}:clock_owner"


def compute_sleep_seconds(clock_expires_at: datetime | None, now: datetime) -> float:
    """Seconds to sleep before the next wake. No deadline -> idle renew interval."""
    if clock_expires_at is None:
        return float(RENEW_INTERVAL_SECONDS)
    return max(0.0, (clock_expires_at - now).total_seconds())


async def _wait_for_nudge(pubsub, timeout: float) -> bool:
    """Return True if a control nudge arrived before the timeout."""
    try:
        msg = await asyncio.wait_for(
            pubsub.get_message(ignore_subscribe_messages=True, timeout=timeout),
            timeout=timeout + 0.5,
        )
    except TimeoutError:
        return False
    return msg is not None


async def notify_supervisor(redis: Redis | None) -> None:
    """Wake the discovery poll immediately (published on draft start/resume)."""
    if redis is None:
        return
    with contextlib.suppress(Exception):
        await redis.publish(SUPERVISOR_CONTROL_CHANNEL, "1")


async def notify_clock(redis: Redis | None, session_id: int) -> None:
    """Publish a control nudge so the owner re-reads state immediately."""
    if redis is None:
        return
    with contextlib.suppress(Exception):
        await redis.publish(control_channel(session_id), "1")


class DraftClockService:
    def __init__(
        self,
        *,
        sessions_repo: DraftSessionRepository = DraftSessionRepository(),
        picks_repo: DraftPickRepository = DraftPickRepository(),
        selection: DraftSelectionService = selection_service,
    ) -> None:
        self.sessions_repo = sessions_repo
        self.picks_repo = picks_repo
        self.selection = selection

    async def fire_autopick_if_expired(
        self,
        session_factory: SessionFactory,
        session_id: int,
    ) -> bool:
        """Resolve an expired pick: enter overtime once, then autopick.

        Returns True if the pick was mutated (overtime entered or autopick
        applied). Safe to call redundantly: a manual pick that already finalized
        makes this a no-op (status/version guard). The caller re-reads the clock
        state afterwards, so entering overtime makes the loop sleep to the new
        deadline instead of firing again immediately.
        """
        async with session_factory() as session:
            draft = await self.sessions_repo.get(session, session_id)
            if draft is None or draft.status != DraftStatus.LIVE.value or draft.current_pick_id is None:
                return False
            pick = await self.picks_repo.get(session, draft.current_pick_id)
            if pick is None or pick.status != DraftPickStatus.ON_CLOCK.value:
                return False
            now = datetime.now(UTC)
            if pick.clock_expires_at is None or pick.clock_expires_at > now:
                return False  # paused or not yet due

            # The main clock ran out and this pick has not used its grace period:
            # re-arm to the overtime deadline instead of picking for the captain.
            if pick.overtime_started_at is None and draft.overtime_seconds > 0:
                pick.overtime_started_at = now
                pick.clock_expires_at = now + timedelta(seconds=draft.overtime_seconds)
                pick.version += 1
                await session.flush()
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.overtime_started",
                    payload={
                        "session_id": draft.id,
                        "pick_id": pick.id,
                        "draft_team_id": pick.draft_team_id,
                        "overtime_started_at": pick.overtime_started_at.isoformat(),
                        "clock_expires_at": pick.clock_expires_at.isoformat(),
                        "pick_version": pick.version,
                    },
                )
                await session.commit()
                return True

            pick_id = pick.id  # the rollback expires the row
            try:
                result = await self.selection.autopick(session, draft, pick, expected_version=pick.version)
            except Exception as exc:  # noqa: BLE001 — the loop must outlive one failed attempt
                await session.rollback()
                if not (isinstance(exc, ApiHTTPException) and exc.detail[0]["code"] in _LOST_RACE_CODES):
                    logger.exception("Draft autopick failed: session={} pick={}", session_id, pick_id)
                return False

            if result.blocked_reason and result.next_pick is None:
                # Nothing was picked (role shortage) — the block is the whole story.
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.blocked",
                    payload={
                        "session_id": draft.id,
                        "pick_id": result.pick.id,
                        "draft_team_id": result.pick.draft_team_id,
                        "blocked_reason": result.blocked_reason,
                    },
                )
            else:
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.autopicked",
                    payload={
                        "session_id": draft.id,
                        "pick_id": result.pick.id,
                        "draft_team_id": result.pick.draft_team_id,
                        "picked_player_id": result.pick.picked_player_id,
                        # A trace, not a signal: no consumer reads it
                        # (draft-logic branches on event_type).
                        "autopick_reason": "timeout",
                    },
                )
            if result.completed:
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.completed",
                    payload={"session_id": draft.id, "status": draft.status},
                )
            elif result.blocked_reason and result.next_pick is not None:
                # The pick landed, but the next round re-seated the teams and the
                # draft is paused: no pick_started, it would flip clients to live.
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.blocked",
                    payload={
                        "session_id": draft.id,
                        "pick_id": result.next_pick.id,
                        "draft_team_id": result.next_pick.draft_team_id,
                        "blocked_reason": result.blocked_reason,
                    },
                )
            elif result.next_pick is not None:
                await draft_rt.publish_draft_event(
                    session,
                    draft_session=draft,
                    event_type="draft.pick_started",
                    payload={
                        "session_id": draft.id,
                        "pick_id": result.next_pick.id,
                        "draft_team_id": result.next_pick.draft_team_id,
                        "clock_expires_at": result.next_pick.clock_expires_at.isoformat()
                        if result.next_pick.clock_expires_at
                        else None,
                    },
                )
            await session.commit()
            return True

    async def _renewer(self, redis: Redis, token) -> None:
        while True:
            await asyncio.sleep(RENEW_INTERVAL_SECONDS)
            if not await renew_distributed_lock(redis, token, ttl_seconds=LOCK_TTL_SECONDS):
                return  # lost ownership

    async def _read_clock_state(self, session_factory: SessionFactory, session_id: int) -> tuple[str, datetime | None]:
        async with session_factory() as session:
            draft = await self.sessions_repo.get(session, session_id)
            if draft is None:
                return DraftStatus.CANCELLED.value, None
            expires = None
            if draft.status == DraftStatus.LIVE.value and draft.current_pick_id:
                pick = await self.picks_repo.get(session, draft.current_pick_id)
                expires = pick.clock_expires_at if pick else None
            return draft.status, expires

    async def clock_loop(self, session_factory: SessionFactory, redis: Redis, session_id: int) -> None:
        try:
            token = await acquire_distributed_lock(
                redis, lock_key(session_id), ttl_seconds=LOCK_TTL_SECONDS, acquire_timeout_seconds=0.5
            )
        except DistributedLockUnavailable:
            return  # another worker owns this session's clock

        renew_task = asyncio.create_task(self._renewer(redis, token))
        pubsub = redis.pubsub()
        await pubsub.subscribe(control_channel(session_id))
        try:
            while not renew_task.done():
                status, expires = await self._read_clock_state(session_factory, session_id)
                if status in (DraftStatus.COMPLETED.value, DraftStatus.CANCELLED.value):
                    break
                sleep_s = (
                    float(RENEW_INTERVAL_SECONDS)
                    if status == DraftStatus.PAUSED.value
                    else compute_sleep_seconds(expires, datetime.now(UTC))
                )
                nudged = await _wait_for_nudge(pubsub, sleep_s)
                if nudged:
                    continue  # state changed (manual pick / pause) — re-read
                if status == DraftStatus.LIVE.value and expires is not None:
                    if not await self.fire_autopick_if_expired(session_factory, session_id):
                        await _wait_for_nudge(pubsub, AUTOPICK_RETRY_SECONDS)
        except Exception:  # noqa: BLE001
            logger.exception("Draft clock loop error", session_id=session_id)
        finally:
            renew_task.cancel()
            with contextlib.suppress(Exception):
                await pubsub.unsubscribe(control_channel(session_id))
                await pubsub.aclose()
            with contextlib.suppress(Exception):
                await release_distributed_lock(redis, token)

    async def draft_clock_supervisor(self, session_factory: SessionFactory, redis: Redis) -> None:
        """Discover LIVE sessions and spawn a (lock-guarded) clock loop for each."""
        spawned: dict[int, asyncio.Task] = {}
        pubsub = None
        with contextlib.suppress(Exception):
            pubsub = redis.pubsub()
            await pubsub.subscribe(SUPERVISOR_CONTROL_CHANNEL)
        while True:
            has_live = True  # on poll failure keep the fast interval
            try:
                async with session_factory() as session:
                    live_ids = await self.sessions_repo.list_live_ids(session)
                has_live = bool(live_ids)
                for sid in live_ids:
                    task = spawned.get(sid)
                    if task is None or task.done():
                        spawned[sid] = asyncio.create_task(self.clock_loop(session_factory, redis, sid))
            except Exception:  # noqa: BLE001
                logger.exception("Draft clock supervisor poll failed")
            interval = float(SUPERVISOR_POLL_SECONDS if has_live else SUPERVISOR_IDLE_POLL_SECONDS)
            if pubsub is not None:
                # A start/resume nudge cuts the idle interval short.
                await _wait_for_nudge(pubsub, interval)
            else:
                await asyncio.sleep(interval)


draft_clock_service = DraftClockService()
