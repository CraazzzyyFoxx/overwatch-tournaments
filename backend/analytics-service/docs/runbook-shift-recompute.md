# Runbook: recomputing the division shift signal (team-result + hybrid)

The final methodology (after reverting the merit rewrite):
- **Points** — cumulative team W/L since the last division change, kept as a baseline (formula unchanged). `shift_sd` = √(Σ coef²·maps) over the rows the shift accumulates: map noise only, with no prior, so a short history reads more certain than it is.
- **Linear** — pure team-result (`map_diff` + `placement_score`). A player's history restarts at their latest division change; a tournament weighs `maps/(maps+4)` (match count when no maps were recorded); `shift_sd` = scale·s/√(1.5 + evidence), s = map-weighted sd of the raw signal over the recalculated frame.
- **OpenSkill** — the encounter-level Plackett-Luce replay over the 10 most recent tournaments by start date; `shift` = current division − the division of μ, `shift_sd` = σ in canonical divisions (σ/100 on the canonical grid).
- **OpenSkill + ML** — a team-dominant backbone (`shift_w_team`·Linear-team + `shift_w_os`·OpenSkill-mu) **plus an additive, clamped individual skill term** (player strength's `local_zscore` vs the same role + the adjacent division). Everyone the v1 ratings score gets a row; a player without a match log gets the backbone alone (`log_coverage` 0). A tournament with no log at all gets no rows. The strength/ceiling of the individual term are **rank-dependent**: they decay linearly with the canonical division number (1 = top … 40 = bottom) — small at the ceiling (the same +N up there is rare, noisy and pinned against the claim cap), large at the bottom. There is no NNLS fit. The backbone carries all of the team result: strength has it removed, so the individual scales are small and only a clear outlier moves. The individual term is symmetric: without an MVP lift a negative `local_zscore` lowers the shift; with one, the larger term applies. The MVP lift counts only with ≥ 5 logged matches. `shift_sd`² = (w_team·sd_team)² + (w_os·sd_os)² + sd_indiv², sd_indiv = the active individual term's per-match scale / √(logged matches); a positive shift scaled by the placement gate scales its sd too; newcomers keep the backbone sd only. An unknown component sd leaves `shift_sd` NULL (the forecast holds).
- **Player strength** (`analytics.performance`, algorithm row `Performance ML v2`: the names are storage keys) — over a tournament's scored maps, the playtime-weighted mean of a map's impact minus the usual impact of everyone with the same result (win, loss, draw), times `n/(n+3)`; `confidence` = `n/(n+3)`. Computed at inference from the stored `impact_points`: there is nothing to train and no artifact. Its cohort, and the key of the flag histories, is the role the player **played** (hero class with the most playtime), not the one on the roster.
- **The low-rank estimate** (`analytics.player_anomaly`, `kind = 'underrated'`) — the chance that at the next tournament in the workspace the player's rank is raised by 200 or more beyond the median change: a logistic regression over the team's map balance, the first appearance in the role, strength, the rank percentile in the role and the rank scale. Stored from 0.15, for at most a fifth of the players with a strength row. Its weights are code (`underrated_weights.py`), fitted by hand: [README](../README.md#data-owned).
- **The forecast division is read-time and probabilistic** (`src/domain/forecast.py`): the player's mis-rating is taken as N(`shift`, `shift_sd`²) in canonical divisions; the shown move is the largest k ≤ 3 with P(m ≥ k − 0.5) ≥ `FORECAST_CONFIDENCE_THRESHOLD` (promote), else the same for a drop, else hold. The API `confidence` is the probability of the shown outcome (for hold P(−0.5 < m < 0.5)); a row without `shift_sd` holds with confidence 0. The move is applied on the canonical ladder and maps back to the nearest tier of the tournament's grid (never outside it).

## A release that changes strength, the impact formula or the standings model
Such a release is followed by steps in a fixed order, and until the last one `analytics-worker` must not run. Every five
minutes it recomputes finished tournaments whose logs or results changed, and it computes a tournament the moment it
finishes: in between that would judge new strength against old histories and apply the previous Shift weights, and the
steps below repair neither the shifts nor the flags. Without a standings model of the new version it writes no forecast and
marks the title odds of every live tournament `failed` until its next result. An old worker would also write old scores over
the new ones, under the same algorithm row. So it stays stopped from before the rollout until the steps are done, and the
steps run in one-off containers.

The release that replaces the smurf flag with the low-rank estimate (migration `underrate01`) holds the worker the same
way: an old worker that finishes a tournament after the migration writes `smurf` rows again. When that release changes
neither strength nor the impact formula it needs steps 1 and 2, the `smurf` check and the start in step 4, and step 5.

**1. Hold the worker**, on the host, before the release is started. The rollout starts every service, so stopping the
container is not enough:

```bash
cd /root/overwatch-tournaments
C="docker compose -f docker-compose.production.yml"
HOLD=$(date -u +%FT%TZ); echo "$HOLD"   # write it down: step 5 needs it
printf '\nANALYTICS_WORKER_REPLICAS=0\n' >> .env
$C stop analytics-worker
$C ps --all analytics-worker   # exited; no `exec` or `run` of the ML CLI is left either
```

Keep the hold under six days: the automatic check looks back seven, and so do the events step 5 reads.

A job this interrupts is run again later (step 5).

**2. Release** as usual. The migrations and the rollout leave the worker at zero copies. Then:

```bash
export IMAGE_TAG=<the new tag>
$C ps --all analytics-worker   # no container
$C ps stats-worker             # on the new tag, healthy
grep -E 'SHIFT_W_TEAM|SHIFT_INDIV_SCALE' backend/env/analytics.env   # nothing: the environment wins over the new defaults
q() { $C exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 "$@"' sh "$@"; }   # an external database: its own psql
# The training cutoff: the latest Overwatch tournament that is not hidden, in the order the training itself uses.
LATEST=$(q -Atc "SELECT id FROM tournament.tournament WHERE discipline = 'overwatch' AND NOT is_hidden
  ORDER BY coalesce(start_date, created_at) DESC, coalesce(end_date, start_date, created_at) DESC, id DESC LIMIT 1")
echo "$LATEST"
# Tournaments that are being played and have no team strengths from before they started, the first one first. Hidden ones
# are left out: a community's Scrims container is one, it is always live and never gets strengths.
running() { q "$@" -c "SELECT t.id, t.start_date, t.name FROM tournament.tournament t
  WHERE t.discipline = 'overwatch' AND t.status = 'live' AND NOT t.is_hidden AND NOT EXISTS (
    SELECT 1 FROM analytics.standings_distribution d WHERE d.tournament_id = t.id AND d.strength IS NOT NULL)
  ORDER BY coalesce(t.start_date, t.created_at), t.id"; }
running
ML="$C run --rm --no-deps -T -e DB_STATEMENT_TIMEOUT=1800000 analytics-worker python -m src.services.ml.cli"
```

**3. Recompute**, one after another, each finished before the next: impact, the strength made of it, what is fitted on
strength, then the standings model. A release that brings all of them takes every step; one that does not bump the impact
formula (`FORMULA_VERSION`) starts at c:

| | What | Command | Needed when |
|---|---|---|---|
| a | Impact baselines | the snippet below | the impact formula changed |
| b | Impact of all history; its summary must count 0 `failed` | `$C exec -T stats-worker python backfill_impact.py` | the impact formula changed |
| c | Strength of past tournaments | `$ML backfill --from 2019-01-01 --to $(date -u +%F) --models performance` | strength or the impact formula changed |
| d | Weights of the low-rank estimate | `uv run python fit_underrated_weights.py --write`, from a checkout in `backend/analytics-service` | strength or the impact formula changed |
| e | Shift weights | `$ML train --cutoff $LATEST --models shift` | strength or the shift weights changed |
| f | Standings model | `$ML train --cutoff $FIRST_RUNNING --models standings` | the version of `STANDINGS_MODEL` changed (3.0.0: the win model behind the title odds) |
| g | Strengths of the running tournaments | `$ML infer --tournament <id> --models standings` for each of `running` | the release that brings 3.0.0 |

Step c must name `--models performance`: without it `backfill` also rewrites `analytics.shifts` and the flags.

Step d only reads the database. Its weights are code: review the file and ship it with the next release. Until then the
estimate uses the old weights ([README](../README.md#data-owned)), so the worker does not wait for them.

Step f trains only on tournaments that were over before the cutoff started, and a model never forecasts a tournament that
started before its training data ended. So the cutoff is the first of the `running` tournaments, or the latest one when
nothing is being played. An id somebody forgot to complete long ago would leave years out: complete that one, or leave it
out of f and g.

```bash
FIRST_RUNNING=$(running -At | head -1 | cut -d'|' -f1); FIRST_RUNNING=${FIRST_RUNNING:-$LATEST}; echo "$FIRST_RUNNING"
```

Step g, after f: from the first confirmed result on the worker writes no forecast any more, and without strengths the title
odds stay `failed` until the tournament ends. `infer` writes them; its inputs are older than the tournament. It
prints `"standings": 0` when the tournament changed meanwhile: run it again. `running` must
come back empty afterwards. Look again right before the worker starts: a tournament may have begun meanwhile.

Step a has an RPC (`rpc.stats.impact.recompute_baselines`, superuser) but no HTTP route, so run the same function in the
container. It commits by itself and refuses unfitted weights:

```bash
$C exec -T -e DB_STATEMENT_TIMEOUT=1800000 stats-worker python - <<'PY'
import asyncio
from shared.disciplines.overwatch import baselines
from src.core import db
from src.core.caching import configure_cache

async def main():
    configure_cache()
    async with db.olap_session_maker() as session:
        print(await baselines.recompute(session, discipline="overwatch"), "baseline rows")

asyncio.run(main())
PY
```

**4. Prove the training, then start the worker.** `train` exits 0 even when it had nothing to train on, so look at both:

- What steps e and f printed: `"shift"` and `"standings"` hold one entry each. `[]` means nothing was trained.
- After step e, the artifact inference will load, read from its file. Exactly one line, with `cutoff` = `$LATEST`, `trained`
  after the hold began, `n_rows` above 0 and `w_team` 0.9:

```bash
$C run --rm --no-deps -T analytics-worker python - <<'PY'
import asyncio
import sqlalchemy as sa
from shared.models import MLModelArtifact as Artifact
from src.core import db
from src.services.ml.models.base import load_artifact

async def main():
    async with db.async_session_maker() as session:
        for row in await session.scalars(sa.select(Artifact).where(Artifact.model_kind == "shift", Artifact.is_active)):
            model = load_artifact(row.storage_uri)
            print("cutoff", row.training_cutoff_tournament_id, "trained", row.updated_at or row.created_at,
                  "n_rows", (row.metrics or {}).get("n_rows"), "w_team", model.w_team,
                  "scales", model.indiv_scale_top, model.indiv_scale_bottom)

asyncio.run(main())
PY
```

- After step f, the same for the standings model. Exactly one line, with `version` 3.0.0, `cutoff` = `$FIRST_RUNNING`,
  `trained` after the hold began, `through` before the first day of every running tournament, and `rank`, `elo` and `spread`
  above 0:

```bash
$C run --rm --no-deps -T analytics-worker python - <<'PY'
import asyncio
import sqlalchemy as sa
from shared.models import MLModelArtifact as Artifact
from src.core import db
from src.services.ml.models.base import load_artifact

async def main():
    async with db.async_session_maker() as session:
        for row in await session.scalars(sa.select(Artifact).where(Artifact.model_kind == "standings", Artifact.is_active)):
            model = load_artifact(row.storage_uri)
            print("version", row.version, "cutoff", row.training_cutoff_tournament_id,
                  "trained", row.updated_at or row.created_at, "through", (row.metrics or {}).get("trained_through"),
                  "rank", model.rank_weight, "elo", model.elo_weight, "spread", model.spread)

asyncio.run(main())
PY
```

Anything else: do not start the worker, it would write shifts with the previous weights, or no forecasts and no title odds.

After `underrate01`, also check that no old worker wrote a flag of the retired kind since the migration:

```bash
q -Atc "SELECT count(*) FROM analytics.player_anomaly WHERE kind = 'smurf'"   # 0
```

More than 0: with the old worker stopped, `q -c "DELETE FROM analytics.player_anomaly WHERE kind = 'smurf'"`, and check again.
Then:

```bash
sed -i '/^ANALYTICS_WORKER_REPLICAS=/d' .env
$C up -d --no-deps --wait analytics-worker   # with IMAGE_TAG still exported
```

**5. Let it catch up, then start what it cannot see.** By itself it finds:

- A job requested in the last hour still waits in the `analytics_job` queue and runs at once.
- An older one lost its message to the queue's one-hour limit. It keeps the workspace's only slot until it is two hours old;
  then the five-minute check closes it as failed and starts a new `compute` job if the tournament changed. A training or a
  recalculation somebody asked for by hand is only closed: ask for it again.
- A log that arrived and a result that was confirmed or corrected in the last seven days (`LOOKBACK` in
  `src/worker/late_changes.py`), by their time in the database: the first check after a quiet ten minutes starts the job of
  their tournament, if it is finished. One job per workspace runs at a time, the rest follow.

It does not find a tournament that was finished during the hold when its last log and result are older than that: the event
that announces a finish expires after five minutes, and nothing else about it is recent. So wait 15 minutes, then until no
job is active:

```bash
q -c "SELECT id, tournament_id, kind, status, created_at FROM analytics.job WHERE status IN ('pending', 'running')"
```

and list the tournaments that finished since a day before the hold (one may have been cut off by it) without a full compute
job after that:

```bash
q -v hold="$HOLD" <<'SQL'
SELECT t.id, t.workspace_id, t.name, f.finished_at
FROM (
    SELECT (payload_json->>'tournament_id')::bigint AS tournament_id, max(created_at) AS finished_at
    FROM event_outbox
    WHERE event_type = 'tournament_state_changed'
      AND created_at >= :'hold'::timestamptz - interval '1 day'
      AND payload_json->>'new_status' = 'completed'
      AND coalesce(payload_json->>'old_status', '') NOT IN ('completed', 'archived')
    GROUP BY 1
) f
JOIN tournament.tournament t ON t.id = f.tournament_id
JOIN workspace w ON w.id = t.workspace_id
WHERE t.discipline = 'overwatch'
  AND t.status IN ('completed', 'archived')
  AND w.verification_status IN ('verified', 'trusted')
  AND NOT EXISTS (
      SELECT 1 FROM analytics.job j
      WHERE j.tournament_id = t.id AND j.kind = 'compute' AND j.status <> 'failed'
        AND coalesce(j.algorithms::text, 'null') = 'null' AND j.created_at >= f.finished_at
  )
ORDER BY f.finished_at;
SQL
```

Start each one listed by hand, one at a time per workspace (a second one is refused with 409 while the first runs), then
run the query again: it must come back empty.

```bash
curl -X POST "https://<api-host>/api/v1/analytics/jobs?workspace_id=<workspace_id>" -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" -d '{"kind":"compute","tournament_id":<id>}'
```

**6. Achievements**, when the impact formula changed, per workspace, at any time after step b:
`POST /api/v1/admin/ws/{id}/achievements/rules/evaluate`, with the discipline in the body.

**Shifts of tournaments finished before the release stay as they are.** Do not start `compute` jobs for them. Neither backfill wakes the automatic
one: `late_changes` looks at `ingest_job.finished_at` and `encounter.confirmed_at`, and they touch neither. A log or a corrected
result that arrives after the finish still recomputes that one tournament, with the new formula. On a past tournament's
page the strength is new while its stored shift and flags are the old ones.

**Check:** `max(created_at)` of `analytics.shifts` over the tournaments finished before the release is older than the release (a
recompute deletes and reinserts the rows), except those with a late change.

### Rolling back the release that introduced strength
The previous release does not know `ANALYTICS_WORKER_REPLICAS`: its rollout starts the worker, which takes a waiting job at once
and would compute it with the new Shift weights. `rollout.sh` names its compose file itself, so an override file is not read.
Hold the worker in the checked-out compose file instead, and run the rollout by hand, not through the deploy workflow. The
database stays on the newer schema, so there is no migration to run.

```bash
cd /root/overwatch-tournaments
C="docker compose -f docker-compose.production.yml"
PREV=<the previous tag>
# Before anything stops: the daily cleanup may have removed these images. Refused? `docker login ghcr.io` first.
IMAGE_TAG=$PREV $C pull --quiet --policy missing
HOLD=$(date -u +%FT%TZ); echo "$HOLD"
$C stop analytics-worker
git fetch --tags --force origin && git checkout --detach "refs/tags/$PREV"
sed -i '/^  analytics-worker:$/,/^    deploy:$/ s/^    deploy:$/    deploy:\n      replicas: 0/' docker-compose.production.yml
export IMAGE_TAG=$PREV
$C config --format json | python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["analytics-worker"]["deploy"]["replicas"])'   # 0
flock -n /run/lock/owt-deploy.lock make prod-rollout PROD_SIZE=<the repository variable PROD_SIZE, medium when unset>
$C ps --all analytics-worker   # no container
```

Then restore its scores and weights. Its trained performance artifacts are still active, only the Shift file was overwritten.
`q`, `LATEST` and `ML` are defined as in step 2, now with the previous image:

```bash
$C exec -T stats-worker python backfill_impact.py   # only if the release also changed the impact formula
$ML backfill --from 2019-01-01 --to $(date -u +%F) --models performance
$ML train --cutoff $LATEST --models shift   # `shift,standings` if the release brought standings 3.0.0: the old code cannot open it
$ML backfill --from 2019-01-01 --to $(date -u +%F) --models player_anomalies   # only if the release ran `underrate01`: the smurf flags
```

Run the check of step 4: here `w_team` must be 0.7 and the scales 0.2 and 0.8. Then put the compose file back, start the worker
and go through step 5:

```bash
git checkout -- docker-compose.production.yml
$C up -d --no-deps --wait analytics-worker
```

## env knobs (`backend/env/analytics.env`)
| env | what | when it applies |
|---|---|---|
| `LINEAR_SHIFT_SCALE` (6.25) | team-result Linear scale | read-time → recompute v1 |
| `SHIFT_W_TEAM` (0.9), `SHIFT_W_OS` (0.3) | v2 backbone weights | snapshotted at train → retrain shift |
| `SHIFT_INDIV_SCALE_TOP` (0.1), `SHIFT_INDIV_SCALE_BOTTOM` (0.4) | individual-skill strength at the ceiling / at the bottom (ramp by division) | snapshotted at train → retrain shift |
| `SHIFT_INDIV_CLAMP_TOP` (0.75), `SHIFT_INDIV_CLAMP_BOTTOM` (2.0) | individual-term ceiling at the top / at the bottom | snapshotted at train → retrain shift |
| `SHIFT_CLAMP_TOP_GRID_REF` (20.0) | output clamp: top = `grid_n_div/REF` divisions (20-tier→±1, 40-tier→±2), bottom = ±3; cuts +3 for high ranks from ANY source (incl. os_shift) | snapshotted at train → retrain shift |
| `SHIFT_DOMINANCE_GAIN` (6.0), `SHIFT_DOMINANCE_CAP` (3.0) | raw MVP-dominance lift (≥ 5 logged matches): `(mvp_dominance−0.5)·gain` clamped to `cap`, max-blended with the local term (without a lift the local term applies alone, both signs), limited ONLY by the output clamp (bypassing the soft individual clamp) → an obvious hard carry reaches the rank ceiling | snapshotted at train → retrain shift |
| `SHIFT_PLACEMENT_FLOOR` (0.0) | gates the POSITIVE individual lift by the team's final placement: factor ∈[floor,1] (1.0 champion → floor last place); 0.0 = no + at all for last place, even with excellent personal play | snapshotted at train → retrain shift |
| `FORECAST_CONFIDENCE_THRESHOLD` (0.8) | certainty a shown climb/drop needs | read-time (no recompute) |

## Recompute on the prod host (in tmux)
```bash
COMPOSE="docker compose -f docker-compose.production.yml"
LATEST=73   # the latest tournament by start date
FIRST=1     # the workspace's earliest tournament with analytics
SINCE=2000-01-01   # on or before the earliest tournament's start day

# 0) ship the code and rebuild the image (exec runs what is in the image!)
$COMPOSE build analytics analytics-worker && $COMPOSE up -d analytics analytics-worker
$COMPOSE exec analytics-worker python -c \
 "import shared.disciplines.overwatch.analytics.models.shift_v2 as m; print('OK' if hasattr(m,'INDIV_MOD_SCALE_TOP') else 'OLD IMAGE')"

# 0b) schema: analytics.shifts gains shift_sd and loses confidence (anlsd01); `make migrate` = alembic upgrade head in app-svc
make migrate
#   Cached feature frames need no clearing: FEATURE_VERSION (v1.7) keys them.

# The CLI inherits the worker's DB_STATEMENT_TIMEOUT (30 s, SET LOCAL through pgBouncer); the feature frames
# over every match's stats need minutes, so every one-off run below gets its own.
ML="$COMPOSE exec -e DB_STATEMENT_TIMEOUT=1800000 analytics-worker python -m src.services.ml.cli"

# 1) retrain shift v2 (weights snapshotted from env) and recompute. Not after a strength release: this rewrites the
#    shifts of finished tournaments
$ML train --cutoff $LATEST --models shift
$ML backfill --from $SINCE --to $(date -u +%F)
#   ^ backfill (without --models) updates strength + player_anomalies + shift + standings + match_quality;
#     standings here rewrites the frozen forecasts of the tournaments that started after the active model's training data
#     ended and skips the older ones: name --models to keep them all

# 2) v1 Points/Linear/OpenSkill — a compute job (v1 recalc + v2 infer together) via the API (analytics.update
#    permission). The v1 recalc of a tournament also rewrites the v1 rows of every later (by start date) tournament of
#    the workspace that already has them, so one job for the earliest tournament refreshes them all; tournaments never
#    computed get their rows from their own job:
curl -X POST https://<api-host>/api/v1/analytics/jobs -H "Authorization: Bearer <token>" \
  -H "Content-Type: application/json" -d "{\"kind\":\"compute\",\"tournament_id\":$FIRST}"
#    (or with the built-in recompute button in the admin panel; jobs are serialized — one per workspace)
```

## Tuning
Individual-skill strength/ceiling (rank-dependent) / output clamp — via env (`SHIFT_INDIV_SCALE_TOP|BOTTOM`/`SHIFT_INDIV_CLAMP_TOP|BOTTOM`/`SHIFT_CLAMP_TOP_GRID_REF`), then `train --models shift` (for the weights) + backfill. `LINEAR_SHIFT_SCALE` — v1 recompute only (compute job), no retrain.

## Verification (read-only)
```bash
# every method's stored shifts at T predict the encounters of each player's next tournament (encounter level)
$COMPOSE exec analytics-worker python -m src.services.ml.cli --discipline overwatch evaluate --from $FIRST --to $LATEST
```
- `evaluate` reports log-loss / Brier / AUC per method next to `organizer` (the ranks the organizers set for the next
  tournament) and `no_moves`. A method earns the default only if it beats `organizer`; agreement with organizer moves
  (`backtest`) is secondary — organizers move players while looking at this analytics.
- UI spot check: climb/drop appear only at confidence ≥ `FORECAST_CONFIDENCE_THRESHOLD`; a player promoted last time
  gets no renewed climb from the same results; at most a fifth of the players with a strength row carry the low-rank
  estimate; manual admin shifts are intact.

## Safety / rollback
- The recompute **does not touch** the manual shift (`AnalyticsPlayer.shift`, an admin-panel field) — only `change_shift`.
- Model rollback: mark the previously active artifact `is_active=true` (deactivate the new one) + rerun backfill.
- Code rollback — git-revert the branch + rebuild the image.
