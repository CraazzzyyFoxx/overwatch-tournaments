# Packed match statistics: release runbook

A match's numbers move from `stats.fact`, one row per stat, to `stats.match_line` and `stats.round_line`, one row per
player and character with the stats in an array. The API answers do not change.

| | `stats.fact` | Packed |
| --- | --- | --- |
| Rows | 28.5M | 0.7M |
| Size with indexes | 5 626 MB | 331 MB |

Two migrations ship: **`statslot01`** gives every stat its permanent place in the arrays, **`statline01`** packs the
rows. `stats.fact` stays as a frozen copy, so the disk space comes back only when a later release drops it.

Rehearsed on 2026-12-23 on a copy of production, on PostgreSQL 18.7 with 1 CPU and 1 GiB: 1.5 minutes up, 1 minute 11 s
back down. It wrote about 350 MB of WAL and 1 GB of temporary files. The site can read all along: 150 reads of these
tables made meanwhile all succeeded and none waited for a lock.

## Before

- PostgreSQL is on 18.7 and the release with `pghot01` is deployed ([`production-host.md`](../production-host.md)).
- No tournament, draft or mix is running. For about 5 minutes score edits, match edits and player merges fail: first
  they wait for the migration and time out, then the old containers get `stats.fact is a frozen copy`.
- The time is not between 02:10 and 06:30 on the host's clock (backup), and last night's backup is good.
- The disk has 3 GB free.

## Deploy

1. Stop the worker that writes match logs. Uploads still queue, nothing is lost:

   ```bash
   docker compose -f docker-compose.production.yml stop stats-worker
   ```

2. Deploy the release as usual. `prod-up` starts `stats-worker` again.
3. Open a match, a player's profile and the comparison, and upload one match log: its job must end `done`. The migration
   has already compared every match with the old rows, so there is nothing to count by hand.

If the migration fails, `stats.fact` is as it was and the old containers keep serving. Start the worker again
(`docker compose -f docker-compose.production.yml start stats-worker`) and read the error:

- `N matches differ from their packed form`: the packing lost something. Do not retry, keep the listed ids.
- `canceling statement due to lock timeout` or `could not obtain lock`: somebody kept the tables busy for minutes. Find
  the session, then deploy again.

`statslot01` may be in by then. The running release works with it, but the image of an older tag does not know that
revision and cannot be deployed. To give the release up, run the `alembic downgrade` of the next section first.

## Rollback

The previous release cannot write to the frozen table, so the database goes back first, with **this** release's image and
with nothing else running: the site is in maintenance for about 10 minutes.

```bash
C="docker compose -f docker-compose.production.yml"
make maint-on MIN=15
$C stop $($C ps --services | grep -vE '^(postgres|pgbouncer|redis|rabbitmq|proxy|nginx|alloy|nginx-exporter)$')
IMAGE_TAG=<this release> $C run --rm --no-deps -T app-svc alembic downgrade pghot01
```

It compares every match with the frozen copy and rewrites the ones that changed since the release: new and reparsed
logs, edited scores, merged players. It also takes back every migration that came after `statline01`. If the previous
tag is older than `pghot01`, name its own last revision instead:
`IMAGE_TAG=<previous tag> $C run --rm --no-deps -T app-svc alembic heads`.

Then deploy the previous tag, which starts everything again, and run `make maint-off`.

## Afterwards

The first release after 2026-12-30 drops `stats.fact` (`factdrop01`) and frees 5.6 GB; from then on there is no way back.

To read the numbers by hand use `stats.fact_rows`, a view with the old columns plus the stat's code:

```sql
SELECT code, value FROM stats.fact_rows WHERE match_id = 7873 AND segment = 0 AND entity_id IS NULL ORDER BY code;
```
