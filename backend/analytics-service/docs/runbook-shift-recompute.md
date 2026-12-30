# Runbook: recomputing the division shift signal (team-result + hybrid)

The final methodology (after reverting the merit rewrite):
- **Points** — cumulative team W/L since the last division change, kept as a baseline (formula unchanged). `shift_sd` = √(Σ coef²·maps) over the rows the shift accumulates: map noise only, with no prior, so a short history reads more certain than it is.
- **Linear** — pure team-result (`map_diff` + `placement_score`). A player's history restarts at their latest division change; a tournament weighs `maps/(maps+4)` (match count when no maps were recorded); `shift_sd` = scale·s/√(1.5 + evidence), s = map-weighted sd of the raw signal over the recalculated frame.
- **OpenSkill** — the encounter-level Plackett-Luce replay over the 10 most recent tournaments by start date; `shift` = current division − the division of μ, `shift_sd` = σ in canonical divisions (σ/100 on the canonical grid).
- **OpenSkill + ML** — a team-dominant backbone (`shift_w_team`·Linear-team + `shift_w_os`·OpenSkill-mu) **plus an additive, clamped individual skill term** (player strength's `local_zscore` vs the same role + the adjacent division). Everyone the v1 ratings score gets a row; a player without a match log gets the backbone alone (`log_coverage` 0). A tournament with no log at all gets no rows. The strength/ceiling of the individual term are **rank-dependent**: they decay linearly with the canonical division number (1 = top … 40 = bottom) — small at the ceiling (the same +N up there is rare, noisy and pinned against the claim cap), large at the bottom. There is no NNLS fit. The backbone carries all of the team result: strength has it removed, so the individual scales are small and only a clear outlier moves. The individual term is symmetric: without an MVP lift a negative `local_zscore` lowers the shift; with one, the larger term applies. The MVP lift counts only with ≥ 5 logged matches. `shift_sd`² = (w_team·sd_team)² + (w_os·sd_os)² + sd_indiv², sd_indiv = the active individual term's per-match scale / √(logged matches); a positive shift scaled by the placement gate scales its sd too; newcomers keep the backbone sd only. An unknown component sd leaves `shift_sd` NULL (the forecast holds).
- **Player strength** (`analytics.performance`, algorithm row `Performance ML v2`: the names are storage keys) — over a tournament's scored maps, the playtime-weighted mean of a map's impact minus the usual impact of everyone with the same result (win, loss, draw), times `n/(n+3)`; `confidence` = `n/(n+3)`. Computed at inference from the stored `impact_points`: there is nothing to train and no artifact. Its cohort, and the key of the flag histories, is the role the player **played** (hero class with the most playtime), not the one on the roster.
- **The low-rank estimate** (`analytics.player_anomaly`, `kind = 'underrated'`) — the chance that at the next tournament in the workspace the player's rank is raised by 200 or more beyond the median change: a logistic regression over the team's map balance, the first appearance in the role, strength, the rank percentile in the role and the rank scale. Stored from 0.15, for at most a fifth of the players with a strength row. Its weights are code (`underrated_weights.py`), fitted by hand: [README](../README.md#data-owned).
- **The forecast division is read-time and probabilistic** (`src/domain/forecast.py`): the player's mis-rating is taken as N(`shift`, `shift_sd`²) in canonical divisions; the shown move is the largest k ≤ 3 with P(m ≥ k − 0.5) ≥ `FORECAST_CONFIDENCE_THRESHOLD` (promote), else the same for a drop, else hold. The API `confidence` is the probability of the shown outcome (for hold P(−0.5 < m < 0.5)); a row without `shift_sd` holds with confidence 0. The move is applied on the canonical ladder and maps back to the nearest tier of the tournament's grid (never outside it).

## A release that changes strength or the impact formula
Such a release is followed by steps in a fixed order, and until the last one `analytics-worker` must not run. Every five
minutes it recomputes finished tournaments whose logs or results changed, and it computes a tournament the moment it
finishes: in between that would judge new strength against old histories and apply the previous Shift weights, and the
steps below repair neither the shifts nor the flags. An old worker would also write old scores over the new ones, under the
same algorithm row. So it stays stopped from before the rollout until the steps are done, and the steps run in one-off
containers.

**1. Hold the worker**, on the host, before the release is started. The rollout starts every service, so stopping the
container is not enough:

```bash
cd /root/overwatch-tournaments
C="docker compose -f docker-compose.production.yml"
printf '\nANALYTICS_WORKER_REPLICAS=0\n' >> .env
$C stop analytics-worker
$C ps --all analytics-worker   # exited; no `exec` or `run` of the ML CLI is left either
```

A job this interrupts is run again later (step 5).

**2. Release** as usual. The migrations and the rollout leave the worker at zero copies. Then:

```bash
export IMAGE_TAG=<the new tag>
$C ps --all analytics-worker   # no container
$C ps stats-worker             # on the new tag, healthy
grep -E 'SHIFT_W_TEAM|SHIFT_INDIV_SCALE' backend/env/analytics.env   # nothing: the environment wins over the new defaults
LATEST=<id of the latest tournament by start date>
ML="$C run --rm --no-deps -T -e DB_STATEMENT_TIMEOUT=1800000 analytics-worker python -m src.services.ml.cli"
```

**3. Recompute**, one after another, each finished before the next. Strength reads the stored impact points, so a release
that bumps the impact formula (`FORMULA_VERSION`) starts at a, any other at c:

| | What | Command | Needed when |
|---|---|---|---|
| a | Impact baselines | the snippet below | the impact formula changed |
| b | Impact of all history; its summary must count 0 `failed` | `$C exec -T stats-worker python backfill_impact.py` | the impact formula changed |
| c | Shift weights | `$ML train --cutoff $LATEST --models shift` | strength or the shift weights changed |
| d | Strength of past tournaments | `$ML backfill --from 2019-01-01 --to $(date -u +%F) --models performance` | strength or the impact formula changed |

Step d must name `--models performance`: without it `backfill` also rewrites `analytics.shifts` and the flags.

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

**4. Start the worker:**

```bash
sed -i '/^ANALYTICS_WORKER_REPLICAS=/d' .env
$C up -d --no-deps --wait analytics-worker   # with IMAGE_TAG still exported
```

**5. What it catches up on by itself.** Nothing that happened while it was stopped is lost, as long as that was under
7 days (`LOOKBACK` in `src/worker/late_changes.py`):

- A job requested in the last hour still waits in the `analytics_job` queue and runs at once.
- An older one lost its message to the queue's one-hour limit. It keeps the workspace's only slot until it is two hours old;
  then the five-minute check closes it as failed and starts a new `compute` job if the tournament changed. A training or a
  recalculation somebody asked for by hand is only closed: ask for it again.
- A tournament that finished, a log that arrived and a result that was corrected are found by their time in the database,
  not by the event (which expires after five minutes): the first check after a quiet ten minutes starts their job. One job
  per workspace runs at a time, the rest follow.

**6. Achievements**, when the impact formula changed, per workspace, at any time after step b:
`POST /api/v1/admin/ws/{id}/achievements/rules/evaluate`, with the discipline in the body.

**7. Weights of the low-rank estimate**, when strength or the impact formula changed, after step d. From a checkout, in
`backend/analytics-service`: `uv run python fit_underrated_weights.py --write`. It only reads the database; review the
file and ship it with the next release. Until then the estimate uses the old weights ([README](../README.md#data-owned)).

**Shifts of finished tournaments stay as they are.** Do not start `compute` jobs for them. Neither backfill wakes the automatic
one: `late_changes` looks at `ingest_job.finished_at` and `encounter.confirmed_at`, and they touch neither. A log or a corrected
result that arrives after the finish still recomputes that one tournament, with the new formula. On a past tournament's
page the strength is new while its stored shift and flags are the old ones.

**Check:** `max(created_at)` of `analytics.shifts` over the tournaments finished before the release is older than the release (a
recompute deletes and reinserts the rows), except those with a late change.

**Rolling back the release that introduced strength:** deploy the previous tag. Its compose file does not know
`ANALYTICS_WORKER_REPLICAS`, so its rollout starts the worker: run `$C stop analytics-worker` as soon as the rollout has passed it
(the first five-minute check comes five minutes after the start). With `IMAGE_TAG` set to the previous tag run
`$ML backfill --from 2019-01-01 --to $(date -u +%F) --models performance`, then `$ML train --cutoff $LATEST --models shift`, then start
the worker as in step 4. Its trained performance artifacts are still active.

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
| `STANDINGS_PROB_SHARPENING` (1.5) | spread of predicted placements | snapshotted at train standings |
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
#   ^ backfill (without --models) updates strength + player_anomalies + shift + standings + match_quality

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
