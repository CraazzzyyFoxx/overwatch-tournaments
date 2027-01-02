# How the title chances moved: release runbook

Until now every confirmed series overwrote the chances of the teams. Now each change of the results leaves a step, and the
tournament page shows how the chances moved and which match turned the tournament.

| What | Where |
| --- | --- |
| A step per change of the confirmed results. A correction takes back the steps that counted the old result: everything since becomes one step. A pin, a seat or a setting that moves the chances gets a step without results, credited to no match | `analytics.tournament_odds_step`, `services/live_odds.py` of analytics-service |
| `steps` and `turning_point` in `GET /api/v1/tournaments/{id}/odds`, under the same rule as the chances: nothing while a prediction is open | `services/odds.py`, `domain/odds.py` of tournament-service |
| A line chart in "Team chances" for the five teams that came closest to the title, with the turning point under it | `OddsHistory.tsx`, `OddsChart.tsx` |
| The finish post in Discord names the match that turned the tournament | `services/notifications/finished.py`, `render/notifications.py` of discord-service |

## Deploy

1. The migration `oddsstep01` creates one empty table. Its foreign key needs a short lock on `tournament.tournament`: it
   gives up after three seconds if the table is busy, and nothing has changed then. Run the deploy again.
2. The usual order fits: the migration, the services, the gateway, the frontend. Where the services are updated one by one,
   discord-service goes before tournament-service. An older bot posts the finish without the new sentence.
3. A tournament that is live during the deploy gets its line from the next result on. Its first step holds every series
   played before, so the line starts with one jump.

## Check

1. After a confirmed series of a live tournament, within half a minute:
   `SELECT number, generation, jsonb_array_length(results) FROM analytics.tournament_odds_step WHERE tournament_id = <id> ORDER BY number`
   has one more row, and its `generation` is that of `analytics.tournament_odds`. A later recalculation that changes no
   chance raises only the latter.
2. While predictions are open, the odds response has empty `steps` and no `turning_point`.

## Past tournaments have no line

There is no backfill. The plan loader reads a tournament as it is now, and the state before each series was not kept:

- **The strengths.** Only forecasts written since `odds01` hold the strengths from before the tournament. The current model
  has learned from the older tournaments, so the forecast refuses them. A model per tournament would have to be trained
  and activated, and it would rewrite the frozen predicted places.
- **The bracket.** In the export of 30 December 2026, 20 of 67 tournaments with a playoff store the links between its matches.
  For the others the links can only be taken from who played whom later, which is not known before the series.
- **The seats and settings.** All 131 stages are completed, and nothing says what was drawn, seated, pinned or set when a
  given series was played. The check of the simulator on 67 past tournaments had to assume it, used equal strengths, and
  found 30 whose playoff seats other teams than the rules of today would send.
- **The order.** 36 of the 70 tournaments were imported on two days in January 2025, so their results have no time of their own.

## Rollback

Go back to the previous images, in any order: the new page shows the table without the chart while an older
tournament-service answers it, also in tabs that stay open. The table may stay: the old code does not read it. `alembic downgrade mixstart01` drops it
together with the steps, which cannot be computed again.
