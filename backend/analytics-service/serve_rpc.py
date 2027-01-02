"""Lightweight headless RPC worker for analytics reads + job-control.

Hosts every ``rpc.analytics.*`` subscriber (public/auth reads, light
mutations, and job-control that enqueues to the heavy worker). The heavy ML
compute stays in ``serve.py`` (``analytics-worker``); this process must NOT
import ``serve`` or subscribe to the ``ANALYTICS_*`` job queues, or those
queues would be double-owned (messages would round-robin between processes).

Run with: ``faststream run serve_rpc:app``.
"""

from faststream import FastStream

from shared.messaging.outbox import drain_outbox
from shared.observability import (
    Readiness,
    make_rabbit_broker,
    setup_logging,
    setup_sentry,
    setup_tracing,
    start_worker_metrics_server,
)
from shared.quota import configure as configure_quota
from shared.services.realtime import configure_realtime
from shared.services.scheduler import IntervalScheduler
from src.core import config, db
from src.rpc import jobs_control, mutations
from src.rpc import reads as rpc_reads

logger = setup_logging(
    service_name="analytics-svc",
    log_level=config.settings.log_level,
    logs_root_path=config.settings.logs_root_path,
    json_output=config.settings.json_logging,
)

broker = make_rabbit_broker(
    config.settings.rabbitmq_url, logger=logger, prefetch_count=config.settings.rpc_prefetch_count
)
app = FastStream(broker)
# ``GET /health`` on the metrics port: unready until the consumers run, again once shutdown begins.
readiness = Readiness(broker)

# Separate process from the heavy worker, so it configures the realtime rail
# independently -- job-control mutations stage events on their own sessions.
configure_realtime(redis_url=str(config.settings.redis_url))

# Quota policy lives in the ``quota`` schema, consumption in Redis; the gate needs
# both before the first metered RPC (train/infer/recalculate all land here). Same
# Redis as the realtime rail -- separate logical key namespaces, one connection
# pool per process.
configure_quota(
    session_factory=db.async_session_maker,
    redis_url=str(config.settings.redis_url),
    enabled=config.settings.quota_enabled,
    edge_workspace_metering=config.settings.quota_edge_workspace_metering,
)

# Typed read + mutation + job-control RPC methods served by the gateway
# (rpc.analytics.*). The heavy job queues are NOT registered here.
rpc_reads.register(broker, logger)
mutations.register(broker, logger)
jobs_control.register(broker, logger)

# Job-control writes the dispatch events as outbox rows; this process relays them.
_outbox_drain = IntervalScheduler(job_id="event_outbox_drain", label="Outbox drain", logger=logger)


@app.on_startup
async def start_worker() -> None:
    await broker.connect()
    setup_sentry(
        dsn=config.settings.sentry_dsn,
        traces_sample_rate=config.settings.sentry_traces_sample_rate,
        profiles_sample_rate=config.settings.sentry_profiles_sample_rate,
        service_name="analytics-svc",
        enable_logs=config.settings.sentry_enable_logs,
        logs_level=config.settings.sentry_logs_level,
        enable_metrics=config.settings.sentry_enable_metrics,
        environment=config.settings.environment,
        release=config.settings.sentry_release,
        http_proxy=config.settings.sentry_http_proxy_url,
        https_proxy=config.settings.sentry_https_proxy_url,
    )
    setup_tracing(
        service_name="analytics-svc",
        otlp_endpoint=config.settings.otlp_endpoint,
        enabled=config.settings.tracing_enabled,
        sampler_name=config.settings.otel_traces_sampler,
        sampler_arg=config.settings.otel_traces_sampler_arg,
        environment=config.settings.environment,
        release=config.settings.sentry_release,
        engine=db.async_engine,
    )
    readiness.bind()
    start_worker_metrics_server(
        config.settings.worker_metrics_port,
        service="analytics-svc",
        engines={"main": db.async_engine},
        ready=readiness,
    )
    _outbox_drain.start(drain_outbox, seconds=1, args=(db.async_session_maker, broker))
    logger.info("Analytics RPC service (analytics-svc) started")


@app.after_startup
async def serve_worker() -> None:
    readiness.serving(True)


@app.on_shutdown
async def stop_worker() -> None:
    readiness.serving(False)
    _outbox_drain.shutdown()
