# Backups: Postgres dumps to S3

`ops/backup/backup.sh` dumps every database to an S3 bucket through rclone, from cron on the production
host:

```
30 4 * * *         <path>/backup.sh        >> /var/log/pg-backup.log 2>&1
30 0-3,5-23 * * *  <path>/backup.sh hourly >> /var/log/pg-backup.log 2>&1
```

| Run | Prefix | Kept |
|---|---|---|
| daily | `pg/` | 30 days in the bucket, 90 in the [second copy](#second-copy) |
| hourly | `pg-hourly/` | 3 days |

Not PITR: up to an hour of changes is lost.

`pg_dump` holds a lock on every table until it ends. An `ALTER TABLE` would wait behind it and every read
behind the `ALTER`, so a run and a release's migration take turns on `/run/lock/owt-db.lock`
(`ops/deploy/remote-deploy.sh`, `make prod-migrate`).

---

## Layout

```
s3://$BUCKET/<prefix>/<host>/<YYYY-MM-DD>/
  globals-<stamp>.sql.gz
  <db>-<stamp>.dump
```

`<host>` is `HOSTTAG`. Every non-template, connectable database except `postgres` is dumped
(`pg_dump -Fc -Z6 --statistics`). Cluster roles go in `globals-*.sql.gz`. The planner statistics are in the dump because
`pg_restore` refreshes the materialized views before anything is analyzed; without them that step alone takes minutes.

Each dump is checked with `pg_restore -l` from the image the database container runs before upload. Older objects
under `<prefix>/<host>/` are deleted (`rclone delete --min-age`).

---

## Second copy

Everything above lives at one provider, next to the server. Once a day the monitoring host pulls the daily dumps and
the uploaded files (avatars, covers, match logs) with `ops/backup/mirror.sh`; it copies and never deletes what
disappears from the bucket.

The monitoring host has no S3 key: whoever breaks into it must not be able to empty the bucket too. It has an ssh key
that production accepts for one command, `ops/backup/serve-mirror.sh`, a read-only sftp server over the buckets.

Set up, on the monitoring host: an ssh key, `known_hosts` with **all** host keys of production, `mirror.env` (keys in
the head of `mirror.sh`), the crontab line. On production: `serve-mirror.sh` in `/root/pg-backup/` and in
`/root/.ssh/authorized_keys`

```
restrict,command="/root/pg-backup/serve-mirror.sh" ssh-ed25519 <key> owt-mirror
```

---

## Nightly test restore

After the mirror, the monitoring host restores the newest daily dump with `ops/backup/restore-check.sh` and checks that
its main tables are filled and its newest rows are from that day. `BackupRestoreFailed` fires when that has not
succeeded for two days.

The restored copy stays until the next night: container `owt-copy`, database `owt_copy`. **Rehearse heavy or risky work
there, never in a transaction on production.** It holds real accounts, so it publishes no port. Reach it on that host:

```bash
docker exec -it owt-copy psql -U postgres -d owt_copy
docker run --rm -it --network container:owt-copy <image>   # a service against the copy on 127.0.0.1:5432
```

---

## Config

```bash
cp ops/backup/s3.env.example ops/backup/s3.env
chmod 600 ops/backup/s3.env
```

Keys: `RCLONE_CONFIG_TW_*` (the rclone remote `tw`), `BUCKET`. `CONTAINER`, `PGSUPER` and
`HOSTTAG` override the Postgres container, superuser and S3 prefix; for the bundled Postgres
see [`production-host.md`](./production-host.md).

---

## Run

```bash
make backup-run          # now
make backup-ls           # what's in the bucket
tail -n 50 /var/log/pg-backup.log
```

Prometheus (`monitoring/prometheus/rules/backup.yml`) watches
`owt_backup_last_success_timestamp_seconds` and `owt_backup_hourly_last_success_timestamp_seconds`, written by the
script into `/var/lib/node_exporter/textfile/`, and `owt_backup_mirror_last_success_timestamp_seconds`, which
`mirror.sh` pushes.

---

## Restore

```bash
set -a; . ops/backup/s3.env; set +a
mkdir -p /srv/restore
docker run --rm --env-file ops/backup/s3.env -v /srv/restore:/data rclone/rclone \
  copy "tw:$BUCKET/<prefix>/<host>/<YYYY-MM-DD>/" /data --include "*-<stamp>.*"

gunzip -c /srv/restore/globals-*.sql.gz | docker exec -i <container> psql -U <superuser> -d postgres
docker exec <container> psql -U <superuser> -d postgres -c 'CREATE DATABASE <db>_restore'
docker exec -i <container> pg_restore -U <superuser> -d <db>_restore --no-owner \
  < /srv/restore/<db>-*.dump
```

---

## Restore a dump locally

`make backup-restore-local DUMP=<object path>` copies one dump (`make backup-ls` lists them, e.g.
`pg/moscow/2026-11-05/owt-20261105-043000.dump`) and restores it into a throwaway `postgres:19` container
`owt-restore-pg19` on `127.0.0.1:55433`, database `owt_restore` (dropped and re-created on every run; the dev
`postgres:16` cannot read pg_dump 19 files). It needs `ops/backup/s3.env` and prints the `POSTGRES_*` environment to use
against it.

League-merge rehearsal (spec 15.6; the merge itself is `backend/scripts/league_merge.py`, runbook in its docstring):

```bash
make backup-restore-local DUMP=<newest app-database dump>
cd backend
export POSTGRES_HOST=127.0.0.1 POSTGRES_PORT=55433 POSTGRES_DB=owt_restore POSTGRES_USER=postgres POSTGRES_PASSWORD=postgres
uv run alembic upgrade flowP6_01_deferrable_fks
uv run python -m scripts.league_merge plan --output /tmp/league_merge.json
# fill every league's "aggregate" (placeholder for a rehearsal: {"unit":"players","score":{"preset":"stage_points"},"mode":"sum_all"})
uv run python -m scripts.league_merge apply --file /tmp/league_merge.json --dry-run
uv run python -m scripts.league_merge apply --file /tmp/league_merge.json
uv run alembic upgrade head      # flowP6_02 passes its guard once no league row remains
```

Stop on any `MergeError` or deferred-constraint `IntegrityError` and record the league and the message. Do not run
`grant` locally: no stats-service drains the outbox, so the queued evaluation runs never finish.

---

## Failures

| Symptom | Where |
|---|---|
| `BackupMissing`, `BackupHourlyMissing` | cron / `/var/log/pg-backup.log`; `flock` gave up after 30 minutes: a hung run or migration holds the lock |
| `BackupMirrorMissing` | the monitoring host's cron and `mirror.sh` log; production's `authorized_keys` |
| `BackupRunFailed` | same log; rclone credentials / Postgres container down |
| `pg_restore -l` failed | truncated dump (disk, interrupted `docker exec`) |
| `BackupDumpSuspiciouslySmall` | wrong database or empty dump |
