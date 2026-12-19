"""Out-of-band refresh of the ``stats.mv_entity_global_stats`` materialized view.

The global per-(hero, stat) comparison on ``GET /users/{id}/heroes`` is
precomputed into a materialized view (see migration ``stats01``). The heavy
aggregation runs here, off the request path: inside a web request it blows past
``statement_timeout`` on a cache miss.

Trigger model — debounced, event-driven:
  * stats-worker startup populates the view only when it is unpopulated (a rebuild ``WITH NO DATA``). A populated
    view survives a deploy, and the events the worker missed while down are still queued; a full refresh on every
    start cost 1.5-3 minutes of disk-bound aggregation that evicted the read caches of the fresh deploy;
  * every ``tournament.standings`` invalidation requests a refresh, throttled to at most
    one per cooldown window so a burst of events coalesces into a single refresh; a change
    inside the window leaves a pending marker and is refreshed once the window closes.

The refresh is scheduled as a background task (never blocks the event consumer),
runs with ``statement_timeout`` disabled and ``work_mem`` raised for its
transaction, and is guarded by a Postgres advisory lock so two refreshers never
collide. The debounce window lives in the shared Redis so it holds across
scaled-out replicas and across deploys.
"""

from __future__ import annotations

import asyncio
from contextlib import suppress
from typing import Any

import sqlalchemy as sa

from src.core.clients import realtime_redis

__all__ = ("HeroStatsRefresher", "hero_stats_refresh_service")

_MV_QUALNAME = "stats.mv_entity_global_stats"
# Arbitrary constant advisory-lock key, unique to this refresh.
_ADVISORY_LOCK_KEY = 0x6865726F5F6756
# Debounce window: collapse a burst of change events into a single refresh.
# Global per-hero stats do not need minute-level freshness.
_REFRESH_COOLDOWN_SECONDS = 3600
# Cooldown marker, shared by every stats-worker replica. Not in the read-cache database: ``serve_rpc.py`` (and
# app-service) FLUSHDB it on every start, which reopened the window on each deploy.
_COOLDOWN_KEY = "stats:hero_global_stats:refresh_cooldown"
# Set by a change that arrived inside the cooldown: the view owes one refresh once the window closes.
_PENDING_KEY = "stats:hero_global_stats:refresh_pending"

# Keep references to in-flight refresh tasks so they aren't garbage-collected.
# Process-wide on purpose: the anchor must outlive any single refresher instance.
_background_tasks: set[asyncio.Task[Any]] = set()


class HeroStatsRefresher:
    async def refresh(self, session: Any, *, only_if_unpopulated: bool = False) -> bool:
        """Run ``REFRESH MATERIALIZED VIEW`` for the hero global-stats view.

        Returns ``True`` if this call performed the refresh, ``False`` if another
        refresh already held the advisory lock, or the view is populated and
        ``only_if_unpopulated`` asked to skip it. Uses ``CONCURRENTLY`` once the view
        is populated (no read lock). Migration populates it initially; a runtime
        rebuild marked ``WITH NO DATA`` needs a plain refresh before concurrent
        refreshes can resume. Missing views and refresh failures propagate.
        """
        # Heavy offline aggregation — lift the per-statement timeout for this txn.
        # All values interpolated below are module constants (never user input);
        # they are inlined rather than bound because ``:name::cast`` confuses the
        # text() bind-parser and ``to_regclass`` returns NULL (not an error) when the
        # view has not been created yet.
        await session.execute(sa.text("SET LOCAL statement_timeout = 0"))
        # ``work_mem`` caps each plan node separately, and the sort and the
        # materialization over the ~4.3M-row ``eligible`` CTE each need ~300-400 MB
        # in memory; 768 MB keeps both resident. Only one such transaction runs at a
        # time (advisory lock below), so it cannot multiply across sessions the way a
        # global bump would.
        await session.execute(sa.text("SET LOCAL work_mem = '768MB'"))
        # Keep the offline aggregation's hash-join policy local to this transaction.
        await session.execute(sa.text("SET LOCAL enable_nestloop = off"))
        got_lock = (await session.execute(sa.text(f"SELECT pg_try_advisory_xact_lock({_ADVISORY_LOCK_KEY})"))).scalar()
        if not got_lock:
            return False
        populated = (
            await session.execute(
                sa.text(f"SELECT relispopulated FROM pg_class WHERE oid = to_regclass('{_MV_QUALNAME}')")
            )
        ).scalar()
        if populated and only_if_unpopulated:
            return False
        concurrently = "CONCURRENTLY " if populated else ""
        await session.execute(sa.text(f"REFRESH MATERIALIZED VIEW {concurrently}{_MV_QUALNAME}"))
        await session.commit()
        return True

    async def _run_refresh(self, session_maker: Any, logger: Any) -> None:
        try:
            # Cross-replica debounce: atomic SET NX EX, first claimant in the window wins.
            if not await realtime_redis.set(_COOLDOWN_KEY, 1, ex=_REFRESH_COOLDOWN_SECONDS, nx=True):
                await self._refresh_when_window_closes(session_maker, logger)
                return
            async with session_maker() as session:
                await self.refresh(session)
        except Exception:
            logger.exception("hero global-stats materialized view refresh failed")
            # Release the window so a transient failure retries on the next event
            # instead of leaving the view stale for a full cooldown.
            with suppress(Exception):
                await realtime_redis.delete(_COOLDOWN_KEY)

    async def _refresh_when_window_closes(self, session_maker: Any, logger: Any) -> None:
        """A change inside the cooldown is not dropped: one waiter (the ``SET NX`` winner across replicas) sleeps out
        the window and refreshes then. The marker outlives a worker that stops while waiting; startup picks it up."""
        if not await realtime_redis.set(_PENDING_KEY, 1, ex=2 * _REFRESH_COOLDOWN_SECONDS, nx=True):
            return
        await asyncio.sleep(max(await realtime_redis.pttl(_COOLDOWN_KEY), 0) / 1000 + 1)
        await realtime_redis.delete(_PENDING_KEY)
        await self._run_refresh(session_maker, logger)

    async def _populate_if_unpopulated(self, session_maker: Any, logger: Any) -> None:
        try:
            async with session_maker() as session:
                await self.refresh(session, only_if_unpopulated=True)
            # A trailing refresh whose waiter stopped with the previous worker.
            if await realtime_redis.delete(_PENDING_KEY):
                await self._run_refresh(session_maker, logger)
        except Exception:
            logger.exception("hero global-stats materialized view populate failed")

    def request_refresh(self, session_maker: Any, logger: Any) -> None:
        """Debounced, non-blocking refresh request (call on data-change events / startup).

        Runs as a background task so it never blocks the caller (the event consumer).
        The task claims the cooldown window in Redis first, so a burst of events —
        across every replica — coalesces into a single refresh; the advisory lock in
        :meth:`refresh` is the final guard against overlap.
        """
        self._spawn(self._run_refresh(session_maker, logger))

    def request_populate(self, session_maker: Any, logger: Any) -> None:
        """Non-blocking startup check: populate the view if it is unpopulated, else do nothing.

        Bypasses the cooldown: an unpopulated view fails every read until it is built.
        """
        self._spawn(self._populate_if_unpopulated(session_maker, logger))

    @staticmethod
    def _spawn(coro: Any) -> None:
        task = asyncio.create_task(coro)
        _background_tasks.add(task)
        task.add_done_callback(_background_tasks.discard)


hero_stats_refresh_service = HeroStatsRefresher()
