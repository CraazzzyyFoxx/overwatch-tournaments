# One view for every map: release runbook

A series page used to draw an old log in a separate block, "Unordered historical observations", with no number, score or
statistics button. Now every map of a series is a row of the same list. The release needs one data step after the
deploy: `scripts/bind_match_history.py` gives the old logs their number and result.

What the script finds on production on 2026-12-23, out of 7 240 unbound logs:

| | Series | Logs |
| --- | --- | --- |
| Bound by the rule: only one reading of the logs gives the official score | 3 488 | 7 088 |
| Bound by the organizer's decisions of 2026-12-23 | 29 | 57 |
| Left without a number: either team could have won some of the maps | 35 | 72 |
| Left without a number: the meeting is not on the site, or the logs do not fit the score | 8 | 19 |
| Deleted: second uploads of other series' logs | 2 | 4 |

176 of the bound logs move to the pair's other meeting: the logs of both had landed on one encounter. 103 maps nobody
logged get a row with the winner only.

The decisions (`DECIDED` and `COPIES` in the script) are carried out with `--decided`. They also correct positions
entered by hand: another map than the one played in 6139, 6140, 6285 and 6402, and positions opened but never reported
in 5937, 5944, 5946, 6296, 6297, 6299 and 6402.

Official results, standings and brackets are not written. The script counts the maps of every series it bound and writes
nothing when one of them differs from the official score. Maps won and lost change for 6402 alone, from 1:1 to its
official 1:2. The number of times each map was played changes by the decisions only: 13 maps fewer in total.

Rehearsed with `--decided` on 2026-12-23 on a copy of the dev database, on PostgreSQL 18.1 with this release's schema:
`apply` took about 30 seconds there and 100 on production. After a rollback every row of the 17 tables compared is
what it was, except the rows of the four deleted logs in `stats.fact`, the frozen copy of the old statistics: those
are not kept.

## Deploy

1. Deploy the release as usual. There is no migration. The page already draws the unbound logs in the common list.
2. Choose a moment with no tournament, draft or mix running: for up to two minutes every write of an encounter, a map
   result or a match log waits.
3. Read the plan. It writes nothing:

   ```bash
   export IMAGE_TAG=$(docker inspect owt-stats-svc-1 --format '{{.Config.Image}}' | sed 's/.*://')
   C="docker compose -f docker-compose.production.yml"
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.bind_match_history plan --decided \
     > match-history-plan.txt
   head -6 match-history-plan.txt
   ```

   `move` lines are the logs that change encounters, `decided` lines the organizer's decisions, `look at` lines the logs
   that stay without a number. The totals should be the ones above, plus whatever was uploaded since. Six of the logs
   counted as bound had their number before.
4. Apply it. Keep the file and the two times around it: its first line, `run <id>`, is what a rollback needs.

   ```bash
   set -o pipefail; date -u
   $C run --rm --no-deps -T -w /app stats-svc python -m scripts.bind_match_history apply --decided \
     | tee "match-history-apply-$(date +%H%M%S).txt"; date -u
   ```

5. Open <https://owt.craazzzyyfoxx.me/encounters/2522>: King's Row 3:3, Suravasa 3:0, Ilios 2:1, numbered 1 to 3.
   Then <https://owt.craazzzyyfoxx.me/encounters/6285>: Shambali Monastery 3:0 and Nepal 2:0.

`run <id>` means it is written, even if an error follows: only the caches are reset after it, and they expire by
themselves. `does not add up` and a lock timeout come before anything is written: the first names the series that
differ, after the second run it again.

If the output was lost, wait until `docker ps` shows no `stats-svc-run` container, then list the runs:

```bash
docker exec -i db_postgres sh -c 'psql -U "$POSTGRES_USER" -d anak_v5' <<'SQL'
SET TIME ZONE 'UTC';
SELECT after_json ->> 'run' AS run, min(created_at) AS started, count(*) AS series
FROM audit_log WHERE action = 'match_history.bind' GROUP BY 1 ORDER BY 2;
SQL
```

Yours is the one that started between the two times. None there means this `apply` wrote nothing. Do not judge by a new
`plan`, nor take the newest run: an earlier run or a fresh upload changes both.

The records and hero comparisons follow the moved logs at their next refresh, which any finished match requests. The
match quality of about 110 series was computed from the old grouping and follows when analytics is next computed for
their tournaments.

## Rollback

```bash
$C run --rm --no-deps -T -w /app stats-svc python -m scripts.bind_match_history rollback --run <id>
```

The previous rows are in `audit_log` under `match_history.bind`. It refuses, writes nothing and names the encounters when
a result, a replay code, a claim or a log of the run was changed since.
