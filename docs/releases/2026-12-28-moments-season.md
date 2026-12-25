# Best moments, the season ranking and the player's OBS strip: release runbook

In `develop` since 2026-12-25, after v2.21.1, and not released yet. The owner decided on 2026-12-25 that production stays
untouched until 2026-12-28: Funny Cup #14 runs on 26 and 27 December.

| What | Where |
| --- | --- |
| Best moments of a tournament: four or more enemies killed by one player within 12 s, with the place in a recording | `GET /api/v1/tournaments/{id}/moments`, the tournament's overview and "Streams" |
| The season ranking: points for places, the best six tournaments of a year, from 2026 on | `GET /api/v1/statistics/season`, `/statistics` |
| Who killed whom on a map; main rivals on a profile | `GET /api/v1/users/{id}/rivals`, the match and profile pages |
| A strip with the player's own current match for their stream | `/cast/player/{id}`, `GET /api/v1/encounters?player_id=` |
| The result of a tournament in Discord, `tournament.finished` | migration `finish01`, tournament-service, discord-service |
| Form and recent encounters by the date of play; no more false draws | stats-service, tournament-service |
| 24 achievement pictures, two new rules | the frontend image, the catalog of the stats service |

Every new read was run on production data on 2026-12-25, read-only: the season of 2026 takes 22 ms and has 623 players,
the moments of tournament 133 take 24 ms and are 23, the rivals of a player with 354 logged maps take 96 ms.

## Recordings and pauses

The Workshop log writes the time since it began before every row. The decoder now keeps it per round as
`stats.segment.attrs.clock_s`, and a moment's place in a recording follows from it. The log stands still while the game is
paused and says nothing about it, so a moment is never earlier than its link and may be later by the length of the pause.
Checked against the owner's recording of 2026-12-19: four of six maps had a pause, of 29 to 172 s. The site estimates it
from how long the result took to be confirmed and offers a second link; on those maps it was off by at most 18 s.

## Deploy

1. Deploy the release as usual. `finish01` runs with the other migrations: it changes a column default and adds
   `tournament.finished` to the communities that post registration openings. It takes no long lock.
2. Give the logs that are already here their clocks. The script reads the files of tournaments with a recorded
   broadcast only:

   ```bash
   export IMAGE_TAG=$(docker inspect owt-stats-svc-1 --format '{{.Config.Image}}' | sed 's/.*://')
   C="docker compose -f docker-compose.production.yml"
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_round_clocks plan
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.backfill_round_clocks apply
   ```

   `left alone` must not name `another_file`. A second `apply` adds nothing.
3. In every Overwatch community open **Admin → Achievements**, press **Seed defaults**, then **Evaluate achievements**.
   Seeding adds `brains-over-brawn` and `weak-aura` and puts the texts and conditions of the standard rules back to the
   catalog's; rules a community made itself and uploaded images stay. Nobody is notified.
4. Look at <https://owt.craazzzyyfoxx.me/tournaments/gncwinter2026/stream>: 23 moments, and CraazzzyyFox's on New Junk
   City plays from 1:38:52 with an offer to continue from 1:40:10.
5. Look at <https://owt.craazzzyyfoxx.me/statistics>: VipèreSombre leads with 510 points. Funny Cup #14 may have moved
   the table since.

The Discord post goes out when a tournament's places are written, once, up to 14 days after its end. A tournament that
ended shortly before this release gets it with the next correction of its results; switch the post off for that tournament
if that is not wanted. The MVP is named only when at least 80 % of the series have logs by then, which is rare: after
GNCWINTER2026's final 66 of 71 logs were still to come.

## Rollback

Go back to the previous images. The old code ignores the clocks and the new Discord kind, so `finish01` may stay. Disable
`weak-aura` before the next evaluation: the old engine does not know `played_only`.
