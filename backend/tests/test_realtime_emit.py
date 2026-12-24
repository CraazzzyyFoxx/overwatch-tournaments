"""Contract tests for the single publication primitive.

These pin the four invariants the module docstring claims, because each one was
a bug in the rail it replaces: publication before the caller's commit, a
per-call-site choice of transport, invalidations that overwrote instead of
merging, and staged rows silently dropped on a clean session.
"""

from __future__ import annotations

import asyncio
import importlib
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.util.concurrency import greenlet_spawn

from shared.models.platform.realtime import WorkspaceEvent
from shared.repository import WorkspaceRepository
from shared.services.cache_generations import versioned
from shared.services.realtime import DomainEvent, Resource, Scope, emit, resource_generation
from shared.services.realtime.emit import INVALIDATION_EVENT_TYPE
from shared.testing.cache import configure_test_cache

# The package re-exports the ``emit`` function under the submodule's name, so the module itself only comes by path.
emit_module = importlib.import_module("shared.services.realtime.emit")


# These tests exercise the session listeners, not Postgres, so they run on
# in-memory SQLite — which has no JSONB. The column type is production's
# business; here it only has to hold a dict.
@compiles(JSONB, "sqlite")
def _render_jsonb_as_json(_type: JSONB, _compiler: object, **_kw: object) -> str:
    return "JSON"


@pytest.fixture()
def session() -> Session:
    # StaticPool + an ATTACH on connect: the model lives in the `realtime`
    # schema, which SQLite expresses as an attached database, and an in-memory
    # one only survives if every checkout is the same connection.
    engine = sa.create_engine("sqlite+pysqlite:///:memory:", poolclass=sa.pool.StaticPool)
    sa.event.listen(
        engine,
        "connect",
        lambda dbapi_connection, _record: dbapi_connection.execute("ATTACH DATABASE ':memory:' AS realtime"),
    )
    identifier = WorkspaceEvent.__table__.c.id
    original_type = identifier.type
    # SQLite only autoincrements INTEGER PRIMARY KEY, never BIGINT. Swapped for
    # DDL only, same reason as the default below.
    identifier.type = sa.Integer()
    occurred_at = WorkspaceEvent.__table__.c.occurred_at
    # The production default is Postgres' `now()`, which SQLite cannot parse.
    # Swapped only for DDL so the tests still run against the REAL mapped
    # model — a hand-rolled copy of the table would stop catching a column
    # rename, which is half of what these tests are for.
    original_default = occurred_at.server_default
    occurred_at.server_default = sa.DefaultClause(sa.text("CURRENT_TIMESTAMP"))
    try:
        WorkspaceEvent.metadata.create_all(engine, tables=[WorkspaceEvent.__table__])
    finally:
        identifier.type = original_type
        occurred_at.server_default = original_default
    maker = sessionmaker(engine)
    with maker() as opened:
        yield opened


def _rows(session: Session) -> list[WorkspaceEvent]:
    return list(session.scalars(sa.select(WorkspaceEvent).order_by(WorkspaceEvent.id)))


def test_invalidations_for_one_scope_merge_into_one_event(session: Session) -> None:
    # Union, not last-write-wins: two services touching the same tournament in
    # one transaction each name what THEY staled, and the subscriber must see
    # both. The predecessor merged by "strongest reason", which could only
    # approximate this.
    asyncio.run(emit(session, scope=Scope.tournament(42), invalidates=[Resource.TOURNAMENT_TEAMS]))
    asyncio.run(emit(session, scope=Scope.tournament(42), invalidates=[Resource.TOURNAMENT_STANDINGS]))
    session.commit()

    rows = _rows(session)
    assert len(rows) == 1
    assert rows[0].topic == "tournament:42:invalidation"
    assert rows[0].event_type == INVALIDATION_EVENT_TYPE
    assert rows[0].payload["resources"] == ["tournament.standings", "tournament.teams"]


def test_every_workspace_row_write_announces_it(session: Session) -> None:
    # The gateway serves the public row from its cache until told: a write that stays silent shows the admin who
    # just saved it their old values.
    async_session = SimpleNamespace(sync_session=session, flush=AsyncMock(), delete=AsyncMock())
    repository = WorkspaceRepository()
    asyncio.run(repository.update_fields(async_session, SimpleNamespace(id=7), {"name": "New"}))
    asyncio.run(repository.delete(async_session, SimpleNamespace(id=8)))
    session.commit()

    assert [(row.topic, row.payload["resources"]) for row in _rows(session)] == [
        ("workspace:7:invalidation", ["workspace.detail"]),
        ("workspace:8:invalidation", ["workspace.detail"]),
    ]


def test_clean_session_still_persists(session: Session) -> None:
    # The regression that hid in the predecessor: Session._flush early-returns
    # when nothing is dirty, so a commit whose business write landed elsewhere
    # (or that has no ORM write at all) fired no before_flush and dropped the
    # event without a trace.
    asyncio.run(emit(session, scope=Scope.workspace(7), invalidates=[Resource.WORKSPACE_LOGS]))
    session.commit()

    assert [row.topic for row in _rows(session)] == ["workspace:7:invalidation"]


def test_rollback_publishes_nothing(session: Session) -> None:
    # The write and the event are staged together, then the transaction fails:
    # the event must die with it, or subscribers learn about a row that does
    # not exist. The session is deliberately made dirty first — a rollback with
    # nothing to roll back dispatches no SQLAlchemy event at all (verified), so
    # a test without a write would be asserting against a code path that cannot
    # run in production, where emit always sits beside a write.
    session.add(WorkspaceEvent(topic="unrelated", event_type="x", schema_version=1, payload={}))
    session.flush()
    asyncio.run(emit(session, scope=Scope.tournament(42), invalidates=[Resource.TOURNAMENT_TEAMS]))
    session.rollback()
    session.commit()

    assert _rows(session) == []


def test_domain_event_and_invalidation_are_separate_rows(session: Session) -> None:
    asyncio.run(
        emit(
            session,
            scope=Scope.tournament(42),
            invalidates=[Resource.TOURNAMENT_TEAMS],
            data=DomainEvent(
                domain="draft", event_type="draft.pick_made", payload={"pick_id": 3}, resource="draft.board"
            ),
        )
    )
    session.commit()

    topics = sorted(row.topic for row in _rows(session))
    assert topics == ["tournament:42:draft", "tournament:42:invalidation"]


def test_non_durable_domain_event_persists_no_row(session: Session) -> None:
    # Presence and job progress carry no replay value: a reconnecting client
    # re-derives them from its own snapshot, and persisting them would only
    # inflate the replay window everyone else pays for.
    asyncio.run(
        emit(
            session,
            scope=Scope.tournament(42),
            data=DomainEvent(domain="balancer", event_type="balancer_job.progress", durable=False),
        )
    )
    session.commit()

    assert _rows(session) == []


def test_resource_must_match_its_scope(session: Session) -> None:
    # A workspace resource on a tournament topic would be delivered to the
    # tournament's audience, which is a different (public) set of people.
    with pytest.raises(ValueError, match="belongs to scope"):
        asyncio.run(emit(session, scope=Scope.tournament(42), invalidates=[Resource.WORKSPACE_LOGS]))


def test_entity_ids_ride_along_deduplicated(session: Session) -> None:
    asyncio.run(
        emit(
            session,
            scope=Scope.tournament(42),
            invalidates=[Resource.TOURNAMENT_REGISTRATIONS],
            entity_ids={"registration_ids": [77, 77]},
        )
    )
    asyncio.run(
        emit(
            session,
            scope=Scope.tournament(42),
            invalidates=[Resource.TOURNAMENT_REGISTRATIONS],
            entity_ids={"registration_ids": [78]},
        )
    )
    session.commit()

    assert _rows(session)[0].payload["entity_ids"] == {"registration_ids": [77, 78]}


def test_encounter_scope_has_no_invalidation_topic() -> None:
    with pytest.raises(ValueError, match="no invalidation topic"):
        _ = Scope.encounter(9).invalidation_topic


def test_emit_needs_something_to_say(session: Session) -> None:
    with pytest.raises(ValueError):
        asyncio.run(emit(session, scope=Scope.tournament(42)))


async def _never_flush(*_args: object) -> None:
    """Stands in for the after-commit publish task: whatever a test sees happened inside the commit itself."""


def test_an_async_commit_returns_only_after_every_cache_of_what_it_staled_misses(session: Session) -> None:
    # The e2e bug: a balancer export committed, replied, and tournament-service kept serving the pre-export teams
    # list until the outbox relay (a 1s tick, then a keyspace SCAN) reached it. The writer's own commit now moves
    # the shared generation every service's cached copy is keyed by — before ``commit()`` returns, so before any
    # reply can be sent, and without waiting for anything to be published.
    configure_test_cache()
    calls: list[int] = []

    @versioned(
        generations=(resource_generation(Resource.TOURNAMENT_TEAMS, "{tournament_id}"),),
        ttl="1m",
        key="probe:teams:{tournament_id}",
        prefix="fastapi:",
    )
    async def teams(tournament_id: int) -> int:
        calls.append(tournament_id)
        return len(calls)

    async def scenario() -> None:
        assert await teams(42) == 1
        assert await teams(7) == 2
        assert await teams(42) == 1, "the read is not cached at all"

        await emit(session, scope=Scope.tournament(42), invalidates=[Resource.TOURNAMENT_TEAMS])
        with patch.object(emit_module, "_flush", _never_flush):
            await greenlet_spawn(session.commit)  # exactly what ``AsyncSession.commit`` runs

        assert await teams(42) == 3, "the pre-write teams list outlived the commit"
        assert await teams(7) == 2, "another tournament's entry was dropped"

    asyncio.run(scenario())


def test_a_commit_also_moves_the_any_scope_generation(session: Session) -> None:
    # Aggregates across every tournament (a user's history) cannot name the tournament a write touched.
    configure_test_cache()
    calls: list[int] = []

    @versioned(
        generations=(resource_generation(Resource.TOURNAMENT_STANDINGS),), ttl="1m", key="probe:any", prefix="fastapi:"
    )
    async def history() -> int:
        calls.append(1)
        return len(calls)

    async def scenario() -> None:
        assert await history() == 1
        await emit(session, scope=Scope.tournament(42), invalidates=[Resource.TOURNAMENT_STANDINGS])
        with patch.object(emit_module, "_flush", _never_flush):
            await greenlet_spawn(session.commit)
        assert await history() == 2

    asyncio.run(scenario())
