"""The single realtime publication path.

Everything a service wants to announce goes through :func:`emit`.

Invariants this module owns, so no caller has to remember them:

1. **Publication happens after the caller's commit, never before.** Rows are
   staged on the session and persisted in its ``before_commit``; the publish
   fires from ``after_commit``. A rolled-back transaction publishes nothing.
2. **Invalidation is a set.** Every ``invalidates`` list registered in one
   transaction for one scope is UNIONed into a single event. Union is
   commutative and idempotent, which is precisely why invalidation needs no
   ordering guarantees — unlike the domain patches, whose order matters and
   which are therefore never merged.
3. **Ordering after commit: caches first, then clients.** Every resource the
   transaction staled has its cache generation bumped (``resource_generation``)
   before anything is published — and, on an ``AsyncSession``, before its
   ``commit()`` returns. The generations are shared, so this moves every
   service's cached reads of the resource, not only this process's: neither a
   client reacting to the event nor the caller's reply can re-read what the
   transaction just staled. (The outbox row ``enqueue_invalidation_outbox``
   writes inside the transaction re-bumps them from each consuming service: the
   durable copy of a bump that failed here.)
4. **A resource may only be published under its own scope kind.** The manifest
   decides; a ``workspace.*`` resource on a tournament topic would be delivered
   to a different audience than the one allowed to see it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from loguru import logger
from sqlalchemy import event
from sqlalchemy.orm import Session
from sqlalchemy.util.concurrency import await_only, in_greenlet

from shared.messaging.config import CACHE_INVALIDATION_EXCHANGE
from shared.messaging.outbox import enqueue_outbox_event
from shared.models.platform.realtime import WorkspaceEvent
from shared.schemas.events import CacheInvalidatedEvent
from shared.schemas.realtime import WorkspaceEventEnvelope
from shared.services.cache_generations import bump, configure_generations
from shared.services.realtime.resources import Resource, resource_generation, scope_kind_of
from shared.services.realtime.scope import Scope
from shared.services.realtime_publisher import event_to_envelope, publish_event_to_redis_url

__all__ = ("DomainEvent", "configure_realtime", "emit", "emit_visibility_changed")

INVALIDATION_EVENT_TYPE = "cache.invalidated"

_STAGED_KEY = "realtime_staged"
_PENDING_KEY = "realtime_pending"
_SAVEPOINTS_KEY = "realtime_savepoints"

# asyncio keeps only a weak reference to a running task, so a fire-and-forget
# publish whose handle nobody holds can be collected mid-flight.
_background_tasks: set[asyncio.Task[Any]] = set()

_redis_url: str | None = None


def configure_realtime(*, redis_url: str) -> None:
    """Wire the process into the realtime rail. One call per entrypoint.

    This module is shared across services and has no ``src.core.config`` of its
    own (same reason as ``configure_cache()``). ``main`` and ``serve`` are
    separate processes and each configures independently. The same Redis holds
    the cache generations every service's invalidations bump and its cached
    reads are keyed by (``shared.services.cache_generations``).
    """
    global _redis_url
    _redis_url = redis_url
    configure_generations(redis_url)


@dataclass(frozen=True, slots=True)
class DomainEvent:
    """Actual data for the UI: a patch, presence, job progress.

    ``domain`` is the topic suffix (``draft``, ``balancer``, ``map-veto``,
    ``pick-ban:hero``, ``streams``, ``notifications``, ...).

    ``resource`` is the client-cache resource a PATCH folds into (mirrors the
    frontend ``registerRealtimeResource`` key) — it is not an invalidation
    vocabulary entry and has nothing to do with ``invalidates``.

    ``durable=False`` publishes without persisting a row: no replay cursor, for
    signals a reconnecting client re-derives from its own snapshot anyway
    (presence, job progress).
    """

    domain: str
    event_type: str
    payload: Mapping[str, Any] = field(default_factory=dict)
    resource: str | None = None
    durable: bool = True
    schema_version: int = 1


@dataclass(slots=True)
class _Staged:
    invalidations: dict[Scope, tuple[set[Resource], dict[str, list[int]]]] = field(default_factory=dict)
    domain: list[tuple[Scope, DomainEvent, int | None]] = field(default_factory=list)


async def emit(
    session: Any,
    *,
    scope: Scope,
    invalidates: Sequence[Resource] = (),
    entity_ids: Mapping[str, Sequence[int]] | None = None,
    data: DomainEvent | None = None,
    actor_user_id: int | None = None,
) -> None:
    """Stage an invalidation and/or a domain event for this transaction.

    Async for call-site symmetry with the rest of the service layer; it stages
    synchronously and performs no IO of its own.

    ``entity_ids`` narrows an invalidation for consumers that can use it
    (``{"registration_ids": [77]}``). Every consumer is free to ignore it and
    drop the whole resource, so adding precision is never a format change
    across every publisher.
    """
    if not invalidates and data is None:
        raise ValueError("emit() needs invalidates, data, or both")

    for resource in invalidates:
        expected = scope_kind_of(resource)
        if expected is not scope.kind:
            raise ValueError(f"resource {resource} belongs to scope {expected}, got {scope.kind}")

    staged = _staged(session)
    if staged is None:
        # Not a real session (a plain object in a unit test): nothing to hang the
        # transaction hooks on. Doing nothing keeps callers free of session-shape checks.
        return

    if invalidates:
        resources, ids = staged.invalidations.setdefault(scope, (set(), {}))
        resources.update(invalidates)
        for key, values in (entity_ids or {}).items():
            ids.setdefault(key, []).extend(int(v) for v in values)

    if data is not None:
        staged.domain.append((scope, data, actor_user_id))


async def emit_visibility_changed(session: Any, workspace_id: int) -> None:
    """Who may watch this workspace's tournaments changed: it or one of them was hidden or shown.

    The gateway's cue (``ws.TopicRevoker``) to drop its cached hidden flags and re-check every live subscriber of a
    tournament, encounter or draft topic; the topic ACL otherwise runs at subscribe time only.
    """
    await emit(
        session,
        scope=Scope.workspace(workspace_id),
        data=DomainEvent(domain="visibility", event_type="workspace.visibility_changed", durable=False),
    )


def _staged(session: Any) -> _Staged | None:
    sync_session = getattr(session, "sync_session", None)
    info = getattr(sync_session or session, "info", None)
    # A real Session.info is always a dict. Anything else (a Mock, a plain
    # object) has no transaction hooks, so staging into it would produce an
    # event nobody ever publishes.
    if not isinstance(info, dict):
        return None
    staged = info.get(_STAGED_KEY)
    if staged is None:
        staged = _Staged()
        info[_STAGED_KEY] = staged
    return staged


def _invalidation_row(scope: Scope, resources: set[Resource], entity_ids: dict[str, list[int]]) -> WorkspaceEvent:
    payload: dict[str, Any] = {"resources": sorted(str(r) for r in resources)}
    if entity_ids:
        payload["entity_ids"] = {key: sorted(set(values)) for key, values in entity_ids.items()}
    return WorkspaceEvent(
        topic=scope.invalidation_topic,
        event_type=INVALIDATION_EVENT_TYPE,
        tournament_id=scope.tournament_id,
        workspace_id=scope.workspace_id,
        schema_version=1,
        payload=payload,
    )


def _domain_row(scope: Scope, data: DomainEvent, actor_user_id: int | None) -> WorkspaceEvent:
    payload = dict(data.payload)
    if data.resource is not None:
        payload["resource"] = data.resource
    return WorkspaceEvent(
        topic=scope.domain_topic(data.domain),
        event_type=data.event_type,
        tournament_id=scope.tournament_id,
        workspace_id=scope.workspace_id,
        actor_user_id=actor_user_id,
        schema_version=data.schema_version,
        payload=payload,
    )


# before_commit, NOT before_flush: Session._flush early-returns on a clean
# session, so a commit whose write already landed elsewhere (or that has no ORM
# write at all — the balancer job worker keeps its jobs in Redis) would never
# fire before_flush and would drop the staged rows silently.
# _prepare_impl dispatches before_commit and only THEN runs its
# `while not _is_clean(): flush()` loop, so rows added here are still flushed
# inside the caller's transaction and get their ids before after_commit reads them.
@event.listens_for(Session, "before_commit")
def _persist_staged(session: Session) -> None:
    if session.in_nested_transaction():
        return  # releasing a SAVEPOINT is not a commit: nothing may persist (or later publish) before the root commits
    staged: _Staged | None = session.info.get(_STAGED_KEY)
    if staged is None:
        return
    session.info.pop(_STAGED_KEY, None)

    rows: list[WorkspaceEvent] = []
    pending: list[tuple[Scope, WorkspaceEvent | None, frozenset[Resource], dict[str, list[int]]]] = []

    for scope, (resources, entity_ids) in staged.invalidations.items():
        row = _invalidation_row(scope, resources, entity_ids)
        rows.append(row)
        pending.append((scope, row, frozenset(resources), entity_ids))

    for scope, data, actor_user_id in staged.domain:
        row = _domain_row(scope, data, actor_user_id)
        if data.durable:
            rows.append(row)
        pending.append((scope, row, frozenset(), {}))

    if rows:
        session.add_all(rows)
    session.info.setdefault(_PENDING_KEY, []).extend(pending)


@event.listens_for(Session, "after_commit")
def _publish_staged(session: Session) -> None:
    if session.in_nested_transaction():
        return
    pending = session.info.pop(_PENDING_KEY, [])
    if not pending:
        return
    generations = _generations(pending)
    if generations and in_greenlet():
        # An AsyncSession commit runs in SQLAlchemy's greenlet, which can await: the caller's ``await commit()``
        # returns only once every cache's copy of what it staled is unreachable, so not even its own reply can
        # race the invalidation (invariant 3).
        await_only(_bump(generations))
        generations = []
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.warning("Cannot publish realtime events without a running event loop")
        return
    task = loop.create_task(_flush(pending, generations))
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)


def _generations(
    pending: list[tuple[Scope, WorkspaceEvent | None, frozenset[Resource], dict[str, list[int]]]],
) -> list[str]:
    return list(
        dict.fromkeys(
            name
            for scope, _row, resources, _entity_ids in pending
            for resource in sorted(resources)
            for name in (resource_generation(resource, scope.id), resource_generation(resource))
        )
    )


async def _bump(generations: list[str]) -> None:
    try:
        await bump(*generations)
    except Exception:
        logger.exception("Cache generation bump failed", generations=generations)


# Rollback hooks. A SAVEPOINT release is not a commit and a SAVEPOINT rollback is not a transaction rollback: the
# savepoint's snapshot of what was staged when it opened comes back, so only its own effects are dropped. A root
# rollback drops everything -- through BOTH ``after_rollback`` and ``after_soft_rollback``, because the former
# fires only when a DBAPI transaction was actually begun, so a session that staged an event and rolled back before
# touching the database would otherwise keep it staged and publish it on its NEXT commit -- an event describing a
# write that never happened.
@event.listens_for(Session, "after_transaction_create")
def _snapshot_at_savepoint(session: Session, transaction: Any) -> None:
    """What was staged when a SAVEPOINT opened, so rolling it back drops only what it staged itself."""
    if not transaction.nested:
        return
    staged: _Staged | None = session.info.get(_STAGED_KEY)
    snapshot = (
        None
        if staged is None
        else _Staged(
            invalidations={
                scope: (set(resources), {key: list(ids) for key, ids in entity_ids.items()})
                for scope, (resources, entity_ids) in staged.invalidations.items()
            },
            domain=list(staged.domain),
        )
    )
    session.info.setdefault(_SAVEPOINTS_KEY, {})[transaction] = snapshot


@event.listens_for(Session, "after_transaction_end")
def _forget_savepoint(session: Session, transaction: Any) -> None:
    if transaction.nested:
        session.info.get(_SAVEPOINTS_KEY, {}).pop(transaction, None)


@event.listens_for(Session, "after_rollback")
def _drop_staged_on_rollback(session: Session) -> None:
    # Fires for a SAVEPOINT rollback too, while that savepoint is still the session's nested transaction: put back
    # what was staged before it opened. Only a root rollback drops everything.
    nested = session.get_nested_transaction()
    snapshots: dict[Any, _Staged | None] = session.info.get(_SAVEPOINTS_KEY, {})
    if nested is not None and nested in snapshots:
        snapshot = snapshots[nested]
        if snapshot is None:
            session.info.pop(_STAGED_KEY, None)
        else:
            session.info[_STAGED_KEY] = snapshot
        return
    _drop_staged(session)


@event.listens_for(Session, "after_soft_rollback")
def _drop_staged_on_soft_rollback(session: Session, previous_transaction: Any) -> None:
    if previous_transaction.nested:
        return  # a savepoint: ``_drop_staged_on_rollback`` already restored its snapshot
    _drop_staged(session)


def _drop_staged(session: Session) -> None:
    session.info.pop(_STAGED_KEY, None)
    session.info.pop(_PENDING_KEY, None)


async def _flush(
    pending: list[tuple[Scope, WorkspaceEvent | None, frozenset[Resource], dict[str, list[int]]]],
    generations: list[str],
) -> None:
    # Invariant 3: the generations move before the first publish. Already done at commit for an AsyncSession.
    if generations:
        await _bump(generations)

    if _redis_url is None:
        logger.warning("Realtime not configured (configure_realtime); dropping publish")
        return

    for _scope, row, _resources, _entity_ids in pending:
        if row is None:
            continue
        if row.occurred_at is None:
            row.occurred_at = datetime.now(UTC)
        envelope = _envelope(row)
        try:
            await publish_event_to_redis_url(_redis_url, topic=row.topic, envelope=envelope)
        except Exception:
            logger.exception("Failed to publish realtime event", topic=row.topic)


def _envelope(row: WorkspaceEvent) -> WorkspaceEventEnvelope:
    if row.id is None:
        # Non-durable domain event: no row was flushed, so there is no id and
        # no replay cursor. event_id=0 is the wire's marker for exactly that.
        return WorkspaceEventEnvelope(
            event_id=0,
            event_type=row.event_type,
            schema_version=row.schema_version,
            occurred_at=row.occurred_at or datetime.now(UTC),
            actor_user_id=row.actor_user_id,
            data=row.payload,
        )
    return event_to_envelope(row)


async def enqueue_invalidation_outbox(
    session: Any,
    *,
    scope: Scope,
    resources: Sequence[Resource],
    entity_ids: Mapping[str, Sequence[int]] | None = None,
) -> None:
    """Durable half of a cross-service invalidation: one outbox row.

    The drain retries a failed publish with backoff and parks the row as ``dead`` after
    ``shared.messaging.outbox.MAX_ATTEMPTS`` refusals of the event itself (counted and alerted; there is no
    producer-side DLQ).
    ``emit`` already bumps the shared cache generations at commit, but that bump
    is a single attempt. Each consuming service re-bumps the ones that bump missed
    from this row (and hangs its own follow-up work off it), so a bump lost to a
    Redis blip is retried instead of leaving another service's cached reads stale until TTL.
    Called by the owning service when a resource it stales is cached elsewhere too.
    """
    await enqueue_outbox_event(
        session,
        CacheInvalidatedEvent(
            scope_kind=str(scope.kind),
            scope_id=scope.id,
            resources=[str(r) for r in resources],
            entity_ids={key: [int(v) for v in values] for key, values in (entity_ids or {}).items()},
        ),
        exchange=CACHE_INVALIDATION_EXCHANGE,
        routing_key=f"cache.invalidated.{scope.kind}.{scope.id}",
    )
