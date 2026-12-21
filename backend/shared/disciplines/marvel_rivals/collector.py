"""Per-account Marvel Rivals rank collection. Share the request window with match imports."""

from __future__ import annotations

import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx
import sqlalchemy as sa
from faststream.rabbit import RabbitQueue
from loguru import logger
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from shared import models
from shared.clients.circuit_breaker import CircuitBreakerOpen
from shared.core import enums
from shared.core.social import PROVIDERS, SocialProvider
from shared.core.tournament_state import FINISHED_STATUSES
from shared.disciplines.marvel_rivals import ladder, quota, season
from shared.disciplines.marvel_rivals.client import api_key, marvel_rivals_client, settings
from shared.disciplines.marvel_rivals.quota import COOLDOWN_KEY
from shared.disciplines.marvel_rivals.ranks import DISCIPLINE
from shared.messaging.config import PLAYER_REFRESH_REQUESTED_ROUTING_KEY
from shared.observability import observe_scheduled_job, publish_message
from shared.observability.broker import require_broker
from shared.repository.ranks import (
    RankAccountStateRepository,
    RankFetchLogRepository,
    RankSnapshotRepository,
    compute_per_tick,
    jittered_interval,
    workspace_account_ids,
)
from shared.schemas.events import PlayerRefreshRequestedEvent
from shared.schemas.settings import RankCollectionConfig, RankCollectionScope
from shared.services.distributed_lock import (
    DistributedLockUnavailable,
    acquire_distributed_lock,
    release_distributed_lock,
)
from shared.services.scheduler import IntervalScheduler
from shared.services.settings_provider import settings_provider

__all__ = (
    "COOLDOWN_KEY",
    "DISCIPLINE",
    "FETCH_PRIORITY_QUEUE",
    "FETCH_QUEUE",
    "INVALID_UID_ERROR",
    "OWNED_DLQS",
    "PLAYER_REFRESH_QUEUE",
    "PRIVATE_PROFILE_ERROR",
    "REQUESTS_PER_FETCH",
    "SETTINGS_KEY",
    "UNRANKED",
    "AccountRank",
    "MarvelRivalsFetchRequest",
    "MarvelRivalsRankCollectionConfig",
    "account_rank",
    "changed_rank",
    "collection_config",
    "configure",
    "enqueue_fetch",
    "ensure_state",
    "handle_player_refresh",
    "is_private",
    "mark_failure",
    "mark_invalid",
    "mark_not_found",
    "mark_ok",
    "process_fetch",
    "profile_seasons",
    "rank_client",
    "run_collection_tick",
    "run_fetch_log_purge",
    "shutdown_scheduler",
    "start_scheduler",
    "trigger_collection",
)

SETTINGS_KEY = "marvel_rivals.rank_collection"
TICK_SECONDS = 60
LEADER_LOCK_KEY = "marvel_rivals_rank:scheduler:leader"
PENDING_TTL_SECONDS = 15 * 60
INFLIGHT_TTL_SECONDS = 180
NOT_FOUND_INTERVAL_FACTOR = 8
MAX_BACKOFF_SECONDS = 6 * 60 * 60
MANUAL_PRIORITY_TIER = 2
FETCH_LOG_RETENTION = timedelta(days=7)
INVALID_UID_ERROR = "invalid marvel rivals uid"
PRIVATE_PROFILE_ERROR = "private profile"
REQUESTS_PER_FETCH = 2
_INACTIVE_TOURNAMENT_STATUSES = tuple(sorted(status.value for status in FINISHED_STATUSES))


def _queue(name: str, routing_key: str | None = None) -> RabbitQueue:
    arguments = {"x-dead-letter-exchange": "dlx", "x-dead-letter-routing-key": f"{name}.dlq", "x-message-ttl": 600000}
    if routing_key is None:
        return RabbitQueue(name, durable=True, arguments=arguments)
    return RabbitQueue(name, durable=True, routing_key=routing_key, arguments=arguments)


FETCH_QUEUE = _queue("marvel_rivals_rank_fetch")
FETCH_PRIORITY_QUEUE = _queue("marvel_rivals_rank_fetch_priority")
PLAYER_REFRESH_QUEUE = _queue("marvel_rivals_rank_player_refresh", PLAYER_REFRESH_REQUESTED_ROUTING_KEY)
#: Every queue the module consumes dead-letters; nothing else would declare or bind these.
OWNED_DLQS = tuple(
    RabbitQueue(f"{queue.name}.dlq", durable=True)
    for queue in (FETCH_QUEUE, FETCH_PRIORITY_QUEUE, PLAYER_REFRESH_QUEUE)
)

_states = RankAccountStateRepository()
_logs = RankFetchLogRepository()
_snapshots = RankSnapshotRepository()
rank_client = marvel_rivals_client()


class MarvelRivalsRankCollectionConfig(RankCollectionConfig):
    enabled: bool = True
    interval_seconds: int = Field(default=21_600, ge=60, le=86_400)
    rate_limit_per_minute: int = Field(
        default_factory=lambda: max(REQUESTS_PER_FETCH, settings().marvel_rivals_requests_per_minute // 2),
        ge=REQUESTS_PER_FETCH,
        le=6000,
    )
    scope: RankCollectionScope = "registrations_only"
    season_key: str | None = Field(default=None, pattern=r"^[0-9]{1,12}$")


async def collection_config(session: AsyncSession) -> MarvelRivalsRankCollectionConfig:
    raw = await settings_provider.get_setting_value(session, SETTINGS_KEY)
    try:
        return MarvelRivalsRankCollectionConfig.model_validate(raw)
    except ValidationError as exc:
        logger.warning("invalid {} settings, using defaults: {}", SETTINGS_KEY, exc)
        return MarvelRivalsRankCollectionConfig()


# -------------------------------------------------------------------------------------------------- process wiring

_session_factory: Any | None = None
_broker: Any | None = None
_warned_missing_api_key = False


def configure(*, session_factory: Any, redis: Any, broker: Any | None = None) -> None:
    global _session_factory, _broker
    _session_factory = session_factory
    quota.configure(redis)
    if broker is not None:
        _broker = broker


def _sessions() -> Any:
    if _session_factory is None:
        raise RuntimeError("Marvel Rivals rank collector is not configured")
    return _session_factory


def _now() -> datetime:
    return datetime.now(UTC)


# -------------------------------------------------------------------------------------------------- pure decisions


@dataclass(frozen=True, slots=True)
class AccountRank:
    division: str | None
    tier: int | None
    lp: int | None
    wins: int | None
    season: int | None
    rank_value: int | None
    is_ranked: bool


UNRANKED = AccountRank(None, None, None, None, None, None, False)


def profile_seasons(profile: Mapping[str, Any]) -> Mapping[str, Any]:
    node = profile
    for key in ("player", "info", "rank_game_season"):
        child = node.get(key)
        if not isinstance(child, Mapping):
            return {}
        node = child
    return node


def is_private(profile: Mapping[str, Any]) -> bool:
    return profile.get("isPrivate") is True


def account_rank(selected: tuple[int, Mapping[str, Any]] | None) -> AccountRank:
    if selected is None:
        return UNRANKED
    key, entry = selected
    level, score = entry.get("level"), entry.get("rank_score")
    if type(level) is not int or type(score) not in (int, float) or not math.isfinite(score):
        return UNRANKED
    tier = ladder.tier_of_level(level)
    if tier is None:
        return UNRANKED
    wins = entry.get("win_count")
    return AccountRank(
        tier.native_division,
        tier.native_tier,
        int(score),
        wins if type(wins) is int else None,
        key,
        ladder.rank_value(level, score),
        True,
    )


def changed_rank(observed: AccountRank, latest: AccountRank | None) -> AccountRank | None:
    """The row to append, if any: a rank that differs from the last row; unranked only when it ends a ranked series."""
    if observed.is_ranked:
        return observed if observed != latest else None
    return observed if latest is not None and latest.is_ranked else None


def mark_ok(state: Any, *, now: datetime, config: RankCollectionConfig) -> None:
    state.status = enums.RankCollectionStatus.ok.value
    state.last_checked_at = state.last_success_at = now
    state.consecutive_failures = 0
    state.last_error = None
    state.next_eligible_at = now + timedelta(seconds=jittered_interval(config.interval_seconds, config.jitter_fraction))


def mark_not_found(state: Any, *, now: datetime, config: RankCollectionConfig) -> None:
    state.status = enums.RankCollectionStatus.not_found.value
    state.last_checked_at = now
    state.consecutive_failures = 0
    state.last_error = None
    state.next_eligible_at = now + timedelta(
        seconds=jittered_interval(config.interval_seconds * NOT_FOUND_INTERVAL_FACTOR, config.jitter_fraction)
    )


def mark_failure(
    state: Any, *, now: datetime, config: RankCollectionConfig, status: str, error: str | None, transient: bool
) -> None:
    """Exponential backoff; only a permanent failure (a malformed UID) counts toward ``disabled``."""
    state.last_checked_at = now
    state.last_error = (error or "")[:2000] or None
    state.consecutive_failures = (state.consecutive_failures or 0) + 1
    if not transient and state.consecutive_failures >= config.max_consecutive_failures:
        state.status = enums.RankCollectionStatus.disabled.value
        state.next_eligible_at = None
        return
    # Capped exponent: a transient outage drives the count arbitrarily high and never disables.
    backoff = min(config.backoff_base_seconds * (2 ** min(state.consecutive_failures - 1, 16)), MAX_BACKOFF_SECONDS)
    state.status = str(status)
    state.next_eligible_at = now + timedelta(seconds=backoff)


def mark_invalid(state: Any, *, now: datetime, config: RankCollectionConfig) -> None:
    mark_failure(
        state,
        now=now,
        config=config,
        status=enums.RankCollectionStatus.error.value,
        error=INVALID_UID_ERROR,
        transient=False,
    )


# -------------------------------------------------------------------------------------------------- DB helpers


async def ensure_state(
    session: AsyncSession, social_account_id: int, uid: str, *, priority_tier: int = 0
) -> models.RankAccountState:
    state = await _states.get_by_social_account_id(session, social_account_id)
    if state is None:
        return await _states.create_for_account(
            session,
            discipline=DISCIPLINE,
            social_account_id=social_account_id,
            handle=uid,
            external_id=uid,
            priority_tier=priority_tier,
        )
    return await _states.bump_priority(session, state, priority_tier)


@dataclass(frozen=True, slots=True)
class _Target:
    social_account_id: int
    user_id: int
    uid: str


async def _load_target(session: AsyncSession, social_account_id: int) -> _Target | None:
    acc = models.SocialAccount
    row = (
        await session.execute(
            sa.select(acc.id, acc.user_id, acc.username).where(
                acc.id == social_account_id, acc.provider == SocialProvider.MARVEL_RIVALS
            )
        )
    ).first()
    return _Target(*row) if row is not None else None


async def _latest_rank(session: AsyncSession, social_account_id: int) -> AccountRank | None:
    snap = models.UserRankSnapshot
    row = (
        await session.execute(
            sa.select(snap.division, snap.tier, snap.lp, snap.wins, snap.season, snap.rank_value, snap.is_ranked)
            .where(snap.discipline == DISCIPLINE, snap.social_account_id == social_account_id)
            .order_by(snap.captured_at.desc(), snap.id.desc())
            .limit(1)
        )
    ).first()
    return AccountRank(*row) if row is not None else None


def _log(
    session: AsyncSession,
    *,
    social_account_id: int,
    handle: str,
    status: str,
    source: str,
    error: str | None = None,
    written: int = 0,
) -> None:
    _logs.add(
        session,
        models.RankFetchLog(
            discipline=DISCIPLINE,
            social_account_id=social_account_id,
            handle=handle,
            status=str(status),
            source=source,
            error=error[:2000] if error else None,
            snapshots_written=written,
        ),
    )


# -------------------------------------------------------------------------------------------------- fetch


class MarvelRivalsFetchRequest(BaseModel):
    social_account_id: int
    source: Literal["scheduled", "registration", "manual"] = "scheduled"


def _pending_key(social_account_id: int) -> str:
    return f"marvel_rivals_rank:fetch:pending:{social_account_id}"


def _inflight_key(social_account_id: int) -> str:
    return f"marvel_rivals_rank:fetch:inflight:{social_account_id}"


async def enqueue_fetch(
    request: MarvelRivalsFetchRequest,
    *,
    priority: bool = False,
    force: bool = False,
    broker: Any | None = None,
    redis: Any | None = None,
) -> bool:
    """Publish a fetch once per account (Redis-deduped); ``force`` bypasses the dedup (admin "collect now")."""
    redis_client = redis or quota.redis_client()
    pending = _pending_key(request.social_account_id)
    if force:
        await redis_client.set(pending, "1", ex=PENDING_TTL_SECONDS)
    elif not await redis_client.set(pending, "1", nx=True, ex=PENDING_TTL_SECONDS):
        return False
    try:
        await publish_message(
            require_broker(broker or _broker),
            request.model_dump(),
            FETCH_PRIORITY_QUEUE if priority else FETCH_QUEUE,
            logger=logger.bind(social_account_id=request.social_account_id, source=request.source),
        )
    except Exception:
        await redis_client.delete(pending)
        raise
    return True


async def _fetch_and_record(
    target: _Target, source: str, config: MarvelRivalsRankCollectionConfig, *, redis: Any, http: Any, sessions: Any
) -> None:
    uid = target.uid
    limit = config.rate_limit_per_minute
    status = enums.RankCollectionStatus.ok.value
    error = observed = deferred = None
    invalid = re.fullmatch(PROVIDERS[DISCIPLINE].handle_pattern, uid) is None
    if invalid:
        status, error = enums.RankCollectionStatus.error.value, INVALID_UID_ERROR
    else:
        window = None if config.season_key else await season.current_season(http, redis=redis, limit=limit)
        if not config.season_key and (window is None or await quota.cooling_down(redis)):
            # An unknown season is not evidence that the player lost their rank.
            deferred = config.backoff_base_seconds
        else:
            try:
                profile = await quota.get_json(http, f"/api/v1/player/{uid}", redis=redis, limit=limit)
                if not isinstance(profile, Mapping):
                    raise quota.MarvelRivalsError("unreadable profile")
            except quota.OverBudget as exc:
                deferred = exc.retry_after
            except quota.NotFound:
                status = enums.RankCollectionStatus.not_found.value
            except quota.RateLimited as exc:
                status, error = enums.RankCollectionStatus.rate_limited.value, str(exc)
            except (quota.MarvelRivalsError, CircuitBreakerOpen, httpx.HTTPError) as exc:
                status, error = enums.RankCollectionStatus.error.value, str(exc)
            else:
                if is_private(profile):
                    status, error = enums.RankCollectionStatus.not_found.value, PRIVATE_PROFILE_ERROR
                else:
                    observed = account_rank(
                        season.select_entry(profile_seasons(profile), season_key=config.season_key, window=window)
                    )
                    if not await quota.cooling_down(redis):
                        await quota.request_update(http, uid, redis=redis, limit=limit)

    now = _now()
    async with sessions() as session:
        state = await ensure_state(session, target.social_account_id, uid)
        if deferred is not None:
            state.next_eligible_at = now + timedelta(seconds=deferred)
            await session.commit()
            return
        state.handle = state.external_id = uid
        written = 0
        if observed is not None:
            row = changed_rank(observed, await _latest_rank(session, target.social_account_id))
            if row is not None:
                _snapshots.add_many(
                    session,
                    [
                        models.UserRankSnapshot(
                            discipline=DISCIPLINE,
                            user_id=target.user_id,
                            social_account_id=target.social_account_id,
                            handle=uid,
                            division=row.division,
                            tier=row.tier,
                            lp=row.lp,
                            wins=row.wins,
                            season=row.season,
                            rank_value=row.rank_value,
                            is_ranked=row.is_ranked,
                            captured_at=now,
                            source=source,
                        )
                    ],
                )
                written = 1
            mark_ok(state, now=now, config=config)
        elif invalid:
            mark_invalid(state, now=now, config=config)
        elif status == enums.RankCollectionStatus.not_found.value:
            mark_not_found(state, now=now, config=config)
        else:
            mark_failure(state, now=now, config=config, status=status, error=error, transient=True)
        _log(
            session,
            social_account_id=target.social_account_id,
            handle=uid,
            status=status,
            source=source,
            error=error,
            written=written,
        )
        await session.commit()


async def process_fetch(
    data: dict[str, Any], *, redis: Any | None = None, http: Any | None = None, session_factory: Any | None = None
) -> None:
    """One fetch: in-flight lock and the 429 cooldown (an active one defers the account), then the API calls with no
    transaction open, each charged to the shared per-minute budget, then one write transaction."""
    request = MarvelRivalsFetchRequest.model_validate(data)
    redis_client = redis or quota.redis_client()
    sessions = session_factory or _sessions()
    inflight = _inflight_key(request.social_account_id)
    if not await redis_client.set(inflight, "1", nx=True, ex=INFLIGHT_TTL_SECONDS):
        return
    try:
        async with sessions() as session:
            config = await collection_config(session)
            # Self-throttling is not an upstream failure: deferred, never written to fetch_log.
            if await quota.cooling_down(redis_client):
                await _states.defer(
                    session,
                    social_account_id=request.social_account_id,
                    delay_seconds=config.backoff_base_seconds,
                    now=_now(),
                )
                await session.commit()
                return
            target = await _load_target(session, request.social_account_id)
        if target is not None:
            await _fetch_and_record(
                target, request.source, config, redis=redis_client, http=http or rank_client, sessions=sessions
            )
    finally:
        await redis_client.delete(inflight, _pending_key(request.social_account_id))


# -------------------------------------------------------------------------------------------------- scope + triggers


async def _accounts_of(session: AsyncSession, user_ids: Sequence[int]) -> list[tuple[int, str]]:
    acc = models.SocialAccount
    rows = await session.execute(
        sa.select(acc.id, acc.username)
        .where(acc.provider == SocialProvider.MARVEL_RIVALS, acc.user_id.in_(list(user_ids)))
        .order_by(acc.id)
    )
    return [(row[0], row[1]) for row in rows.all()]


async def handle_player_refresh(
    data: dict[str, Any], *, broker: Any | None = None, redis: Any | None = None, session_factory: Any | None = None
) -> int:
    """Priority-fetch the registrant's accounts without overwriting the declared rank."""
    event = PlayerRefreshRequestedEvent.model_validate(data)
    if event.discipline != DISCIPLINE:
        return 0
    async with (session_factory or _sessions())() as session:
        accounts = await _accounts_of(session, [event.user_id])
        for social_account_id, handle in accounts:
            await ensure_state(session, social_account_id, handle, priority_tier=MANUAL_PRIORITY_TIER)
        await session.commit()
    enqueued = 0
    for social_account_id, _ in accounts:
        request = MarvelRivalsFetchRequest(social_account_id=social_account_id, source="registration")
        if await enqueue_fetch(request, priority=True, broker=broker, redis=redis):
            enqueued += 1
    return enqueued


async def trigger_collection(
    session: AsyncSession,
    *,
    user_id: int | None,
    social_account_ids: Sequence[int] | None,
    workspace_id: int | None,
    broker: Any | None = None,
    redis: Any | None = None,
) -> int:
    """Admin "collect now" for a player's accounts (or the given ones), inside the caller's workspace scope."""
    if not social_account_ids and user_id is None:
        return 0
    acc = models.SocialAccount
    query = sa.select(acc.id, acc.username).where(acc.provider == SocialProvider.MARVEL_RIVALS)
    if social_account_ids:
        query = query.where(acc.id.in_(list(social_account_ids)))
    if user_id is not None:
        query = query.where(acc.user_id == user_id)
    if workspace_id is not None:
        query = query.where(acc.id.in_(workspace_account_ids(workspace_id, provider=SocialProvider.MARVEL_RIVALS)))
    accounts = [(row[0], row[1]) for row in (await session.execute(query)).all()]
    for social_account_id, handle in accounts:
        await ensure_state(session, social_account_id, handle, priority_tier=MANUAL_PRIORITY_TIER)
    await session.commit()
    enqueued = 0
    for social_account_id, _ in accounts:
        request = MarvelRivalsFetchRequest(social_account_id=social_account_id, source="manual")
        if await enqueue_fetch(request, priority=True, force=True, broker=broker, redis=redis):
            enqueued += 1
    return enqueued


async def _registration_targets(session: AsyncSession) -> set[int]:
    reg, tournament, member, acc = models.Registration, models.Tournament, models.WorkspaceMember, models.SocialAccount
    registrants = (
        sa.select(member.player_id)
        .select_from(reg)
        .join(tournament, tournament.id == reg.tournament_id)
        .join(member, member.id == reg.workspace_member_id)
        .where(
            reg.deleted_at.is_(None),
            tournament.discipline == DISCIPLINE,
            tournament.status.notin_(_INACTIVE_TOURNAMENT_STATUSES),
        )
    )
    return set(
        (
            await session.scalars(
                sa.select(acc.id).where(acc.provider == SocialProvider.MARVEL_RIVALS, acc.user_id.in_(registrants))
            )
        ).all()
    )


async def _seed(session: AsyncSession, config: RankCollectionConfig) -> int:
    if config.scope == "all":
        return await _states.bulk_seed_missing(
            session,
            discipline=DISCIPLINE,
            provider=SocialProvider.MARVEL_RIVALS,
            external_id=models.SocialAccount.username,
            interval_seconds=config.interval_seconds,
            tagged_only=False,
        )
    targets = await _registration_targets(session)
    await _states.demote_tier1_not_in(session, targets, discipline=DISCIPLINE)
    if not targets:
        return 0
    await _states.promote_tier0_in(session, targets, discipline=DISCIPLINE)
    return await _states.bulk_seed_missing(
        session,
        discipline=DISCIPLINE,
        provider=SocialProvider.MARVEL_RIVALS,
        external_id=models.SocialAccount.username,
        interval_seconds=config.interval_seconds,
        target_ids=targets,
        priority_tier=1,
    )


async def _count_in_scope(session: AsyncSession, scope: str) -> int:
    """Non-disabled accounts in ``scope``: the pacing base (the whole population, not the due subset)."""
    state = models.RankAccountState
    query = (
        sa.select(sa.func.count())
        .select_from(state)
        .where(state.discipline == DISCIPLINE, state.status != enums.RankCollectionStatus.disabled.value)
    )
    if scope == "registrations_only":
        query = query.where(state.priority_tier > 0)
    return int(await session.scalar(query) or 0)


async def run_collection_tick(
    *, redis: Any | None = None, broker: Any | None = None, session_factory: Any | None = None
) -> int:
    """One scheduling pass (Redis leader lock across replicas): seed, pace, claim, enqueue. Returns the enqueued count."""
    global _warned_missing_api_key
    if not api_key():
        if not _warned_missing_api_key:
            logger.warning("Marvel Rivals rank collection skipped: no API key configured")
            _warned_missing_api_key = True
        return 0
    redis_client = redis or quota.redis_client()
    sessions = session_factory or _sessions()
    try:
        token = await acquire_distributed_lock(
            redis_client, LEADER_LOCK_KEY, ttl_seconds=TICK_SECONDS * 2, acquire_timeout_seconds=0.5
        )
    except DistributedLockUnavailable:
        return 0
    async with observe_scheduled_job("marvel_rivals_rank_collection"):
        try:
            async with sessions() as session:
                config = await collection_config(session)
                if not config.enabled:
                    return 0
                seeded = await _seed(session, config)
                total = await _count_in_scope(session, config.scope)
                limit = (
                    compute_per_tick(
                        total,
                        interval_seconds=config.interval_seconds,
                        tick_seconds=TICK_SECONDS,
                        # The budget counts requests; the claim counts fetches.
                        rate_limit_per_minute=config.rate_limit_per_minute // REQUESTS_PER_FETCH,
                        batch_size=config.batch_size,
                        max_per_tick=config.max_per_tick,
                    )
                    if config.auto_pace
                    else config.batch_size
                )
                due = await _states.claim_due(
                    session,
                    discipline=DISCIPLINE,
                    limit=limit,
                    scope=config.scope,
                    interval_seconds=config.interval_seconds,
                    jitter_fraction=config.jitter_fraction,
                    now=_now(),
                )
                ids = [state.social_account_id for state in due]
                await session.commit()
            enqueued = 0
            for social_account_id in ids:
                request = MarvelRivalsFetchRequest(social_account_id=social_account_id)
                if await enqueue_fetch(request, broker=broker, redis=redis_client):
                    enqueued += 1
            logger.info(
                "Marvel Rivals rank tick: scope={} in_scope={} seeded={} per_tick={} due={} enqueued={}",
                config.scope,
                total,
                seeded,
                limit,
                len(ids),
                enqueued,
            )
            return enqueued
        except Exception:
            logger.exception("Marvel Rivals rank collection tick failed")
            return 0
        finally:
            await release_distributed_lock(redis_client, token)


async def run_fetch_log_purge(*, session_factory: Any | None = None) -> int:
    """Drop this game's ``fetch_log`` rows past ``FETCH_LOG_RETENTION`` (no leader lock: the delete is idempotent)."""
    async with observe_scheduled_job("marvel_rivals_rank_fetch_log_purge"):
        try:
            async with (session_factory or _sessions())() as session:
                deleted = await _logs.delete_older_than(session, _now() - FETCH_LOG_RETENTION, discipline=DISCIPLINE)
                await session.commit()
            return deleted
        except Exception:
            logger.exception("Marvel Rivals fetch_log purge failed")
            return 0


_scheduler = IntervalScheduler(job_id="marvel_rivals_rank_collection", label="Marvel Rivals rank")
_purge_scheduler = IntervalScheduler(job_id="marvel_rivals_rank_fetch_log_purge", label="Marvel Rivals fetch-log purge")


def start_scheduler() -> None:
    _scheduler.start(run_collection_tick, seconds=TICK_SECONDS)
    _purge_scheduler.start(run_fetch_log_purge, seconds=24 * 60 * 60)


def shutdown_scheduler() -> None:
    _scheduler.shutdown()
    _purge_scheduler.shutdown()
