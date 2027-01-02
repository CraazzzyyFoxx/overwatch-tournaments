import asyncio
import contextlib
import json
from typing import Any

from faststream import FastStream
from faststream.rabbit import Channel
from faststream.rabbit.annotations import RabbitMessage
from pydantic import ValidationError
from redis.asyncio import Redis

from shared.messaging.config import BALANCER_JOBS_DLQ, BALANCER_JOBS_QUEUE
from shared.messaging.outbox import drain_outbox
from shared.messaging.topology import declare_dead_letter_queue
from shared.observability import (
    Readiness,
    make_rabbit_broker,
    setup_logging,
    setup_sentry,
    setup_tracing,
    start_worker_metrics_server,
)
from shared.quota import close as close_quota
from shared.quota import configure as configure_quota
from shared.schemas.events import BalancerJobEvent
from shared.services.realtime import configure_realtime
from shared.services.scheduler import IntervalScheduler
from src.core import db
from src.core.caching import configure_cache
from src.core.config import config
from src.core.job_store import close_job_store
from src.rpc import admin as rpc_admin
from src.rpc import binary as rpc_binary
from src.rpc import config as rpc_config
from src.rpc import custom as rpc_custom
from src.rpc import draft as rpc_draft
from src.rpc import jobs as rpc_jobs
from src.rpc import players as rpc_players
from src.rpc import prefs as rpc_prefs
from src.rpc import ranks as rpc_ranks
from src.rpc import round_teams as rpc_round_teams
from src.services.balancer.jobs import execute_balance_job
from src.services.bot_lobby import shutdown_scheduler as shutdown_bot_lobby_poll
from src.services.bot_lobby import start_scheduler as start_bot_lobby_poll
from src.services.draft.board import configure_prewarm as configure_draft_prewarm
from src.services.draft.clock import draft_clock_service

logger = setup_logging(
    service_name="balancer-svc",
    log_level=config.log_level,
    logs_root_path=config.logs_root_path,
    json_output=config.json_logging,
)

broker = make_rabbit_broker(config.rabbitmq_url, logger=logger, prefetch_count=config.rpc_prefetch_count)
app = FastStream(broker)
# ``GET /health`` on the metrics port: unready until the consumers run, again once shutdown begins.
readiness = Readiness(broker)

# The cashews singleton is process-global with no default backend; configure it
# before any RPC read path hits the cache.
configure_cache()
# Same reason, same place: the realtime rail is a process-global too, and every
# `emit` in this worker is a no-op until it knows where to publish. It also
# routes the shared cache generations: an export's commit bumps them, so the
# tournament/app caches of what it wrote miss before its reply leaves.
configure_realtime(redis_url=config.redis_url)
# Quota policy lives in the ``quota`` schema and consumption in Redis; the gate
# needs both before the first metered RPC. Its own session factory, not the
# handler's: ``balance_inline`` deliberately touches no Postgres of its own.
configure_quota(
    session_factory=db.async_session_maker,
    redis_url=config.redis_url,
    enabled=config.quota_enabled,
    edge_workspace_metering=config.quota_edge_workspace_metering,
)
# Every committed draft board state is built at once, before the room's re-reads ask for it.
configure_draft_prewarm(db.async_session_maker)

rpc_config.register(broker, logger)
rpc_admin.register(broker, logger)
rpc_binary.register(broker, logger)
rpc_draft.register(broker, logger)
# jobs.create publishes to the job queue this same worker consumes below.
rpc_jobs.register(broker, logger)
rpc_custom.register(broker, logger)
rpc_players.register(broker, logger)
# Read-only admin view of every rank value in the workspace, all layers flat.
rpc_ranks.register(broker, logger)
# The host's own solver knobs, which every mix they host balances with.
rpc_prefs.register(broker, logger)
# The teams of an individual Swiss round, for tournament-service's round generation (internal subject).
rpc_round_teams.register(broker, logger)


# Balance jobs run for minutes (MOO solver); isolate them from the RPC channel.
_JOBS_CHANNEL = Channel(prefetch_count=2)

# The relay for this service's own outbox rows (pickup_mix_changed, discord
# commands, cache invalidations): written in the mutation's transaction,
# published from here.
_outbox_scheduler = IntervalScheduler(job_id="event_outbox_drain", label="Outbox drain", logger=logger)


def _decode_balancer_message(message: Any) -> Any:
    body = getattr(message, "body", None)

    if isinstance(body, bytes):
        return json.loads(body.decode("utf-8"))

    if isinstance(body, bytearray):
        return json.loads(bytes(body).decode("utf-8"))

    return body


@app.on_startup
async def setup_worker_observability() -> None:
    await broker.connect()
    # The job queue dead-letters here; without the declaration a poison or
    # expired message routes to a non-existent queue and vanishes.
    await declare_dead_letter_queue(broker, BALANCER_JOBS_DLQ)
    setup_sentry(
        dsn=config.sentry_dsn,
        traces_sample_rate=config.sentry_traces_sample_rate,
        profiles_sample_rate=config.sentry_profiles_sample_rate,
        service_name="balancer-svc",
        enable_logs=config.sentry_enable_logs,
        logs_level=config.sentry_logs_level,
        enable_metrics=config.sentry_enable_metrics,
        environment=config.environment,
        release=config.sentry_release,
        http_proxy=config.sentry_http_proxy_url,
        https_proxy=config.sentry_https_proxy_url,
    )
    setup_tracing(
        service_name="balancer-svc",
        otlp_endpoint=config.otlp_endpoint,
        enabled=config.tracing_enabled,
        sampler_name=config.otel_traces_sampler,
        sampler_arg=config.otel_traces_sampler_arg,
        environment=config.environment,
        release=config.sentry_release,
        engine=db.async_engine,
    )
    readiness.bind()
    start_worker_metrics_server(
        config.worker_metrics_port,
        service="balancer-svc",
        engines={"main": db.async_engine},
        ready=readiness,
    )
    _outbox_scheduler.start(drain_outbox, seconds=1, args=(db.async_session_maker, broker))
    logger.info("Balancer worker started")


# The clock supervisor outlives every message, so its handle and its Redis
# client are module-level: asyncio holds only a weak reference to a task, and
# shutdown must cancel it before the loop closes, or its in-flight asyncpg
# connection unwinds on a dead loop.
_draft_clock_task: asyncio.Task[None] | None = None
_draft_clock_redis: Redis | None = None


@app.on_startup
async def start_draft_clock() -> None:
    global _draft_clock_task, _draft_clock_redis
    # Single server-authoritative clock owner per LIVE draft (guarded by a Redis
    # lock inside the loop, so multiple worker replicas are safe).
    _draft_clock_redis = Redis.from_url(config.redis_url, decode_responses=True)
    _draft_clock_task = asyncio.create_task(
        draft_clock_service.draft_clock_supervisor(db.async_session_maker, _draft_clock_redis)
    )
    logger.info("Draft clock supervisor started")


# The poll's Redis client: its leader lease, so one replica asks the game source per tick.
_bot_lobby_redis: Redis | None = None


@app.on_startup
async def start_bot_lobby_poller() -> None:
    global _bot_lobby_redis
    # Parties still waiting for their match id are asked after every minute, whether or not the source's callback
    # can reach this site.
    _bot_lobby_redis = Redis.from_url(config.redis_url, decode_responses=True)
    start_bot_lobby_poll(redis=_bot_lobby_redis)


@app.after_startup
async def serve_worker() -> None:
    readiness.serving(True)


@app.on_shutdown
async def stop_background_work() -> None:
    readiness.serving(False)
    _outbox_scheduler.shutdown()

    # Stop the clock BEFORE the engine goes: cancelling it lets its session unwind
    # on a live loop instead of being torn down after the loop is gone.
    if _draft_clock_task is not None:
        _draft_clock_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await _draft_clock_task
    if _draft_clock_redis is not None:
        await _draft_clock_redis.aclose()
    shutdown_bot_lobby_poll()
    if _bot_lobby_redis is not None:
        await _bot_lobby_redis.aclose()


@app.after_shutdown
async def close_rpc_clients() -> None:
    # Only once broker.stop() has let the in-flight handlers finish: they use these.
    # Gracefully close the draft realtime Redis client (worker-lifetime singleton).
    await rpc_draft.close()

    # Job-store and quota Redis clients are process-global singletons (see
    # get_job_store/shared.quota.configure); close them explicitly or every
    # worker restart leaks a connection.
    await close_job_store()
    await close_quota()
    await db.async_engine.dispose()


@broker.subscriber(BALANCER_JOBS_QUEUE, decoder=_decode_balancer_message, channel=_JOBS_CHANNEL)
async def process_balancer_job(data: dict, msg: RabbitMessage) -> None:
    try:
        event = BalancerJobEvent.model_validate(data)
    except ValidationError as exc:
        logger.error(f"Invalid balancer job payload: {exc}")
        return

    try:
        await execute_balance_job(event.job_id)
        logger.success(f"Balancer job completed: {event.job_id}")
    except Exception as exc:  # pragma: no cover - defensive worker guard
        logger.exception(f"Balancer job failed ({event.job_id}): {exc}")
        raise
