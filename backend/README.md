# Backend

The OWT backend is a Python 3.15 monorepo of **headless [FastStream](https://faststream.ag2.ai/)
workers**. Each service is a long-running RabbitMQ RPC worker (not an HTTP server) that shares one
ORM/schema layer through [`shared/`](./shared/README.md). The **only** HTTP/WebSocket entry point is
the Go [`gateway/`](../gateway/README.md), which terminates HTTP, validates JWTs, and translates REST
routes into typed request/reply RPC over RabbitMQ (`rpc.<service>.<method>`) to these workers.

For the end-to-end request flow, edge topology, and data model see the system overview in
[`../docs/architecture.md`](../docs/architecture.md). For what goes where **inside** one
service's `src/` — the rpc/services/domain/repository/models layers and the rules for each —
see [`ARCHITECTURE.md`](./ARCHITECTURE.md).

Dependencies are managed as a single [uv](https://docs.astral.sh/uv/) workspace rooted at this
directory; each service still keeps its own `pyproject.toml` as a workspace member.

## Services

| Service dir | Compose service | Kind | Purpose |
| --- | --- | --- | --- |
| [`app-service`](./app-service/README.md) | `app-svc` | RPC worker | Game catalog, player identity (directory/search, admin, merge), workspaces, notifications, audit, binary assets |
| [`identity-service`](./identity-service/README.md) | `identity-svc` | RPC worker | AuthN/AuthZ: JWT, Discord OAuth, RBAC, workspace membership, custom domains/subdomains, API keys, player linking, service tokens, SSO |
| [`tournament-service`](./tournament-service/README.md) | `tournament-svc` | RPC + scheduler | Tournament lifecycle: CRUD, registration, brackets/standings, Challonge + Google Sheets sync, map veto, state machine, the organizer dashboard and tournament readiness; drains its own outbox rows (as every producing service does) |
| [`stats-service`](./stats-service/README.md) | `stats-svc` + `stats-worker` | RPC process + worker | Match-log ingestion/parsing, rank fetch (leader-locked), achievement evaluation, MVP-impact backfill; the public statistics, `/users/*` player-statistics and achievement reads with their read caches |
| [`balancer-service`](./balancer-service/README.md) | `balancer-svc` | RPC worker | Genetic team balancing + live draft; heavy solve in native Rust `tournament_balancer` (NSGA multi-objective) |
| [`analytics-service`](./analytics-service/README.md) | `analytics-svc` + `analytics-worker` | RPC worker + compute worker | Post-tournament analytics, split into two processes: `analytics-svc` (light RPC reads/mutations/job-control) and `analytics-worker` (heavy ML: Bayesian + Monte Carlo) |
| [`stream-service`](./stream-service/README.md) | `stream-svc` | RPC + scheduler | Tournament stream live-status: Twitch Helix `GET /streams` poll tick under an app token (leader-locked, admin-settings-gated) + public `rpc.stream.*` reads. Live state lives in Redis under a TTL; the participants' observed POV broadcasts and their Twitch VOD ids live in the `stream` schema, read back as per-VOD match timestamps |
| [`discord-service`](./discord-service/README.md) | `discord-worker` | Bot | discord.py bot: watches tournament channels, uploads match-log attachments to stats-service over RabbitMQ, delivers notifications, FastStream consumer |
| [`shared`](./shared/README.md) | — | Library | Single-source ORM + cross-service kernel; not a running service |

All workers start with `faststream run serve:app` (analytics has both `serve_rpc:app` and `serve:app`;
discord runs `python main.py`). The only ports they expose are Prometheus `WORKER_METRICS_PORT`s —
they are **not** HTTP APIs. HTTP is served exclusively by the gateway (`:8080`).

## Requirements

* [Docker](https://www.docker.com/) and Docker Compose.
* [uv](https://docs.astral.sh/uv/) for Python package and environment management (Python 3.15, pinned by `backend/.python-version`).

## General workflow

Dependencies are managed as a uv workspace. From `./backend/` install everything with:

```console
$ uv sync
```

Then activate the virtual environment:

```console
$ source .venv/bin/activate        # Linux/macOS
$ .venv\Scripts\activate           # Windows
```

Make sure your editor uses the workspace interpreter at `backend/.venv/bin/python`.

Shared SQLAlchemy models live in [`shared/models/`](./shared/README.md) (the single source of truth).
Service-specific business logic lives under each service's `src/`.

## Docker Compose (dev profiles)

Development behavior lives directly in the repository-root `docker-compose.yml`:

- source folders are bind-mounted for live reload (`--reload`),
- local PostgreSQL, Redis, and RabbitMQ are included by default,
- the gateway and nginx are part of the default stack,
- optional components (`analytics-worker`, `discord-worker`) live behind the `workers` profile.

### Start core dev stack

```console
$ docker compose up -d --wait
```

(Equivalent to `make dev-up`. The gateway and nginx come up by default — there is **no**
`--profile gateway`.)

### Start full dev stack (core + workers)

```console
$ docker compose --profile workers up -d --wait
```

(Equivalent to `make dev-up-full`.)

### Enter a running service container

```console
$ docker compose exec app-svc bash
```

### Environment files

Each service loads `backend/env/common.env` plus its own `backend/env/<service>.env`. Copy the
`*.env.example` templates to matching `.env` files before first start.

## Tests

Run every backend suite with coverage, as CI does (`scripts/test.sh`; needs `uv` and Docker for the
ephemeral test Postgres, which starts on demand):

```console
$ make test                            # all suites, then a report and htmlcov/index.html
$ make test SUITES=stats-service       # or: bash scripts/test.sh stats-service tournament-service
```

A suite is a workspace member (`shared`, `app-service`, …) or `tests`, the root cross-service suite.

A single suite runs directly against the ephemeral test Postgres from `docker-compose.test.yml`
(started on demand):

```console
$ uv run --env-file shared/testing/test.env pytest stats-service/tests
```

* The heavy suites (shared, app, stats, balancer, tournament, analytics) run on every CPU
  (`pytest-xdist`, `-n auto --dist loadfile`); each worker gets its own clone of `anak_test` for the
  run. Pass `-n 0` to run serially, e.g. one test under a debugger.
* The populated stats/ingest template databases (`p4_stats01_tpl_*`) persist in the test Postgres
  and are rebuilt only when the migrations or their seed code change.
* Tests never reach Redis: clients are fakeredis and cashews stays in memory; a real connect fails
  the test (`shared/testing/redis_guard.py`, `OWT_TEST_ALLOW_REDIS=1` to lift).
* asyncio debug mode is off; `PYTHONASYNCIODEBUG=1` turns it back on.

The historical migration cutover proofs in `tests/` skip their scratch-database tests by default
(`shared.testing.db.migration_proofs_enabled()`): they build databases at old revisions and take
hours. Run them deliberately, on the ephemeral test Postgres from `docker-compose.test.yml` only:

```console
$ OWT_MIGRATION_PROOFS=1 uv run pytest tests
```

## Migrations

Database schema is managed with [Alembic](https://alembic.sqlalchemy.org/); migration scripts live in
[`backend/migrations/`](./migrations) and target the shared models in [`shared/models/`](./shared/README.md).

* Apply migrations (`alembic upgrade head` inside `app-svc`):

```console
$ make migrate
```

* For interactive Alembic work, open a shell in `app-svc` (there is no `backend` compose service):

```console
$ docker compose exec app-svc bash
```

* After changing a model (for example, adding a column), create a revision:

```console
$ alembic revision --autogenerate -m "Add column last_name to User model"
```

* Commit the generated files in the `migrations/` directory, then apply with `make migrate`.

### Native statistics

The statistics moved into the `stats` schema on 2026-10-23
([release note](../docs/releases/2026-10-23-prod-cutover.md)). What the move pinned and the suites still hold:

App profile/compare aggregates use deterministic native observation order. Their compatibility
proof preserves the old goldens and verifies operand bits, denominators and bounded binary64
reduction error; a hundredth-place display change must follow the unchanged rounding of that
proven aggregate. This is not a general numeric tolerance or permission to change stored facts,
rank/threshold outcomes, best values/owners or metadata.
The four captured achievement weighted-rate metrics use a separate exact-operand proof for the
same deterministic reduction; condition eligibility, ranks, thresholds, evidence and awards
still require exact parity.
Baseline inputs use stable `(match_id, global user_id)` order. Their original golden is retained;
a SHA-pinned frozen-source capture independently supplies only the canonical-order mean/std and
direct impact/overperformance differences. Native outputs must match that reference exactly,
including float bits; there is no additional baseline/score tolerance.

What a match read and write looks like since:

- Parsed matches belong directly to an authoritative encounter. A nullable unique `encounter_game_id`
  carries only a proven game association; `source_map_index` preserves the original claim separately.
  Obsolete match `source` and `code` fields are removed; replay codes and official result sources remain.
- A match lists every participant it observed (any number, `participants`), in historical encounter slot order,
  not log array order; each carries its own `source_position`, optional `tournament_team_id`, the bound game's
  official `result` and its observed segment-0 `team_facts` (an unobserved fact is an absent key, never zero). There
  is no home/away pair. The original 7,348-match parity snapshot contained 3,691 reversed observations. Analytics
  retains original `source_position`; observed scores never replace official results. Only a proven game numbers a
  map; an unbound observation is listed with the series' other maps, without a number or a result, and continues to
  contribute ordinary statistics. `scripts/bind_match_history.py` binds the historical logs their series proves.
- `GET /api/v1/matches/{id}` adds a `statistics` document of the match's members (event-only members included),
  segments (positive only; segment 0 is the whole match) and every fact at every grain with the characters the facts
  name, and `GET /api/v1/matches/{id}/kill-feed` serves the whole event timeline; both use the match's own discipline,
  independently of nullable source-team metadata or current rosters. Deleted source teams do not remove observed
  numbers, and a dossier includes each observation only once across historical seats. User match rows carry the
  viewer's whole-match `facts` and every observed member's `member_totals`; achievement links carry `participants`.
- Admin writes reject obsolete fields, arbitrary team rebinding and maps conflicting with the game.
  New uploads use real content hashes and stored object references; unresolved valid uploads remain
  `awaiting_link`, not falsely successful. Downloads use the exact stored key.
  Order-dependent achievement rules defer uncertain series without granting new or revoking existing awards.
- A member merge with overlapping observations in the same match returns a conflict, not summed or
  deduplicated data. The merge's counts are `stats_matches`, `stats_players`, `stats_facts`, `stats_events`.
  Rule/outbox dependencies use native `stats.*` names.
