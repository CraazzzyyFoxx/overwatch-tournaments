"""Headless worker for tournament stream live-status, POV VOD chronology and the communities' OBS broadcasts.

Hosts every ``rpc.stream.*`` subscriber (the public tournament-streams and VOD
chronology reads, the admin re-poll and poller health, the broadcast's state,
controls and styles) and runs the APScheduler
Twitch poll tick — live poll plus VOD sync — in the same process. One process is
enough: the tick is Redis leader-locked, so extra replicas add RPC capacity
without multi-firing the poller.

Live status lives in Redis (``stream:live:{tournament_id}``) with a TTL. The
service owns one Postgres schema, ``stream``: the poll tick records each live
POV broadcast in ``stream.session`` and resolves its VOD there, and the
``stream.cast_*`` tables hold the broadcasts. Everything it reads from
``tournament.*`` / ``players.*`` / ``balancer.*`` / ``encounter.*`` / ``stats.*``
is read-only; outside its schema it writes an audit entry for the admin re-poll
and the ``notification`` rows (with their outbox events) that tell two teams
their match is next on air.

Run with: ``faststream run serve:app``.
"""

from faststream import FastStream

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
from src.core import clients, config, db
from src.rpc import admin as rpc_admin
from src.rpc import cast as rpc_cast
from src.rpc import cast_styles as rpc_cast_styles
from src.rpc import reads as rpc_reads
from src.services import scheduler as poll_scheduler

logger = setup_logging(
    service_name="stream-svc",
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

# The poll tick stages its stream.updated / tournament.streams events through
# shared/services/realtime, which has no settings of its own.
configure_realtime(redis_url=str(config.settings.redis_url))

# The admin re-poll is metered, so the gate needs its policy source (the ``quota``
# schema) and its counters (Redis) before the first RPC. The handler's session
# factory reaches the shared database, so it is the right one to hand over.
configure_quota(
    session_factory=db.async_session_maker,
    redis_url=str(config.settings.redis_url),
    enabled=config.settings.quota_enabled,
    edge_workspace_metering=config.settings.quota_edge_workspace_metering,
)

rpc_reads.register(broker, logger)
rpc_admin.register(broker, logger)
rpc_cast.register(broker, logger)
rpc_cast_styles.register(broker, logger)


@app.on_startup
async def start_worker() -> None:
    await broker.connect()
    setup_sentry(
        dsn=config.settings.sentry_dsn,
        traces_sample_rate=config.settings.sentry_traces_sample_rate,
        profiles_sample_rate=config.settings.sentry_profiles_sample_rate,
        service_name="stream-svc",
        enable_logs=config.settings.sentry_enable_logs,
        logs_level=config.settings.sentry_logs_level,
        enable_metrics=config.settings.sentry_enable_metrics,
        environment=config.settings.environment,
        release=config.settings.sentry_release,
        http_proxy=config.settings.sentry_http_proxy_url,
        https_proxy=config.settings.sentry_https_proxy_url,
    )
    setup_tracing(
        service_name="stream-svc",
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
        service="stream-svc",
        engines={"main": db.async_engine},
        ready=readiness,
    )
    if clients.s3_client is not None:
        await clients.s3_client.start()
    # Periodic Twitch live-status poll (Redis leader-locked across replicas,
    # admin-settings-gated — no-ops while `stream.collection.enabled` is false).
    poll_scheduler.start_scheduler()
    logger.info("Stream service (stream-svc) started")


@app.after_startup
async def serve_worker() -> None:
    readiness.serving(True)


@app.on_shutdown
async def stop_worker() -> None:
    readiness.serving(False)
    poll_scheduler.shutdown_scheduler()


@app.after_shutdown
async def close_clients() -> None:
    # Only once broker.stop() has let the in-flight handlers finish: they use it.
    if clients.s3_client is not None:
        await clients.s3_client.close()
