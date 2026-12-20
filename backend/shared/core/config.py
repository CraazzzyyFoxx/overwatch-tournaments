import typing
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

__all__ = ("BaseServiceSettings",)


class BaseServiceSettings(BaseSettings):
    """Common settings shared across all microservices.

    Services extend this class and add their own specific fields::

        class Settings(BaseServiceSettings):
            redis_url: RedisDsn
            my_custom_field: str = "default"
    """

    model_config = SettingsConfigDict(
        env_file=(".env", ".env.prod"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Proxy (optional — supports http, socks5, shadowsocks via proxy sidecar)
    proxy_type: typing.Literal["http", "socks5", "shadowsocks"] | None = None
    proxy_ip: str | None = None
    proxy_port: int | None = None
    proxy_username: str | None = None
    proxy_password: str | None = None
    # shadowsocks: proxy sidecar exposes a local SOCKS5 port
    proxy_ss_local_host: str = "proxy"
    proxy_ss_local_port: int = 1080
    proxy_http_host: str = "proxy"
    proxy_http_port: int = 8080

    # Application
    version: str = "0.0.1"
    # Build identity, injected by CI/the image build (GIT_SHA). ``version`` is a
    # hand-maintained constant that has not moved from 0.0.1, so on its own it
    # cannot distinguish two deploys — which makes stale-image bugs (a service
    # running ahead of / behind its migrations) indistinguishable from real
    # defects in Sentry. See sentry_release below.
    git_sha: str | None = None
    environment: typing.Literal["development", "production", "staging"] = "development"

    # Postgres
    postgres_user: str
    postgres_password: str
    postgres_db: str
    postgres_host: str
    postgres_port: str | int

    # RabbitMQ consumer QoS: max unacked messages per consumer on the default
    # channel -- per subscriber, so a process with K subscribers can hold K x
    # this. The process-wide cap is the RPC concurrency gate:
    # ``make_rabbit_broker(prefetch_count=...)`` hands the same value to
    # ``shared.rpc.deadline.configure_rpc_concurrency``, bounding how many
    # deadline-carrying RPC handlers run at once. Env: RPC_PREFETCH_COUNT.
    rpc_prefetch_count: int = 16

    # Emergency off switch for the shared quota gate (``shared.quota``). Every
    # verdict becomes "allow" without touching policy rows, for the case where
    # the quota tables or Redis are the incident rather than the protection.
    # Per-operation disabling is a data change (``quota.operation.enabled``);
    # this one is the blunt instrument. Env: QUOTA_ENABLED.
    quota_enabled: bool = True
    # The gateway meters every REST request against its workspace's per-minute
    # bucket (``q:ws:{id}:rpm``) and enforces that ceiling at the edge. While on,
    # the enforcer leaves that bucket to the gateway instead of counting metered
    # calls into it a second time. Read by the gateway too (same env var, shared
    # common.env), so both sides must agree. Env: QUOTA_EDGE_WORKSPACE_METERING.
    quota_edge_workspace_metering: bool = False

    # Database pool
    db_pool_size: int = 10
    db_max_overflow: int = 20
    db_pool_timeout: int = 30
    db_pool_recycle: int = 1800
    db_pool_pre_ping: bool = True
    db_pool_use_lifo: bool = True
    db_connect_timeout: float = 10.0
    db_statement_timeout: int = 30000  # milliseconds
    # Connect through pgBouncer (transaction pooling): unique prepared-statement
    # names, statement_timeout applied per-transaction via SET LOCAL. The
    # client-side pool tuning above still applies.
    db_pgbouncer: bool = False
    # With db_pgbouncer, keep asyncpg's prepared-statement cache. Needs
    # pgBouncer >= 1.21 with max_prepared_statements > 0 (1.24+ defaults to
    # 200); false disables the cache for an older pooler or
    # max_prepared_statements = 0. Env: DB_PGBOUNCER_PREPARED_STATEMENTS.
    db_pgbouncer_prepared_statements: bool = True
    # Workload classes: every engine's sessions run with their class's work_mem (per sort or hash node; hashes get
    # hash_mem_multiplier times it). oltp bounds the short reads and writes; olap is for the large statistics
    # aggregates. DB_WORKLOAD is the class of the process's default engine (background workers run olap). stats-svc
    # runs its large aggregates on a second, olap engine whose pool of DB_OLAP_POOL_SIZE without overflow caps how many
    # of them one process runs at once, and so their memory. A unit Postgres rejects would fail every transaction, so
    # the values are checked here, at startup.
    db_workload: typing.Literal["oltp", "olap"] = "oltp"
    db_oltp_work_mem: typing.Annotated[str, Field(pattern=r"^[1-9][0-9]*(kB|MB|GB)$")] = "4MB"
    db_olap_work_mem: typing.Annotated[str, Field(pattern=r"^[1-9][0-9]*(kB|MB|GB)$")] = "32MB"
    db_olap_pool_size: typing.Annotated[int, Field(ge=1)] = 4

    # Logging
    log_level: str = "info"
    logs_root_path: str = "/logs" if Path("/logs").exists() else str(Path.cwd() / "logs")
    json_logging: bool = True

    # Seals the Discord/Twitch OAuth tokens kept in ``auth.oauth_connections`` (``shared.core.secretbox``):
    # base64url of 32 random bytes, the same value in every service reading them. Env: OAUTH_TOKEN_ENCRYPTION_KEY.
    oauth_token_encryption_key: str | None = None

    # S3 / MinIO (optional – only needed by services that use storage)
    s3_access_key: str | None = None
    s3_secret_key: str | None = None
    s3_endpoint_url: str | None = None
    s3_bucket_name: str = "aqt"
    s3_public_url: str | None = None  # e.g. "https://s3.example/aqt"

    # Observability
    sentry_dsn: str | None = None
    sentry_traces_sample_rate: float = 0.1
    sentry_profiles_sample_rate: float = 0.1
    sentry_http_proxy: str | None = None
    sentry_https_proxy: str | None = None
    sentry_enable_logs: bool = True
    sentry_logs_level: str = "INFO"
    sentry_enable_metrics: bool = True
    otlp_endpoint: str | None = None
    tracing_enabled: bool = False
    otel_traces_sampler: str = "parentbased_traceidratio"
    otel_traces_sampler_arg: float = 0.1
    worker_metrics_port: int | None = None

    @property
    def db_url_asyncpg(self) -> str:
        url = (
            f"{self.postgres_user}:{self.postgres_password}@"
            f"{self.postgres_host}:{self.postgres_port}/{self.postgres_db}"
        )
        return f"postgresql+asyncpg://{url}"

    @property
    def db_url(self) -> str:
        url = (
            f"{self.postgres_user}:{self.postgres_password}@"
            f"{self.postgres_host}:{self.postgres_port}/{self.postgres_db}"
        )
        return f"postgresql+psycopg://{url}"

    @property
    def proxy_url(self) -> str | None:
        """Build proxy URL based on proxy_type.

        - ``http``: ``http://user:pass@host:port``
        - ``socks5``: ``socks5://user:pass@host:port``
        - ``shadowsocks``: ``socks5://ss-local-host:ss-local-port``
          (shadowsocks client sidecar exposes a plain SOCKS5 interface)
        """
        if self.proxy_type is None:
            # Backwards compat: if legacy proxy_ip is set without proxy_type, assume http
            if self.proxy_ip:
                auth = ""
                if self.proxy_username and self.proxy_password:
                    auth = f"{self.proxy_username}:{self.proxy_password}@"
                return f"http://{auth}{self.proxy_ip}:{self.proxy_port}"
            return None

        if self.proxy_type == "shadowsocks":
            return f"socks5://{self.proxy_ss_local_host}:{self.proxy_ss_local_port}"

        # http or socks5
        if not self.proxy_ip:
            return None
        scheme = self.proxy_type  # "http" or "socks5"
        auth = ""
        if self.proxy_username and self.proxy_password:
            auth = f"{self.proxy_username}:{self.proxy_password}@"
        return f"{scheme}://{auth}{self.proxy_ip}:{self.proxy_port}"

    @property
    def proxy_http_url(self) -> str:
        return f"http://{self.proxy_http_host}:{self.proxy_http_port}"

    @property
    def sentry_http_proxy_url(self) -> str | None:
        if self.sentry_http_proxy:
            return self.sentry_http_proxy
        if self.proxy_type == "shadowsocks":
            return self.proxy_http_url
        return None

    @property
    def sentry_https_proxy_url(self) -> str | None:
        if self.sentry_https_proxy:
            return self.sentry_https_proxy
        return self.sentry_http_proxy_url

    @property
    def sentry_release(self) -> str:
        """Release identifier for Sentry events: ``<version>+<short sha>``.

        Falls back to ``version`` alone when GIT_SHA is not injected (local runs),
        so the SDK still gets a stable, non-empty release.
        """
        if not self.git_sha:
            return self.version
        return f"{self.version}+{self.git_sha[:12]}"
