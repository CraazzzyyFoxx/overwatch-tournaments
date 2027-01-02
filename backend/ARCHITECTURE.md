# Backend code architecture: what goes where, in every service

This is the code-level counterpart to [`../docs/architecture.md`](../docs/architecture.md).
That document describes the *system*: processes, RabbitMQ, Postgres, deployment topology.
This one describes what happens **inside one service's `src/`** — the layers every domain
(`hero`, `draft`, `registration`, `token_validation`, …) is built from, and the rule for
which layer new code belongs in.

It is not a proposal. It is a description of the pattern `identity-service` has followed
since it was written, that `app-service` (2026-08-20), `balancer-service` (2026-08-21),
`stats-service` (2026-08-21), `tournament-service` (2026-08-22) and
`analytics-service` (2026-08-24) were converted to. Every new domain, in every service,
follows it. Case studies with before/after numbers are archived (Graphiti, or
`git show 50b83c88f537:<path>`):
`docs/plans/2026-08-20-app-service-oop-repositories.md`,
`docs/plans/2026-08-21-balancer-service-oop-repositories.md`,
`docs/plans/2026-08-21-stats-service-oop-repositories.md`,
`docs/plans/2026-08-22-tournament-service-oop-repositories.md` and
`docs/plans/2026-08-24-analytics-service-oop-repositories.md`.

## The five layers

```
serve.py                          FastStream worker entrypoint. Registers every rpc/*.py
                                   module's subscribers on the broker. No HTTP, no business logic.
  ↓
src/rpc/<domain>.py                TRANSPORT. register(broker, logger); one @broker.subscriber
                                   per "rpc.<service>.<domain>.<method>" topic. Decodes the
                                   envelope, resolves the actor/workspace, gates permissions,
                                   calls exactly ONE service method, wraps the result in
                                   c.envelope(...). Owns zero SQL, zero business rules.
  ↓
src/services/<domain>/*.py         ORCHESTRATION. One class + one exported module-level
                                   singleton per cohesive responsibility. Takes `session:
                                   AsyncSession` as the first parameter of every method — never
                                   owns or creates one. Talks to repositories and to domain/,
                                   maps ORM rows to schemas, applies cache decorators, decides
                                   commit boundaries are the CALLER's job (see "Session and
                                   transaction ownership" below).
  ↓
src/domain/**/*.py                 PURE LOGIC. Dataclasses, algorithms, validation rules. Zero
  (or shared/domain/**/*.py for    `AsyncSession`, zero `await`, zero `asyncio`. Safe to call
  logic shared across services)    from a synchronous test with no DB fixture and no
                                   `asyncio.run`. See "The domain/ boundary, precisely" below.
  ↓
shared.repository.*                CRUD. `BaseRepository[Model]` + concrete repos
                                   (`CatalogEntityRepository("character", discipline="overwatch")`,
                                   `CatalogRoleRepository`, `DraftPickRepository`, …). Accepts a session, returns ORM rows
                                   or row tuples. Never imports Pydantic, FastAPI/FastStream, cache clients, or outbox
                                   publishers. Write methods flush only — see
                                   `backend/docs/repository-boundaries.md`.
  ↓
shared.models.*                    ORM. SQLAlchemy models, one shared `MetaData`, the single
                                   source of truth for the schema (`backend/migrations/`). Every
                                   table lives here; a service's `src/models*` is a curated
                                   re-export facade over `shared.models` (zero `__tablename__` in
                                   all seven services as of this writing) and never declares a
                                   table of its own.
```

`src/schemas/*.py` sits beside this stack, not inside it: Pydantic wire contracts for the RPC
boundary (and OpenAPI docs generation). Schemas convert *at* the boundary
(`CatalogEntityRead.from_entity(entity, with_parent=False)` in a service's `to_read`, or
`DraftFeasibilityResponse.model_validate(report)` in an rpc handler) — they are never passed
down into `domain/` or `shared.repository`, and `domain/`'s own dataclasses are never redefined
as schemas just to "have one type." Two vocabularies exist on purpose: `schemas` is what the
wire carries; `domain` is what the algorithm thinks in. See
`docs/plans/2026-08-21-balancer-service-oop-repositories.md` §6 for the fuller reasoning
(`DraftSnapshot`/`DraftResult` hold live ORM rows and would force
`arbitrary_types_allowed`, defeating Pydantic validation, if merged into `schemas`).

`src/clients/*.py` sits beside the stack too, for the same reason schemas do: a wrapper
around a *shared* external-API client (for example, `shared.clients.ChallongeClient`) has no
orchestration to inject collaborators into and no pure algorithm to test — it isn't a `service`
and isn't `domain`. It gets `src/clients/<name>.py`,
holding exactly one line of substance: construct the instance from this service's settings,
export it.

```python
# src/clients/challonge.py
challonge_client = ChallongeClient.from_settings(config.settings)
```

Callers import the instance and call its real bound methods directly —
`challonge_client.fetch_tournament(...)`. **Do not** rebind its methods as module-level names
(`fetch_tournament = challonge_client.fetch_tournament`, `fetch_participants = ...`, one line
per method): that was `stats-service`'s original shape for this exact file
(`services/challonge/service.py`, converted 2026-08-21), and it bought nothing over exposing
the instance itself — one indirection that reads like a `service.py` (misleading: no
orchestration lives there) for the price of an `__all__` entry updated by hand every time the
wrapped client grows a method. Nothing in this document flagged that shape as wrong at the
time — it matched an identical pre-existing file in `tournament-service`, so it was carried
forward as "established precedent" during the stats-service conversion instead of being
questioned. That second copy is gone too: `tournament-service`'s
`services/challonge/service.py` was deleted on 2026-08-22 in favour of
`src/clients/challonge.py`, so no instance of the shape survives — which is the point of
writing the rule down rather than letting the next reader infer it from whatever exists.

Two placement traps this avoids:

1. Do not put it under `src/services/<domain>/` when the "domain" is nothing but a client —
   that misleads a reader into expecting orchestration/session-handling that isn't there
   (stats-service's `services/challonge/service.py` did this).
2. Do not put it under `src/rpc/` (e.g. a `rpc/_clients.py` grab-bag of process-global clients)
   if any `services/` code needs to import it — a service reaching into the transport package
   inverts the `rpc → services` dependency direction. `app-service`'s original `rpc/_clients.py`
   moved to `core/clients.py` for exactly this reason (§2.5 of
   `docs/plans/2026-08-20-app-service-oop-repositories.md`), and `stats-service`'s did the same
   once `services/subscription_collection/scheduler.py` started importing `realtime_redis` from
   it. Both live in `core/clients.py` now; a new `rpc/_clients.py` is the mistake this names.

`src/core/*.py` is the third thing beside the stack: process-wide wiring, not layers.
`config.py` (pydantic settings), `db.py` (engine + `async_session_maker`), `caching.py`,
`clients.py`, `broker.py`, `redis.py`, `enums.py`, `workspace.py`. Any layer may import from
`core`; `core` imports from no layer — that is the whole rule, and it is why `rpc/_clients.py`
had to become `core/clients.py` (above). A service with a `core/auth.py`/`core/metrics.py`
beyond this set is fine; a `core/` module that grew a query or a business rule is a
`services/` file wearing the wrong name.

## Where does this go

| The code… | goes in |
| --- | --- |
| decodes an envelope, gates permission, calls one service method | `src/rpc/<domain>.py` |
| awaits a session/repository, orders several steps, maps rows to schemas | `src/services/<domain>/*.py` |
| is pure: no `session`, no `await` | `src/domain/` (one service) or `shared/domain/` (two+) |
| awaits a session and two+ services need it | `shared/services/` |
| is CRUD SQL for one model | `shared/repository/<x>.py` |
| is an analytical query (CTE, window fn, leaderboard) | the domain's `queries.py` / service class |
| is a wire contract | `src/schemas/` (or `shared/schemas/` if two+ services send it) |
| is a process-wide singleton or setting | `src/core/` |
| is a table | `shared/models/` + an Alembic revision in `backend/migrations/` |
| is a fact other services must learn about | an event in `shared/schemas/events.py`, sent via the outbox |

The gateway only proves who is calling, so every `rpc.*` handler decides whether they may. One that
reaches no permission or visibility check fails `backend/tests/test_rpc_authorization.py` until it
gets one or is listed there with the reason it needs none (public, internal, the caller's own rows,
checked in a named service).

## `shared/` vs `src/`, for session-taking code

`shared/domain/` is the easy half (pure logic, two+ consumers). The harder half is
`shared/services/` — modules that *do* take an `AsyncSession`: `encounter/`,
`workspace_scope`, `registration_window`, `subscriptions/`, `audit`, `distributed_lock`,
`realtime_publisher`. Something belongs there **iff two or more services already import it**
(not "might"), and it can be written without importing any service's `src.*`; a module with one
consumer lives in that service's `src/services/`.
Per-service inputs — a Redis URL, a feature flag, a settings object — arrive as arguments, never
as `from src.core import config`. A `shared/services/` module that needs one service's settings
is that service's `services/` file, and the second consumer should call it over RPC.

## Concrete shape of a layer

**`rpc/<domain>.py`** (`stats-service/src/rpc/statistics.py`):

```python
def register(broker: Any, logger: Any, *, channel: Any) -> None:
    @broker.subscriber("rpc.stats.statistics.character_leaderboard", channel=channel)
    async def _character_leaderboard(data: dict, msg: RabbitMessage) -> dict:
        async def op(session: Any) -> Any:
            discipline = c.require_discipline(data, in_path=True)
            await c.gate_tournament(session, data, c.q1(data, "tournament_id", int))
            # Analytics reads: a scoped read resolves its workspace grid; `workspace_id=all` reads the native ladder.
            ws = await c.analytics_context(session, c.q_workspace_scope(data), discipline)
            return await character_service.get_hero_leaderboard(
                session, discipline=discipline, entity_id=c.require_id(data), params=..., grid=ws.grid
            )

        return await c.envelope(logger, "statistics.character_leaderboard", op, session_factory=_SF)
```

**`services/<domain>/service.py`** (`stats-service/src/services/hero/service.py`):

```python
class HeroService:
    async def get_hero_leaderboard(
        self, session: AsyncSession, *, discipline: str, entity_id: int, ...
    ) -> Paginated[CharacterLeaderboardEntry]:
        entity = await CatalogEntityRepository("character", discipline=discipline).get(session, entity_id)
        ...  # 404 for another game's or kind's id
        rows, total = await HeroQueries.of(discipline).get_hero_leaderboard(session, hero_id=entity_id, ...)
        ...

heroes = HeroService()
```

`queries.py` is the same shape, split out only when a domain's analytical SQL (leaderboards,
window functions, recalculation queries — anything `repository-boundaries.md` bans from a
CRUD repository) is large enough to want its own class, its own singleton, and its own
`__all__`. Small domains keep everything in one `service.py`; large ones (`balancer-service`'s
`draft` package) split by *feature*, not by CRUD-vs-analytics — `lifecycle.py`,
`selection.py`, `board.py`, `role_edit.py`, `export.py`, `clock.py` are six classes, six
singletons, one shared injected `feasibility_service`.

**`domain/<x>.py`** (`balancer-service/src/domain/draft/rules.py`):

```python
def resolve_pick_slot(
    shape: RosterShape,
    counts: Mapping[str, int],
    roster: PlayerRoster | None,
    target_role: str | None,
) -> SlotDecision:
    """Validate a pick against module role codes and the remaining projected slots."""
```

No `session`, no `await`, no repository import. `services/draft/selection.py`'s
`DraftSelectionService.select` calls `rules.resolve_pick_slot(...)` synchronously, in the
middle of an otherwise-async method.

## The `domain/` boundary, precisely

A function or dataclass belongs in `domain/` (per-service `src/domain/` or, when the logic is
useful to more than one service, `shared/domain/` — e.g. `shared/domain/roster_shape.py`,
`invite_token.py`, `team_roster.py`, consumed by both `balancer-service` and
`tournament-service`) **iff it never touches `AsyncSession`, never awaits, and never runs on
the event loop**. Concretely:

- Value types (dataclasses/`NamedTuple`s the algorithm passes around) that don't need pydantic
  validation because nothing external ever constructs one directly.
- Deterministic algorithms: bipartite matching, genetic/NSGA balancing, feasibility analysis,
  role/rank scoring, seat ordering, slot-vocabulary rules.
- Validation functions that raise a domain error from in-memory state (`validate_draft_rounds`,
  `role_is_legal`) — they take the already-loaded rows as arguments; loading those rows is the
  service's job, not theirs.

Everything else — anything that calls `session.execute`, `session.get`, `session.add`, awaits a
repository method, or runs `asyncio.to_thread` to offload the pure algorithm above off the event
loop — is a method on a `services/<domain>/*.py` class, never a `domain/` function. `domain/`
code is exactly what you can unit-test with plain constructed objects and no `pytest.mark.db`,
no `AsyncSession` mock, no `asyncio.run`.

Do not force a class onto pure code just to "match the pattern": a `domain/` module with a
curated `__all__` and direct imports from services/tests **is** the correct shape for that code.
Forcing a singleton class onto a pure algorithm is the "pointless split" the app-service
refactor's own correction pass explicitly walked back — see §6-7 of
`docs/plans/2026-08-20-app-service-oop-repositories.md`.

## Session and transaction ownership

- `AsyncSession` is always a parameter, threaded through every layer below `rpc/`. Nothing
  below `rpc/` ever calls `db.async_session_maker()` or opens its own session.
- Repository write methods (`create`, `update`, `delete`) **flush only**. `commit()`/`rollback()`
  are decided by the caller that owns the unit-of-work — usually the `rpc/*.py` handler, inside
  or just after `c.envelope`'s `op(session)` callback (see `rpc/draft.py`'s explicit
  `await session.commit()` after every mutating handler).
- A service method that needs a read-then-write invariant to hold (the pick-selection race, a
  locked re-seed) does the locking read itself via a repository's `get_for_update`/
  `with_for_update(skip_locked=True)` method — never a bare `sa.select(...).with_for_update()`
  inlined in the service, and never generalized into `BaseRepository.get(..., lock=True)`; each
  locking shape is preserved verbatim in its own named repository method.

## Events leave through the outbox, never `broker.publish`

A service never publishes to RabbitMQ from inside a request. It calls
`shared.messaging.outbox.enqueue_outbox_event(session, event, exchange=..., routing_key=...)`
in the *same transaction* as the mutation, so "the row changed" and "the world was told" commit
or roll back together. **Every service that writes outbox rows also drains them**: its
`serve.py` schedules `shared.messaging.outbox.drain_outbox(session_factory, broker)` every
second (tournament, stats-worker, app, balancer, analytics-svc, the discord bot). The drain takes its batch
`FOR UPDATE SKIP LOCKED` and holds the locks until the one commit that ends the pass, so any
number of drains across services and replicas never publish a row twice; each publish gets 10 s, a batch starts
none after 20 s and ends at its first timeout (so it commits inside pgBouncer's 60 s idle-in-transaction limit),
failures retry with exponential backoff capped at 300 s, and the 20th failure of the event itself (an unknown
exchange, a refused or unencodable message) parks the row as `dead` (kept for inspection, never drained again;
`outbox_dead_total`). A broker that is down or unreachable never counts toward the 20. Published rows are
deleted after 7 days by `purge_outbox`, a daily job tournament-svc alone schedules (the purge is
table-wide). One relay per service means no service's events stop
flowing because another service is down (they all did, when tournament-service ran the only
drain).

The exceptions that stay direct, and why: `publish_required` for a replay request (an
unroutable request must fail the caller, not sit in a table), `MatchLogProcessedEvent` (a reply
to a bot with no transaction of its own), `FetchRankEvent` (Redis-deduped sweep), balancer
jobs (their state lives in Redis, there is no transaction to join), and the discord bot's own
gateway events (`UploadMatchLogEvent`, `DiscordMemberChangedEvent`: the bot has nothing to
commit). Anything else publishing from a request or a consumer is a bug.

- Event payloads are Pydantic models in `shared/schemas/events.py` and **must** carry
  `event_id` — `enqueue_outbox_event` raises `ValueError` without one. Delivery is
  at-least-once, and **no consumer dedupes on `event_id`**: every consumer is idempotent through
  its own state — a job row's status (`claim_job`, `run_job`'s runnable-status guard), a
  version fence (`result_version` on the Challonge push, `revision` on `match.ingested`), a
  `discord_message` row's status machine, or an operation that is naturally repeatable (drop a
  cache key, reload a registry, re-render a card from current state). A new consumer must be
  one of those; a deterministic `event_id` (`challonge_push:<encounter>:<version>`,
  `achievement:<ws>:<tournament>:<source>:<key>`) makes a duplicate attributable in logs and
  is the hook for a dedupe table if one is ever needed.
- Exchange/queue/DLQ names are constants in `shared/messaging/config.py`. Every queue a service
  consumes has its DLQ declared by that service at startup
  (`shared.messaging.topology.declare_dead_letter_queue` over an `_OWNED_DLQS` tuple): RabbitMQ
  creates nothing for a dead-letter routing key, so an undeclared DLQ means expired and
  rejected messages vanish. `backend/tests/test_messaging_config.py` fails on a queue constant
  no `subscriber(...)` names and on a DLQ constant no service declares — that is how two
  produced-but-never-consumed events and eleven undeclared DLQs were found.
- Exactly one service owns each queue (`NOTIFICATION_DELIVERY_QUEUE` → app-service's
  `services/notification_delivery/consumer.py`). Two consumers of one queue is a bug, not
  fan-out; fan-out is two queues bound to the same exchange. A per-replica reload signal (the
  discord bot's channel registry) is a server-named exclusive queue bound to the exchange, one
  per replica.
- Synchronous cross-service calls use `shared.messaging.request_dict(broker, payload, queue)`
  and nothing else — `broker.request()` returns a message, not a body, and mistaking the two
  is how the Discord entity endpoints shipped empty lists to production. They are for answers a
  request cannot proceed without (an ownership proof, a merge finalization, a voice-move
  report), never for telling another service that something happened.

## Realtime patches are part of the transaction

`shared/services/realtime_publisher.publish_event` / `publish_patch` persist a `WorkspaceEvent`
row on the caller's session and *then* push to Redis. Call them inside the mutation's
transaction so the persisted event id orders with the write; Redis failures are swallowed on
purpose (clients self-heal by refetching from the ordered event log). Topics come from
`shared/services/realtime_topics.py` — never a formatted string at the call site — and a patch
event names the client-cache `resource` it mutates so the frontend folds the delta instead of
refetching.

## Cache

Cache decorators live on `services/` methods, never on a repository or a `domain/` function.
Backends are registered per key-prefix in `src/core/caching.py`: cashews has no default backend
and raises `NotConfiguredError` for an unroutable key, so **every** entrypoint that can read or
write the cache calls `configure_cache()` before the first subscriber runs (`app-service/serve.py`).

Nothing invalidates by pattern (a `delete_match` is a keyspace `SCAN`; under load it times out and
the drop is silently lost). A read that a write can stale is cached with
`shared.services.cache_generations.versioned`, whose key carries the current *generations* it
names: `resource_generation(resource, "{tournament_id}")` for a tournament-scoped read,
`resource_generation(resource)` (any tournament) for an aggregate across them, or a service's own
name (`user_cache`, `division_grid/cache.py`). `emit`'s commit bumps the generations of every
resource it staled — one `SET` each, in the Redis all services share (`configure_realtime`) —
so another service's cached copy misses before the writer's `commit()` returns; the
`cache.invalidated` outbox consumer durably re-bumps only the generations not bumped since the
event (a lost commit bump): a value is `<hex>.<bump_ms>`, and re-bumping one the commit already
moved would only orphan entries cached since. A new cached read names its
generations; a new write only has to `emit` what it staled.

## Errors

Nothing below `rpc/` imports FastAPI. Services and domain code raise
`shared.core.errors.BaseAPIException`, imported as `HTTPException`
(`from shared.core.errors import BaseAPIException as HTTPException`) so raise/except sites read
like the FastAPI ones they replaced. `c.envelope` maps `status_code` through `status_to_code`
and flattens `detail` into the `{ok, data, error}` envelope; unhandled exceptions become
`internal`. Error codes are contract, not prose: `backend/tests/test_rpc_error_code_parity.py`
keeps them in step with the gateway.

`error.code` only says the status. A refusal an organizer can run into also names itself, so the admin
panel can say it in the reader's language:

```python
raise HTTPException(409, Refusal("grid_in_use", f"Cannot delete grid: {n} tournament(s) use its versions", count=n))
```

`Refusal` (`shared.core.errors`) is that English text, a `str` to everything that reads `exc.detail`.
`http_error` puts its code, its `field` and the values it carries into `error.details.fields[0]`. A new
code needs its text in both `frontend/src/i18n/messages/{en,ru}.json`, under `adminErrors.<code>`;
`frontend/src/i18n/admin-errors.parity.test.ts` reads this source and fails without one. The same
refusal raised in two places keeps one code.

## Cross-service data access

All services share one Postgres and one `MetaData`, so nothing *stops* a service from selecting
another's tables. The rule is: **read freely through `shared/repository` and `shared/services`;
write a table only through the module that owns its rules.** Most tables have one writing service
as well. The identity tables are the deliberate exception: registration, the mix roster, match-log
ingest and OAuth all have to create players, attach handles and grant workspace roles inside their
own transaction, so each of those tables has one shared **writer module** that every service calls:

| Table | Writer module |
|---|---|
| `players.user` (row creation, `auth_user_id` link) | `UserRepository.create_player` / `ensure_for_auth_user` / `link_auth_user` (`shared/repository/identity.py`) |
| `players.social_account`, `players.social_account_visibility` | `SocialIdentityService` (`shared/services/social_identity.py`) |
| `auth.*` rows (accounts, OAuth connections, API keys, tokens, roles, denies) | identity-service, through `shared/repository/identity.py` |
| `auth.user_roles` workspace grants | `shared/rbac/bootstrap.py` (plus the RBAC admin in `shared/repository/identity.py`) |
| all of the above, during a profile merge | `shared/repository/auth_merge.py` |

`backend/tests/test_identity_write_ownership.py` fails on a construction or link write outside
these modules. Any other table another service owns is written through that service:
`request_dict` for a command that needs an answer, an outbox event when it doesn't.

## Class + singleton, not a bag of functions, not a DI container

Every `services/<domain>/*.py` file exports exactly one class and one instance of it, built with
its collaborators' own singleton defaults:

```python
class DraftSelectionService:
    def __init__(
        self,
        *,
        teams_repo: DraftTeamRepository = DraftTeamRepository(),
        feasibility: DraftFeasibilityService = feasibility_service,
    ) -> None: ...


selection_service = DraftSelectionService()
```

This buys constructor-injectable collaborators for tests (`DraftSelectionService(teams_repo=fake)`)
without a DI framework — the default argument *is* the production wiring, and a test overriding
one keyword is the entire seam. Do not add a container, a factory registry, or a `Protocol`-based
interface for a service that has exactly one implementation; that is the abstraction
`ponytail`/the app-service correction pass exists to keep out.

## Repository rules

Unchanged, repo-wide, since `backend/docs/repository-boundaries.md`:

- Repositories accept an `AsyncSession`, return ORM models or row tuples.
- Repositories never import Pydantic, FastAPI/FastStream, cache clients, outbox publishers, or
  service settings.
- Write methods flush only.
- Large analytical queries (CTEs, window functions, leaderboards, ML feature extraction,
  achievement/recalculation queries) live in a domain's `queries.py`/service class, never behind
  a CRUD repository method.
- `backend/tests/test_repository_boundaries.py` enforces this by regex across every service.
  It exempts two named sets: `APPROVED_DIRECT_WRITE_FILES` (intentionally not CRUD — outbox
  draining, bracket advancement, bulk association-table updates) and
  `PENDING_REPOSITORY_MIGRATION` (debt, one line to delete per finished migration). Both are
  ratcheted — an exemption whose file stopped writing directly fails the suite — so neither
  list can rot the way the single allowlist did.

### Catalog reads

Characters, maps and modes are `CatalogEntity` rows (`kind="character"` / `"map"` / `"mode"`),
served as one `CatalogEntityRead` shape: a map's mode is `parent_id` / `parent` on the wire
too, expanded only when the caller requests `parent`. Public catalog reads are native per
discipline (`/api/v1/catalog/{discipline}/{kind}[/{id}]`, `CatalogEntityRepository(kind,
discipline=...)`); generic map existence checks use `CatalogEntityRepository("map")`.

Character statistics are one game's: `/api/v1/statistics/{discipline}/characters/playtime`,
`/api/v1/statistics/{discipline}/characters/{entity_id}/leaderboard`,
`/api/v1/users/{id}/characters?discipline=` and `/api/v1/users/{id}/compare/characters?discipline=`
(the old `/api/v1/heroes/…`, `/users/{id}/heroes` and `/users/{id}/compare/heroes` routes are
gone). Readers are bound to the request's discipline (`UserService.of(code)`,
`HeroQueries.of(code)`); a character, map or stat code of another game is a 404 / 422, never
an empty row under a borrowed label. The per-user maps read filters by `mode_id` and expands
`parent` / `character_stats`. Class and color live in a character's `attrs`.

Registration picks live in `registration.role_entity` with `entity_id`,
`entity_kind="character"` and an `entity` relationship; the collection remains
`hero_entries`. Its character-kind FK cascades on deletion and its two deferred
uniques still allow replacing or reordering a pick list in one commit.
Achievement rules carry `discipline`, `entity_id` and `entity_kind="character"` with
a composite FK that nulls only `entity_id` on deletion. Read schemas and the
create/update adapter retain the wire names `hero_id` / `hero`; registration retains
`top_heroes` and its `hero_id` references.

`discipline01` rewrote hard map and hero references and both kinds' pick-ban ids
(including snapshots and room events) through an old-id mapping that `legacy01` has since dropped. Side-pick
answers are side indexes and stay unchanged; preflight counts dangling soft ids, which stay unchanged too.
Games and mix-lobby maps have kind-constant composite FKs.

### Role ontology and team formats

`CatalogRoleRepository` is the ontology repository; `RoleRepository` remains the RBAC repository.
App-service startup projects `shared.disciplines` declarations into `catalog.role_dimension` /
`catalog.role`, with exactly one rated dimension per discipline and deactivation rather than
deletion for removed module roles. Workspace sub-roles use `<parent>_<slug>` codes and immutable
parents. Resolve every reference against the owner's discipline, dimension and workspace.

Assignments store one leaf through `(role_id, dimension_id)`. Composite assignment/quota FKs into
`catalog.role` are `DEFERRABLE INITIALLY DEFERRED`. `RoleRef` is the wire boundary:
`{dimension, role, parent}` codes, with a derived output-only parent that inputs ignore.
The domain uses module codes and ontology nodes, not API role enums. `flex` remains only an
open-slot key; it has no catalog row or assignment.

`roster.team_format` owns relational sizes, dimension modes and quotas. A tournament gets an
editable copy; a mix freezes its copy at creation. The legacy slot and role columns and the
migration-only reconciliation tables are gone (`legacy01`).
The [P2 release guide](../docs/multi-game-p2-roles-release.md) lists wire changes and cutover gates.


## Import layering, enforced

Every RPC service carries an `.importlinter` with the three contracts that fall out of the five
layers, checked by `uv run --project .. lint-imports` from the service directory and by CI
("Per-service import layering" in `lint-backend.yml`):

- `rpc-no-sql` — `src.rpc` imports no `sqlalchemy` (handlers annotate the session as `Any`);
- `domain-is-pure` — `src.domain` imports neither `src.services`, `src.rpc`, `src.core.db` nor
  `sqlalchemy`, directly or transitively (so a domain module cannot reach a wire schema that
  pulls in the ORM either);
- `services-dont-import-rpc`.

`app-service` adds a `services-independence` contract (`services.user` and `services.workspace` never
import each other), and `stats-service` a `read-services-layers` contract for its public
read surface (`services.achievement_reads` → `services.user` → `services.{hero,map,statistics}`),
which grandfathers three pre-existing `map.service` imports by name so they cannot grow silently.
`tournament-service` roots `shared` as well, so its `rpc-no-sql` also forbids `shared.repository`
(a handler reaches a row, lock included, through a service method), its `domain-is-pure` also holds the
engines it owns in `shared.domain` (`best_of`, `bracket`, `flow`, `stage`), and it adds `schemas-are-wire`:
`src.schemas` imports no `sqlalchemy`, `shared.repository` or `src.services` (builders that load
data, such as `services/registration/read_model.py`, live in services). A
flat service needs nothing beyond the three above. `backend/.importlinter` covers the `shared` kernel
(`shared.*` never imports a discipline module directly). A new service copies the first three
contracts of `stats-service/.importlinter`.

## What actually lives in `serve.py`

"Registers subscribers, no business logic" is the rule; the honest list of what a real
`serve.py` also does is: `setup_logging`/`setup_sentry`/`setup_tracing`, `make_rabbit_broker`,
`configure_cache()`, `start_worker_metrics_server`, health checks, the scheduler loops (each
wrapped in `observe_scheduled_job`, e.g. the outbox drain), and `@app.on_shutdown` client
teardown. Event *consumers* are subscribers too, but they belong in a module
(`services/tournament_events.py`, `rpc/<domain>.py`) that `serve.py` calls `register(...)` on —
a handler body in `serve.py` is business logic in the entrypoint.

`identity-service` was the long-standing exception — 55 `@broker.subscriber` handlers inline in
a 1091-line `serve.py`, no `src/rpc/` package — and is now split like everything else
(`src/rpc/{tokens,auth,oauth,api_keys,rbac,players,avatars}.py`). Its envelope helpers stayed
identity-local in `src/rpc/_common.py` rather than moving to `shared.rpc.common`: this service
takes a flat `data` dict and resolves the caller from a bearer `data["access_token"]` itself,
so the shared `{payload, query, identity}` decoders do not apply.

## Two credentials, one branch

`Authorization: Bearer` carries either a **session JWT** or a **workspace-scoped API key**
(`owt_sk_<public_id>_<secret>`; legacy `aqt_sk_` keys still validate). Exactly one place in the backend knows the difference:
`rpc.identity.validate_token` → `services/token_validation.py::TokenValidationService.validate`,
which asks `ApiKeyService.is_api_key` and forks. Both branches return the same
`schemas.TokenPayload`, the gateway injects it into every RPC as `data["identity"]`, and
`shared.rpc.identity.rehydrate_user` rebuilds an `AuthUser` from it. Everything downstream —
every gate in every service — sees one shape and must keep it that way: a handler that inspects
`credential_type` to decide authorization has re-implemented the fork in the wrong layer.

An API key's payload is its **owner's RBAC, narrowed**
(`services/api_keys.py::ApiKeyService.validate`):

- `is_superuser=False`, `roles=[]`, `permissions=[]`. The emptiness is deliberate, not an
  omission. Global permissions would ignore the key's workspace, and role *names* are worse:
  `AuthUser._has_admin_equivalent_role` and `is_workspace_admin` short-circuit
  `has_workspace_permission` (`shared/models/identity/auth_user.py:167-207`) on a name like
  `owner`/`admin` before any permission is examined, so a key carrying one would inherit its
  owner's whole workspace instead of its scopes.
- `denies` is the owner's deny overlay, **verbatim**. It is the one thing that must not be
  narrowed: `has_workspace_permission` checks `is_denied` first, so dropping it makes negative
  RBAC fail open for keys.
- `workspaces` has exactly one entry — the key's workspace — with `rbac_roles=[]` and
  `rbac_permissions` set to the key's scopes **intersected** with what the owner effectively
  holds there. The intersection is the whole security model: a key cannot outrank its owner, and
  revoking the owner's grant revokes the key's.
- `credential_type="api_key"` plus an `api_key` block (`id`, `public_id`, `workspace_id`,
  `scopes`) for the consumers that legitimately need the credential itself. It carries no
  numbers: quotas live in the `quota` schema and are enforced by `shared/quota/`, which every
  service calls at the operations that cost something (`quota.charge` / `quota.lease`). Two
  scopes are checked on every metered call — the workspace's shared budget and the
  key's/session's own — and the tighter one refuses. The client-side contract, the seeded
  numbers and the refusal shapes are published in
  [`../docs/api-rate-limits.md`](../docs/api-rate-limits.md). There is no per-key config policy:
  an API client passes the same solver arguments a browser does.

Because the intersection is already written into `rbac_permissions`, an API key is authorized by
the ordinary path: `AuthUser.has_workspace_permission`, the single source of truth for
precedence. Do not add scope checks alongside it.

A scope **is** a permission name from `PERMISSION_CATALOG` (`shared/rbac/catalog.py`) —
`team.create`, `registration.approve`, the `admin.*` wildcard — not a parallel taxonomy.
`shared/rbac/scopes.py` owns that vocabulary: `normalize_scopes` (expands legacy aliases, drops
names retired from the catalog), `unknown_scopes` (creation-time validation), `scope_pairs`, and
`scope_grants` for the rare gate that must test scopes directly. Keys minted before scopes were
real carry `balancer.jobs`; `LEGACY_SCOPE_ALIASES` maps it to `team.create`, the permission the
balancer job paths already checked, so no data migration is needed. An empty scope list means
zero permissions — there is no implicit default.

Key and session management stay JWT-only, and structurally so rather than by an explicit check:
those handlers resolve the caller through `src/rpc/_common.py::with_active_user` →
`TokenValidationService.resolve_active_user` → `_resolve_bearer`, which JWT-decodes the bearer
(`services/token_validation.py:99-102`). An `owt_sk_` string is not a JWT, so it would 401 (the
gateway already refuses it with 403 `session_required`). That
covers creating/updating/revoking keys, logout and logout-all, session list and revoke, and the
`/api/auth/me` family (profile read/update, delete, password change) — a key can neither mint
another key nor extend a session. Login and refresh never see a bearer at all: they take
credentials or a refresh token from the request body.

The same problem exists outside identity: a handler that authorizes by `user.id` (a workspace's
owner, a team's captain, "my inbox") never consults `rbac_permissions`, so a key's scopes do not
bound it. Such a route is marked `SessionOnly` in the gateway's route table, which refuses an API key
with 403 `session_required` before the RPC. The worker needs no branch of its own. Adding a handler
like that means setting the flag; see [`../gateway/README.md`](../gateway/README.md) § "Session-only
routes".

A third payload never rides a bearer at all: **`credential_type="discord"`**, the bot acting for
the account that linked the Discord user who pressed a button on a notification card.
discord-service calls `rpc.identity.discord_identity` with the clicker's Discord id (which
Discord signs; the button carries only the action and its target) and gets that account's
ordinary `TokenPayload` back, or `not_found` when nothing is linked -- the OAuth link *is* the
credential. The payload is the owner's full RBAC, unnarrowed, because the bot can only ever run
the fixed, self-service action list in `discord-service/src/interactions/actions.py`, each
through the same user RPC the site calls; widening that list is a reviewed change there, not a
scope on the credential. The type exists for the journal alone: `record_audit` stores such rows
with `source="discord"` and a `(via Discord)` actor suffix. Like `oauth_discord_guilds`, the
subject has no gateway route and trusts the internal broker.

## Gateway contract

The Go gateway is the only HTTP surface; it publishes to `rpc.<service>.<domain>.<method>` and
waits for the envelope. Three things must agree for a route to exist, and none of them is
checked at startup — a missing subscriber shows up as a client-side *timeout* with nothing in
the logs:

1. the gateway route table (`gateway/internal/<service>/`),
2. the `@broker.subscriber("...")` literal,
3. `src/openapi_docs.py` (prose) and `src/openapi_schemas.py` (request/response shapes), keyed
   by subject and merged into the published OpenAPI by
   `backend/scripts/export_openapi_schemas.py`.

`backend/tests/test_rpc_route_parity.py` statically compares (1) and (2) for all seven RPC
services. It resolves f-string subjects (`f"rpc.app.{prefix}.admin_list"`) as templates, because
a factory that registers twelve subjects from one literal would otherwise read as twelve
orphans. Nothing checks (3): an openapi entry missing for a live subject only shows up as a hole
in the published API docs.

## Testing conventions that fall out of this

- `domain/` — plain `pytest` functions, constructed objects, no fixtures, no `pytest.mark.db`,
  deterministic. This is where property-style and exhaustive-case tests belong (bipartite
  matching, slot-vocabulary edge cases, seat-order rules).
- `services/<domain>/*.py` — either a real-Postgres integration test (`test_draft_integration.py`
  style: a throwaway session against migrated schema, exercising the full flow) or a unit test
  against a fake repository passed to the constructor. Prefer the former for anything with a
  concurrency-sensitive repository method (locking reads, optimistic-lock finalize); it is the
  only way to actually exercise the lock.
- `rpc/<domain>.py` — `backend/tests/test_rpc_route_parity.py`-style contract tests (route
  presence, auth requirements) rather than re-testing business logic already covered one layer
  down.

## Checklist: adding a new domain (or a new file inside an existing one)

1. **Repository first.** If the domain needs new CRUD, write the repository methods in
   `shared/repository/<x>.py` before any consumer code — this is the "shared prerequisite"
   step; every layer above it depends on the exact method shape.
2. **Pure logic next, if any.** Any algorithm/validation/scoring that doesn't touch a session
   goes in `src/domain/<x>.py` (or `shared/domain/` if more than one service will use it), with
   a curated `__all__`. Write and run its tests with no DB fixture before touching a service.
3. **Service class.** One class, one singleton, constructor-injected repositories/domain
   collaborators with singleton defaults. `session` is a method parameter, never stored on
   `self`.
4. **RPC handler.** One `@broker.subscriber` per method, decoding via `src.rpc._common`
   (`c.q1`, `c.require_id`, `c.gate_*`, `c.envelope`), calling exactly one service method, no
   inline SQL, explicit `session.commit()` if the handler mutates.
5. **Side effects, if the handler mutates.** Outbox event (same transaction) for anything
   another service must learn about; `publish_patch`/`publish_event` for anything a connected
   client is watching; cache invalidation for any prefix the write invalidates.
6. **Contract.** Gateway route + `openapi_docs.py` + `openapi_schemas.py` entries for the new
   subject; a new table also needs an Alembic revision in `backend/migrations/`.
7. **Verify:** `ruff check`, the service's `pytest` suite (with a real, migrated Postgres —
   `alembic upgrade head` first if the DB is fresh), `python -c "import serve"` to catch import
   cycles, `lint-imports` if the service has an `.importlinter`, and the repo-wide guards in
   `backend/tests/` (`test_repository_boundaries.py`, `test_rpc_route_parity.py`,
   `test_rpc_error_code_parity.py`, `test_discipline_module_boundary.py`). Anything game-specific
   (a game code, role, catalog label, identity provider, stat code, asset folder) belongs in
   `shared/disciplines/<code>/` or comes from the registry/ontology:
   `uv run python scripts/check_discipline_literals.py` (D99) fails on such a literal anywhere else
   unless `scripts/discipline_literal_exceptions.json` names it exactly, with an owner and removal
   event.
