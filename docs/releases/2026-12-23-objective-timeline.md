# Timeline of maps without kills: release runbook

The game wrote no kills into 2 751 Overwatch logs, most of them from 2023 and 2024, so their "Timeline" tab was empty.
Their files still hold the captures, the payload's way and the round scores. The decoder keeps those rows now, for a
log without kills only, and the tab draws them. `scripts/backfill_objective_events.py` adds them to the old maps.

| Mode | Maps without kills | What the timeline gets |
| --- | --- | --- |
| Hybrid, Escort, Assault | 1 389 | captures by team, how far the payload got, round scores |
| Control | 736 | captures by team with the hold, round scores |
| Flashpoint | 234 | when each point was played, without the team; the score. 25 logs miss some of the points |
| Clash | 37 | captures by team, the score |
| Push | 355 | nothing: the game writes neither the distance nor the winner |

Only rows of `stats.event` are added, 35 837 of them. Statistics, results and achievements do not change.

Rehearsed on 2026-12-23 on a copy of the dev database with 158 of the maps: after `apply` only `stats.event` differed,
two runs at once wrote no duplicates, and after `rollback` every row of the 17 tables compared was what it was.

## Deploy

1. Deploy the release as usual. There is no migration: the stats service declares the three event types when it starts.
2. Read the plan. It reads every file from the storage and writes nothing; allow a few minutes:

   ```bash
   export IMAGE_TAG=$(docker inspect owt-stats-svc-1 --format '{{.Config.Image}}' | sed 's/.*://')
   C="docker compose -f docker-compose.production.yml"
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_objective_events plan
   ```

   Expected: `to add: 2395 matches, 35837 events`, plus whatever was uploaded since, and no `left alone`. One Hybrid log
   is not read: its stored file was never verified.
3. Apply it and keep the output: `run <id>` is what a rollback needs.

   ```bash
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_objective_events apply \
     | tee "objective-events-$(date -u +%Y%m%dT%H%M%S).txt"
   ```

4. Open the timeline of <https://owt.craazzzyyfoxx.me/matches/7865>: two rounds, 2:0 and 2:1. The page may show the
   empty tab for up to 30 seconds more.

It may run at any time: the files are read first, and the write locks only the matches it adds events to. A file that
could not be read is named under `left alone`; run `apply` again to pick it up. A second run adds nothing twice.

## Rollback

```bash
$C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_objective_events rollback --run <id>
```

It deletes exactly the rows that run added, by their ids, so it can be repeated and never touches another run's events
or the ones the decoder wrote when a log was parsed again.
