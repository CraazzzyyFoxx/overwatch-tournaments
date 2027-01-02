# Analytics Service (`analytics-svc` + `analytics-worker`)

Post-tournament analytics for OWT: rating shifts, per-player performance, placement
distributions, encounter quality and player anomalies. It is the authority for the
`analytics` Postgres schema and for the ML model registry that produces those numbers.
See [`../../docs/architecture.md`](../../docs/architecture.md) for how it fits into the
wider platform.

This directory builds **one image that runs as two headless FastStream (RabbitMQ)
processes**. Neither serves HTTP. External traffic arrives as `/api/analytics/*` at the Go
gateway, which translates each route into a request/reply RPC call on `rpc.analytics.*`
with an `x-deadline-ms` budget and expects an `{ok, data, error}` envelope back.

The split exists because an RPC reply must fit inside that deadline and ML training does
not — a backfill runs for many minutes. So:

- `analytics-svc` may read, apply light mutations, and **create** jobs; it must not run
  ratings recomputation, training, or inference, and must not import `serve` or subscribe
  to the `ANALYTICS_*` queues (those durable queues would then be double-owned and
  messages would round-robin between the two processes).
- `analytics-worker` may take as long as it needs; it never answers an RPC call.

| | `analytics-svc` | `analytics-worker` |
|---|---|---|
| **Entry point** | `serve_rpc.py` | `serve.py` |
| **Run command** | `faststream run serve_rpc:app` | `faststream run serve:app` |
| **Compose profile** | default | `workers` |
| **Transport** | RabbitMQ request/reply (`rpc.analytics.*`); no HTTP | RabbitMQ durable job queues; no HTTP |
| **Metrics** | Prometheus on `WORKER_METRICS_PORT` (dev 9107, prod 9108) | Prometheus on `WORKER_METRICS_PORT` (dev 9106, prod 9106) |
| **Resources (compose)** | 1 CPU / 512M | 8 CPU / 4G, `/opt/owt/models` + feature-cache volumes |

Prometheus scrapes `analytics-svc:9108`. In `docker-compose.yml` the dev block sets
`WORKER_METRICS_PORT=9107`, so dev scraping of `analytics-svc` does not work; production
sets 9108 and is consistent. This is a defect, not a convention.

## Responsibilities

- **Rating shifts** — the Points, Linear and OpenSkill (Plackett-Luce) algorithms that turn
  tournament results into per-player division shifts, each stored with its posterior sd
  (`shift_sd`); the read API turns `(shift, shift_sd)` into a probability-gated division
  forecast (`src/domain/`, `src/services/analytics/`). Recalculating a tournament also rewrites
  the v1 rows of every later tournament of its workspace that already has them.
- **Player strength** — impact per map against everyone with the same map result, shrunk by the
  maps played, with its precision. A formula over the stored impact points: no training, no
  artifact. Stored in `analytics.performance` under the algorithm row `Performance ML v2`; both
  names are storage keys. Players are compared within the role they played, not the roster's.
- **ML signals** — Bayesian models and Monte Carlo simulation, for
  shift v2, predicted standings, match quality and player anomalies
  (`src/services/ml/`). `analytics.standings_distribution` is the only source of placement
  predictions; a scalar "predicted place" is the rounded mean, derived at read time.
- **Win model** — a team's strength before a tournament is `rank_weight · mean rank + elo_weight · mean Elo`, give or take
  `spread`; a map is won with the logistic chance of the difference. The Elo is replayed on every read from the game's
  finished tournaments, across communities; hidden tournaments and communities do not count, nor does one without an end
  date or one whose last day is not before the first day of the tournament in question. The three numbers are fitted on
  the 30 latest tournaments that were over before the cutoff started and stored as the `standings` artifact, which never
  forecasts a tournament that started before its training data ended.
- **Frozen forecast** — the forecast (and the strengths it starts from) is rewritten until the first result is confirmed and
  then left alone for good, even if that result is taken back, so over- and underperformance keeps one yardstick. Only the
  CLI's `infer` and `backfill` write one later, also where there is none.
  Until then the public tournament read has no `predicted_place` and the standings distribution is empty, except for a
  viewer with `analytics.update` in the tournament's own workspace: the numbers would be a hint for the predictions.
- **Title odds** — while a tournament is live, every team's chance to win and its likely places, on the real bracket: the
  frozen strengths are corrected by the series played so far and the rest is played out 1000 times with the engines that
  run it (`src/services/live_odds.py`, `src/domain/odds.py`). One row per tournament in `analytics.tournament_odds`,
  `ready`, `waiting` (who plays on is not known yet), `unsupported` or `failed`; `start` keeps the chances from
  before the first result. `analytics.tournament_odds_step` keeps the title chances after each change of the results or of the bracket.
  This service only writes them: `rpc.tournament.odds_get` of tournament-service serves them,
  since it knows when predictions are open.
- **Model lifecycle** — training, calibration, backtesting, and the
  artifact registry that marks one artifact active per model kind.
- **Recompute orchestration** — one `AnalyticsJob` row per recomputation, its staged
  progress, its terminal status and its result summary.
- **Anomaly review** — reviewer verdicts on flagged performances, unique per
  `(tournament, player, kind)`, so a reviewed anomaly is not raised again on recompute.
  The public tournament read carries flags only for a viewer with `analytics.update` in the
  tournament's own workspace; everyone else gets empty `anomalies`. The same right answers
  them (`feedback_submit`), and only a flag that exists takes an answer. The player-anomaly
  and feedback reads, and `anomaly_flags` of match quality, need the global `analytics.update`.
- **The low-rank estimate** (`kind = 'underrated'`) — `score` is the chance that at the
  player's next tournament in the workspace the rank is raised by 200 or more beyond the
  median change. `confirmed` answers "raise the rank", `dismissed` "the rank is right". The
  stored score is the one before the answer; the reads add the answer
  (`DisciplineSpec.answered_estimate`, which needs no analytics module). No answer changes a
  rank. How it is fitted: "Fitting the low-rank estimate" below.
- **Hidden tournaments** — the public reads of one tournament, its analytics and streaks,
  answer 404 to a viewer who may not see it.

Analytics never ingests: match logs and tournament results are owned upstream. It only
derives numbers from what is already in the database.

## Interface

`analytics-svc` subscribes to the `rpc.analytics.*` namespace. Method groups:

| Group | What it covers |
|---|---|
| Algorithm reads | The `analytics.algorithms` registry that every derived number points at. |
| Signal reads | Tournament analytics, streaks, performance, standings distributions, match quality, player anomalies, per-player explanations. |
| Artifact reads | ML model artifacts, optionally filtered to the active one per kind. |
| Job reads | Active job, recent job list, single job by id. |
| Light mutations | Manual shift override and anomaly-feedback upsert. |
| Job control | Create a job (`compute` or `train_ml`), plus the `recalculate` and `points` wrappers that create a scoped `compute` job. |

The full method list with request/response schemas is published at `/api/docs`, generated
from `src/openapi_schemas.py` (`OPERATIONS`) and `src/openapi_docs.py` (`DOCS`).

**Durable queues consumed** — by `analytics-worker` only, all declared in
`shared/messaging/config.py` with a `dlx` dead-letter exchange and a per-queue message TTL:

| Queue | Payload | Runs | TTL |
|---|---|---|---|
| `analytics_job` | `AnalyticsJobRequested` (job id only) | The unified pipeline: dispatch by `AnalyticsJob.kind` to ratings recompute + ML inference (`compute`) or training (`train_ml`) | 1 h |
| `tournament_state_changed` (bound to `tournament.events`, key `tournament.state.changed`) | `TournamentStateChangedEvent` | A tournament whose derived status becomes `completed` gets a `compute` job (`src/worker/tournament_events.py`): the `create_job` gates minus the actor, skipped and acked for an unverified workspace or an active job | 5 min |

Each has a matching `<queue>.dlq`, declared by `analytics-worker` at startup.

**Dispatch** — every request event above that analytics sends (`AnalyticsJobRequested`) is an
outbox row written in the request's own
transaction (for a job, the same one that creates the row), relayed by the
`event_outbox_drain` tick that both processes run every second.

**Realtime** — `analytics-worker` publishes job lifecycle events (`analytics_job.<status>`,
carrying staged progress and any error) to the `workspace:{id}:analytics_jobs` topic. Each
event is persisted as a `realtime.workspace_event` row and pushed to Redis; the gateway
fans it out to WebSocket clients. Events are workspace-scoped — a job with no
`workspace_id` publishes nothing. Redis being unavailable degrades to "no progress
events", not to a failed job.

**Scheduled work** — `analytics-worker` runs two APScheduler jobs, and both processes run the
1 s `event_outbox_drain` (safe on any number of replicas):

- `analytics_late_changes` every 5 minutes (`src/worker/late_changes.py`) creates a `compute` job for each
  finished, visible tournament of a verified workspace whose logs or results are newer than its last
  one for all algorithms: after 10 quiet minutes, for changes of the last 7 days, at most 3 failed runs per change. It
  first fails jobs left active for over 2 hours that this worker is not running, since each blocks its
  workspace. Like the resume of a redelivered `running` job, this relies on `analytics-worker` being
  a single replica.

- `analytics_live_odds` every 15 seconds (`src/worker/live_odds.py`) recomputes the odds of each live tournament of a
  verified workspace whose `tournament.recalculation_state.completed_generation` is newer than the one its odds were
  computed from, hidden ones included. A write emits the `tournament.odds` resource, which carries no numbers. A run
  that fails is stored as `failed` and waits for the next result.

The service publishes no domain events of its own.

## Data owned

Writes the whole `analytics` schema: `algorithms`, `player_shift`, `shifts`, `performance`,
`standings_distribution`, `tournament_odds`, `tournament_odds_step`, `match_quality`, `player_anomaly`, `anomaly_feedback`,
`ml_model_artifact`, and `job`. Every derived row but the odds is keyed on `algorithm_id`, so two
algorithms can hold different opinions about the same `(tournament, player)` without
overwriting each other. It also writes `realtime.workspace_event` rows for job progress and
`event_outbox` rows for its queue dispatches.

Reads, never writes: `tournament` (the `tournament.player` roster slot that every number is
anchored on, plus teams and standings), native `stats` observations through their bound
`encounter.game`, `registration`, `tenancy`, and `division_grid` (for canonical division
resolution). Match features and match-quality scores retain observed `source_position`
home/away orientation, not encounter slot order. Ranks, and the roles that divisions, ratings and
forecasts are keyed on, come from the roster; player strength and the flags use the role played.

Concrete features, models and the canonical division scale belong to the discipline module
(`shared/disciplines/overwatch/analytics/`); this service reaches them only through
`DisciplineSpec.analytics` (`src/core/analytics_exports.py`) and keeps the feature cache, the
OpenSkill replay, artifact storage and the registry/jobs/orchestration.

**Discipline, role and algorithm scope.** The tournament that owns a request (the training cutoff, the tournament
to infer or back-test) decides which module runs; no code path defaults to a game. Its discipline cuts the history,
split, feature, rating-replay and cache-key scope (a feature-cache entry is keyed on discipline, feature version,
namespace and the existing workspace/tournament parameters). A cutoff of another discipline, or outside the
requested workspace allowlist, is rejected. An artifact belongs to the discipline whose module declares its algorithm
name and kind (`AnalyticsExports.MODELS`); a role artifact also sits on a rated role of that discipline, so
another algorithm sharing a kind and another game's same-code role (`support`) are never registered, activated or
loaded. A discipline that declares no analytics module (LoL) offers no algorithm, returns an empty summary from
automatic enrichment without a single write, and answers explicit train/infer/model requests with 422 before a job is
admitted or quota is charged. The CLI takes an optional `--discipline` that must agree with the tournament; a
`backtest` without `--cutoff` and an `evaluate` without `--from`/`--to` require it, and `backfill --from YYYY-MM-DD --to YYYY-MM-DD` visits the existing, non-hidden, supported tournaments that started on those UTC days, in tournament chronology.

**Measuring the shift methods.** `backtest` trains, activates and infers for real inside a transaction it rolls back,
with fold artifacts in a removed temporary directory, and scores the v2 shift and its baselines (no move, Points,
Linear, OpenSkill) by their agreement with the organizers' realised moves — what organizers did, not ground truth.
That transaction stays open across every fold's model fits, which pgBouncer ends after 60 s idle: run `backtest` on a
direct connection (`-e POSTGRES_HOST=postgres -e POSTGRES_PORT=5432 -e DB_PGBOUNCER=false` on the bundled database).
`evaluate` is read-only and scores the levels each method implies (organizer rank, no move, previous rank minus the
stored shift) on who wins the duel encounters of the next tournament: per method k of P(home wins) = σ(−k·Δlevel),
log-loss, Brier, AUC and coverage of stored rows.

**Fitting the low-rank estimate.** The weights are constants in
`shared/disciplines/overwatch/underrated_weights.py`, one set for all workspaces; nothing learns at runtime.
`uv run python fit_underrated_weights.py`, run from this directory against the production database, only reads: it fits
on every known outcome and on the answers given before the next tournament started, and prints four checks and the number
of new outcomes since the last fit. `--write` rewrites the file when every check passes; review and release it like code.
Refit when the script says a refit is due (300 new outcomes, about twice a year) and after a change of the impact or
strength formula, once the strength of past tournaments is recomputed.

The P4 regression oracle (`tests/fixtures/stats_feature_parity.json`) covers the encounter, round,
dominance and profile families; it supplies no fitted artifact. The frozen pre-move evidence for
shift prediction frames and the predictions of small fitted fixture models is
`tests/fixtures/ml_prediction_parity.json` with the model state and provenance in
`tests/fixtures/ml_pre_move/`. Both were captured once and are never regenerated: when a feature or
a model is deleted, its keys are deleted from them.

Migrations are central — there is one Alembic project at `backend/migrations/` and this
service ships none. Entity diagrams and column-level detail:
[`../../docs/database_erd.md`](../../docs/database_erd.md#analytics--analytics).

## Dependencies

- **PostgreSQL** — the shared database; the `analytics` schema plus the read-only sources
  above.
- **RabbitMQ** — RPC transport for `analytics-svc` and the three durable job queues for
  `analytics-worker`.
- **Redis** — realtime job-progress pub/sub only. Optional at the worker: a failed
  connection disables events and is logged, not fatal.
- **Filesystem** — trained artifacts under `ANALYTICS_MODELS_DIR` (the `analytics-models`
  volume) and the feature cache under `ANALYTICS_FEATURE_CACHE_DIR`. Both are worker-only
  mounts.

No external API calls, so no `proxy` egress.

## Configuration

`backend/env/analytics.env`, layered over `backend/env/common.env`. Both processes load
both files; compose then overrides per process.

Settings that change behaviour:

- `ANALYTICS_MODELS_DIR` — artifact storage root. Worker writes it, both processes read it.
- `ANALYTICS_FEATURE_CACHE_ENABLED` / `_DIR` / `_NAMESPACE` / `_TTL_SECONDS` — file-backed
  cache for expensive feature frames. Not a source of truth: bump the namespace or clear
  the directory after changing feature logic or reprocessing historical logs.
- Shift-model tuning in `src/core/config.py` (`SHIFT_W_TEAM`, `SHIFT_W_OS`, the
  rank-dependent `SHIFT_INDIV_*` scales and clamps, `SHIFT_DOMINANCE_*`,
  `SHIFT_PLACEMENT_FLOOR`, `SHIFT_CLAMP_TOP_GRID_REF`).
  Each carries a comment saying whether it applies at read time or needs a retrain to take
  effect — most need a retrain.
  `SHIFT_DOMINANCE_*` keep their meaning after `impact_v2`: dominance is now derived from
  `impact_rank`. New weights need one retrain of Shift v2 and apply to active and future
  tournaments only (historical shifts are not recomputed).
- `LINEAR_SHIFT_SCALE` — v1 linear scale (applied at read time; recompute v1 shifts to refresh
  stored rows).
- `FORECAST_CONFIDENCE_THRESHOLD` (0.8) — the probability a climb/drop needs before the
  forecast shows it; applied at read time, no recompute.
- `WORKER_METRICS_PORT` — Prometheus exposition only, not an API.
- `RPC_PREFETCH_COUNT` (default 16) — how many gateway RPC handlers `analytics-svc` runs at once (a
  process-wide permit pool, `shared.rpc.deadline.configure_rpc_concurrency`), and each RPC consumer's
  AMQP prefetch (QoS is per consumer, not per channel). The worker uses the broker default.

## Running

```bash
cd backend/analytics-service

# Light RPC service: reads, light mutations, job creation
faststream run serve_rpc:app

# Heavy compute worker: job queues + the late-changes check
faststream run serve:app
```

Under compose, `analytics-svc` starts by default; `analytics-worker` is behind the
`workers` profile:

```bash
docker compose --profile workers up -d analytics-worker
```

Both healthchecks in `docker-compose.production.yml` ask `GET /health` on `WORKER_METRICS_PORT`: 200 once
the broker connection is up and every consumer of the process runs.

## Operational notes

- **One active job per workspace.** `JobService` refuses a second create while one is
  `pending` or `running` and raises `JobConflict`, which job-control returns as `409`.
  Before answering "is a job active", the service reconciles rows whose progress contains a
  failed stage but whose status is still active.
- **Dispatch rides the outbox.** A job row and its `AnalyticsJobRequested` commit together, so
  no crash leaves a `pending` job with nothing to run it; with the broker down the event waits
  in `event_outbox` and the job stays `pending` until the drain relays it.
- **Failure is recorded, not retried.** `run_job` catches, rolls back, writes the stage
  detail plus a truncated traceback onto the row, emits a `failed` realtime event, and
  returns — the message is acked. Delivery is at-least-once, so `run_job` skips (acks and
  logs) a replayed event for a job that already `succeeded` or `failed`; a redelivered
  `running` job is run again, since on the single worker that means the attempt that marked
  it died with its connection. Recovery means creating a new job. A training job commits before
  each model fit (no transaction idles across a fit), so the artifacts it registered before a
  failure stay active. Messages that do dead-letter (TTL expiry, broker-side nack, a
  `tournament_state_changed` handler error) land on `<queue>.dlq`.
- **Do not scale `analytics-worker`.** APScheduler runs in-process with no leader lock, so
  a second replica would run the late-changes check twice and fail the other's running jobs.
  `ANALYTICS_WORKER_REPLICAS=0` keeps it stopped through a release (see the runbook). Replicating `analytics-svc` is
  fine.
- **Cost traps.** Training builds feature frames across every tournament up to the cutoff;
  the feature cache is what keeps that tolerable, and clearing it makes the next training
  run far more expensive.
- **Compute rebuilds its frames.** A compute job runs inference under
  `refreshing_feature_cache()`, so it never reads a frame cached before the job and sees
  results corrected after the tournament; training and backfill keep using the cache.

Shift and model recompute procedures live in
[`docs/runbook-shift-recompute.md`](docs/runbook-shift-recompute.md).
