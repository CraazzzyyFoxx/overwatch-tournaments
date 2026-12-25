# Production host: sizing and bundled Postgres

What machine the production stack needs, and how to run it on a host with no database of
its own: `docker-compose.production.yml` ships PostgreSQL 19 + pgBouncer behind the `db`
profile. A host with an external Postgres leaves the profile off and points `POSTGRES_*` at it.

## Host requirements

|      | Minimum (`PROD_SIZE=small`)    | Recommended (`medium` / `large`) |
| ---- | ------------------------------ | -------------------------------- |
| CPU  | 4 vCPU, x86_64                 | 8 vCPU                           |
| RAM  | 8 GB                           | 16 GB                            |
| Disk | 80 GB SSD                      | 160 GB SSD                       |
| OS   | 64-bit Linux, Docker Engine with Compose v2 | same                |

Where the numbers come from:

- **CPU.** `PROD_SIZE=small` is calibrated on a 4 CPU / 8 GB box, and `large` needs 8
  cores ([`Makefile`](../Makefile)). One FastStream process is one event loop, so extra
  cores only pay off through replicas (`PROD_SIZE`), not through bigger limits.
- **RAM.** With `db` + `telemetry` the container memory reservations add up to ~4.6 GB at
  `small` (~5.9 GB at `large`). The limits add up to ~18 GB — ceilings, not usage. The two
  big swings are `analytics-worker` training (up to `ANALYTICS_WORKER_MEMORY`, default
  `4G`) and Postgres (`POSTGRES_MEMORY`, default `2G`).
- **Disk.** One release's image set is ~9 GB unpacked, and earlier releases stay on disk for
  rollback until the daily [`disk-cleanup.md`](./disk-cleanup.md) job removes them.
  Container logs are capped at 150 MB each. On top of that: the Postgres data, up to 2 GB
  of WAL (`max_wal_size`), and the nightly dump staged in `ops/backup/tmp` before upload.
- **SSD.** The bundled Postgres is tuned for it (`random_page_cost=1.1`,
  `effective_io_concurrency=200`).
- **x86_64 only.** CI builds `linux/amd64` images
  ([`deploy-production.yml`](../.github/workflows/deploy-production.yml)). No GPU:
  `docker-compose.gpu.yml` is a local-dev overlay.
- **Pull, don't build.** `make prod-build` on a 4-core host takes around nine minutes and
  competes with live traffic; releases pull what CI built.

On a 4 vCPU / 8 GB host, set in the root `.env`:

```dotenv
ANALYTICS_WORKER_CPUS=3
ANALYTICS_WORKER_MEMORY=3G
```

nginx publishes plain HTTP on `${APP_BIND:-127.0.0.1}:${APP_PORT}`; TLS is terminated outside
the stack, in front of it. See the `nginx` service comment in `docker-compose.production.yml`.

## Bundled Postgres (profile `db`)

| Service     | Image                          | Reached as                    |
| ----------- | ------------------------------ | ----------------------------- |
| `postgres`  | `postgres:19`                  | `postgres:5432` — migrations, backups, the metrics exporter |
| `pgbouncer` | `edoburu/pgbouncer:v1.25.2-p0` | `pgbouncer:6432`, transaction pooling — every service and the gateway |

Neither is published to the host. Data lives in the `owt_postgres-data` volume.
Both containers read `backend/env/common.env`: the Postgres image takes the same
`POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` as the services, so the credentials
exist once.

Memory settings are sized for the minimum host. A bigger host overrides them in the root
`.env`, never in the compose file — a release checkout must stay clean
(`ops/deploy/remote-deploy.sh`):

| Root `.env`                     | Default  | 16 GB host |
| ------------------------------- | -------- | ---------- |
| `POSTGRES_MEMORY`               | `2G`     | `4G`       |
| `POSTGRES_SHARED_BUFFERS`       | `512MB`  | `1GB`      |
| `POSTGRES_EFFECTIVE_CACHE_SIZE` | `1536MB` | `3GB`      |

### Configure

Root `.env`:

```dotenv
COMPOSE_PROFILES=db,telemetry
# The same user as backend/env/common.env: pgBouncer's admin console admits it
# (ADMIN_USERS), which the post-migration RECONNECT needs. Unset, it falls back to `postgres`.
POSTGRES_USER=owt
# telemetry only: the metrics exporter goes straight to Postgres, not through pgBouncer
POSTGRES_EXPORTER_DSN=postgresql://owt:<password>@postgres:5432/owt?sslmode=disable
```

Drop `telemetry` and the DSN if the host does not report to monitoring
([`monitoring/README.md`](../monitoring/README.md)).

`backend/env/common.env`:

```dotenv
POSTGRES_USER=owt
POSTGRES_PASSWORD=<openssl rand -hex 24>
POSTGRES_DB=owt
POSTGRES_HOST=pgbouncer
POSTGRES_PORT=6432
DB_PGBOUNCER=true
DATABASE_URL=postgresql+psycopg://owt:<same password>@postgres:5432/owt
```

- `DATABASE_URL` is the direct connection. Alembic prefers it over `POSTGRES_*`
  (`backend/migrations/env.py`), so migrations bypass transaction pooling, and pgBouncer
  takes its upstream from it. Keep the password hex: pgBouncer's entrypoint parses the URL
  without URL-decoding.
- `POSTGRES_USER` is the cluster superuser the image creates at first start; changing
  `POSTGRES_*` later does not touch an initialized volume.
- pgBouncer sizing is in the compose file, with the arithmetic in its comments. See
  [pgBouncer](#pgbouncer) below.

Backups ([`backup-rustfs.md`](./backup-rustfs.md)) — `ops/backup/s3.env` overrides the
default container and superuser names in `backup.sh`:

```dotenv
CONTAINER=owt-postgres-1
PGSUPER=owt
HOSTTAG=<host name for the S3 prefix>
```

### pgBouncer

- **Clients: 2000** (`MAX_CLIENT_CONN`). That covers `replicas × (DB_POOL_SIZE +
  DB_MAX_OVERFLOW) + GATEWAY_DB_MAX_CONNS`, which comes to 496 at `PROD_SIZE=large` with the
  default pools, and leaves room to grow the pools. A client slot costs pgBouncer memory, not a
  Postgres backend.
- **Servers: 60 at most.** That is a pool of 50 (`DEFAULT_POOL_SIZE`) plus 10 reserve
  connections (`RESERVE_POOL_SIZE`), handed out once a client has waited 3 s.
  `MAX_DB_CONNECTIONS=60` caps the database whatever the user. Postgres allows
  `POSTGRES_MAX_CONNECTIONS` (root `.env`, default 100). That covers the 60, plus direct
  sessions (migrations, the exporter, backups, psql), plus 3 superuser slots. Raise it
  together with `MAX_DB_CONNECTIONS`, and never below it.
- **Timeouts.** A client that waits 30 s for a backend is disconnected
  (`QUERY_WAIT_TIMEOUT`; the default is 120 s). So is a client that sits idle inside a
  transaction for 60 s (`IDLE_TRANSACTION_TIMEOUT`). Code must not hold a transaction open
  across a slow external call.
- **Prepared statements.** The services keep asyncpg's prepared-statement cache behind
  pgBouncer, so a repeated statement costs one round trip instead of three (prepare,
  execute, close). This needs pgBouncer ≥ 1.21 with `max_prepared_statements > 0`. The
  bundled one sets 200 (`MAX_PREPARED_STATEMENTS`); 1.24+ defaults to 200.
  - **External pooler** (Moscow's `db_pgbouncer`): it must run pgBouncer ≥ 1.21 with
    `max_prepared_statements ≥ 200` (check `SHOW CONFIG;` on its admin console). If it
    does not, set `DB_PGBOUNCER_PREPARED_STATEMENTS=false` in `backend/env/common.env`.
    Otherwise queries fail with `prepared statement "__asyncpg_…__" does not exist`.
  - **Postgres memory.** Each backend keeps up to 200 prepared statements, so 60 backends
    hold up to 12,000 cached statements. Lower `MAX_PREPARED_STATEMENTS` if backend memory
    grows.
  - **After a migration that changes the type of a column the services select**, the
    statements pgBouncer shares across clients keep failing with `cached plan must not
    change result type` until their backend is recycled (pgBouncer
    [docs](https://www.pgbouncer.org/config.html#max_prepared_statements)). `RECONNECT` on
    the admin console recycles every server connection as its transaction ends.
    - **Bundled pgBouncer:** automatic. `make prod-migrate` and `ops/deploy/remote-deploy.sh`
      run `make prod-pgbouncer-reconnect` right after a successful `alembic upgrade head`
      when the `pgbouncer` container is running. It logs in as `POSTGRES_USER` with
      `POSTGRES_PASSWORD`, so the root `.env` must carry `POSTGRES_USER` (see
      [Configure](#configure)). A failure only prints a warning and the deploy goes on: then
      restart pgBouncer (`docker compose -f docker-compose.production.yml restart pgbouncer`).
    - **External pooler:** a manual step, right after the migration. Connect to its admin
      console as one of its `admin_users` and run `RECONNECT;`
      (`psql -h <pooler host> -p <port> -U <admin user> -d pgbouncer -c RECONNECT`), or
      restart it.
- **`statement_timeout`.** pgBouncer rejects it as a startup parameter. The services
  therefore apply `DB_STATEMENT_TIMEOUT` (30 s) at the start of every transaction. The
  gateway sends none under pgBouncer and relies on its request deadlines.
  `ALTER ROLE <user> SET statement_timeout` would cover the gateway too, but it also
  applies to every other session that logs in as that user, migrations included (`pg_dump`
  overrides it itself). Long migrations then need `PGOPTIONS='-c statement_timeout=…'`, as
  in the [cutover runbook](./releases/2026-10-23-prod-cutover.md).

### First boot

```bash
make prod-pull
docker compose -f docker-compose.production.yml up -d --wait postgres pgbouncer
make prod-migrate
make prod-up PROD_SIZE=small
```

To start from an existing database instead of an empty one, restore the dump between
the second and third steps. The dump carries `alembic_version`, so `prod-migrate` then
applies only the revisions newer than it:

```bash
docker exec -i owt-postgres-1 pg_restore -U owt -d owt --no-owner --no-acl < <dump>
```

### Releases and day-to-day

- `ops/deploy/remote-deploy.sh` and `make prod-up` need nothing extra: the profile comes
  from the root `.env`, migrations reach Postgres through `DATABASE_URL`. Compose recreates
  `postgres` only when its own config changes (image, the `POSTGRES_*` knobs) — a few
  seconds of database downtime that the service pools reconnect through.
- A migration that changes a selected column's type needs pgBouncer's shared prepared
  statements re-prepared afterwards: automatic for the bundled pooler, manual for an external
  one ([pgBouncer](#pgbouncer)).
- A release that cannot migrate under live traffic goes behind the maintenance page:
  `make maint-on MIN=<minutes>` / `maint-eta` / `maint-off` (nginx answers 503 with an ETA countdown, `/health`
  stays live). Runbook: [`releases/2026-10-23-prod-cutover.md`](./releases/2026-10-23-prod-cutover.md).
- psql: `docker compose -f docker-compose.production.yml exec postgres psql -U owt -d owt`.
- The image tag pins the major version on purpose. A volume made by PostgreSQL 18 does not
  start on 19: the container stops with an error and the data stays as it was. Before you
  deploy the release that brings 19, dump the database, then restore it into a fresh volume.

## Files in S3

Anyone may read `avatars/*`, `assets/*` and `cast/*` by address: the pictures and fonts of pages. Everything else (`logs/`,
`stats/`, `registration-notes/`) opens only with the key. The bucket policy says so; to set it again:

```bash
docker compose -f docker-compose.production.yml run --rm --no-deps -T app-svc \
  python -m scripts.configure_s3_policies </dev/null
```

- A new public folder goes into that script, then the script is run.
- An object is also readable when its own ACL says so, whatever the policy is. `put_object(public=True)` sets one: keep it
  for the three folders above.
- nginx keeps a copy of a file from `/media/` for up to 30 days. After the first hour the next request still gets the old
  copy while nginx asks S3 again, so after closing a file delete its copy from the `media` cache as well. DDoS-Guard in
  front of nginx holds its own copy for up to an hour (`ddg-cache-status: HIT`).
- Before 2026-12-24 the production policy opened the whole bucket, and 214 logs had a public ACL of their own. The old
  policy is in `/root/backups/s3-policy-before-20261224.json`.
- `answers/` and `teams/`, old exports that no code read, were deleted on 2026-12-25. The copy, with a manifest of
  checksums, is `/root/backups/s3-answers-teams-20261225.tar.gz`.

## Minor upgrades of PostgreSQL

For a host whose Postgres lives outside this project. Written for 18.1 → 18.7 on Moscow: container `db_postgres`,
Compose file `/root/postgres/docker-compose.yml`. The data directory stays as it is, no dump and restore.

Before you start:

- No tournament or draft is running: the database is down while its container is recreated.
- The upgrade comes before the release whose migration runs `REINDEX TABLE CONCURRENTLY rank.fetch_log`: on 18.1 that
  command can leave a TOAST index with missing entries (step 5).
- The time is not between 02:10 and 06:30 on the host's own clock, the backup window: cron starts the backup at 04:30 in
  the host's timezone. `timedatectl` shows the clock and the timezone.
- The last nightly backup is good. This prints `owt_backup_last_status 1` and a date from last night:

```bash
awk '$1 == "owt_backup_last_status" { print } $1 == "owt_backup_last_success_timestamp_seconds" { system("date -u -d @" $2) }' \
  /var/lib/node_exporter/textfile/owt_backup.prom
```

- The Compose file says what the container runs with. A limit changed by `docker update` is lost when the container is
  recreated: on 2026-12-23 the file still said 7 GB, the container had 9. Both numbers must be the same, else correct
  the file first:

```bash
docker inspect db_postgres --format '{{.HostConfig.Memory}}'
docker compose -f /root/postgres/docker-compose.yml config --format json |
  python3 -c 'import json, sys; print(json.load(sys.stdin)["services"]["postgres"]["mem_limit"])'
```

- You kept any TOAST errors for step 5. Recreating the container deletes its log:

```bash
docker logs db_postgres 2>&1 | grep 'missing chunk number' | tee /root/postgres/missing-chunks.txt
```

**1. Pull the image** through the mirror (the host cannot reach Docker Hub) and give it the name the Compose file uses.
Do it right before step 2: `ops/cleanup/cleanup.sh` prunes an unused image within a day.

```bash
docker pull dockerhub.timeweb.cloud/library/postgres:18.7 && docker tag dockerhub.timeweb.cloud/library/postgres:18.7 postgres:18.7
```

**2. Recreate the database container.** The Compose file gives Postgres 60 seconds to stop (`stop_grace_period`);
`--timeout 120` doubles that for the shutdown checkpoint. If Docker kills it, the new version starts with crash recovery.

```bash
cd /root/postgres
sed -i 's|postgres:18\.1|postgres:18.7|' docker-compose.yml && grep -n 'image:' docker-compose.yml
docker compose up -d --timeout 120 postgres &&
  timeout 120 sh -c 'until docker exec db_postgres pg_isready -U system -d postgres; do sleep 1; done' &&
  docker exec db_postgres psql -U system -d postgres -Atc 'SELECT version()'
docker logs --since 10m db_postgres
```

No version printed means Postgres did not answer within 2 minutes: stop here, read the log, roll back.
The log must say `database system is ready to accept connections`, without `PANIC` or `FATAL` lines that repeat.

pgBouncer is not restarted. Its server connections drop, so active transactions fail, and it may refuse new logins for up
to `server_login_retry` (15 s) after Postgres is back. Check the path the services use before you go on; it must print 18.7:

```bash
timeout 60 sh -c 'until docker run --rm --add-host host.docker.internal:host-gateway \
  --env-file /root/overwatch-tournaments/backend/env/common.env -e PGCONNECT_TIMEOUT=5 postgres:18.7 sh -c \
  "PGPASSWORD=\$POSTGRES_PASSWORD psql -h \$POSTGRES_HOST -p \$POSTGRES_PORT -U \$POSTGRES_USER -d \$POSTGRES_DB -Atc \"SELECT version()\""
do sleep 3; done' || echo 'STOP: no answer through pgBouncer'
```

**3. Update the backup script**, a hand-made copy of the repository one, and run it once. The 18.1 copy names the
`postgres:18.1` image, which is pruned after the upgrade, so the next nightly backup would fail.

```bash
cp /root/overwatch-tournaments/ops/backup/backup.sh /root/pg-backup/backup.sh &&
  grep '^PG_IMAGE=' /root/pg-backup/backup.sh &&
  /root/pg-backup/backup.sh >> /var/log/pg-backup.log 2>&1
rc=$?
tail -n 5 /var/log/pg-backup.log
[ "$rc" -eq 0 ] && echo 'backup OK' || echo "STOP: backup failed or did not run, status $rc"
```

`STOP` without a `PG_IMAGE=` line above it: the checkout is older than this change and the backup did not run. Do not deploy
for it, the next release waits for this upgrade. Take the one file from `develop`, then run the block above without its `cp` line:

```bash
cd /root/overwatch-tournaments && git fetch -q origin develop &&
  git show FETCH_HEAD:ops/backup/backup.sh > /tmp/backup.sh && cp /tmp/backup.sh /root/pg-backup/backup.sh
```

**4. Rebuild two indexes and refresh one table's statistics.** `CONCURRENTLY` does not block writes and cannot run in a
transaction, hence one `-c` per statement. Moscow's server-wide `statement_timeout` of 5 minutes is off for this session.

```bash
DB_NAME=$(sed -n 's/^POSTGRES_DB=//p' /root/overwatch-tournaments/backend/env/common.env)
docker exec -e PGOPTIONS='-c statement_timeout=0' db_postgres psql -U system -d "$DB_NAME" -v ON_ERROR_STOP=1 \
  -c 'REINDEX INDEX CONCURRENTLY stats.uq_ingest_job_hash' \
  -c 'REINDEX INDEX CONCURRENTLY players.ix_user_name_trgm' \
  -c 'ANALYZE players."user"'
```

| Statement | Why |
| --- | --- |
| `players.ix_user_name_trgm` | GIN. Before 18.7 VACUUM could leave dead entries that later point at other rows, and a page deletion could hide rows from searches ([18.7](https://www.postgresql.org/docs/release/18.7/)) |
| `stats.uq_ingest_job_hash` | A precaution. 18.7 fixes btree de-duplication on `bpchar` columns without a length; its notes say `CHAR(n)` is not at risk, and `content_hash` is `CHAR(64)` |
| `ANALYZE players."user"` | Before 18.6 a parallel GIN build, a restore included, could store a bogus `reltuples`; autovacuum then skips the table forever ([18.6](https://www.postgresql.org/docs/release/18.6/)) |

A failed `REINDEX ... CONCURRENTLY` leaves an invalid index. List them (no rows is good):

```bash
docker exec db_postgres psql -U system -d "$DB_NAME" -Atc \
  'SELECT indexrelid::regclass, indrelid::regclass FROM pg_index WHERE NOT indisvalid'
```

- `..._ccnew` is the unfinished copy: `DROP INDEX CONCURRENTLY` it and run the `REINDEX` again.
- `..._ccold` is the replaced original, the rebuild itself succeeded: only drop it.
- Either name may end in a digit (`_ccnew1`).

**5. Only if TOAST indexes may be damaged**: `missing-chunks.txt` is not empty, or somebody ran `REINDEX ... CONCURRENTLY`
by hand on this cluster before the upgrade. Until 18.7 that command could make later writes miss entries in a TOAST index;
the data is intact and a `REINDEX` repairs it. Rebuild the owning table only. For `pg_toast_12345` in the error, in the
database that reported it:

```bash
docker exec db_postgres psql -U system -d "$DB_NAME" -Atc \
  "SELECT oid::regclass FROM pg_class WHERE reltoastrelid = 'pg_toast.pg_toast_12345'::regclass"
docker exec -e PGOPTIONS='-c statement_timeout=0' db_postgres psql -U system -d "$DB_NAME" \
  -c 'REINDEX TABLE CONCURRENTLY <schema.table>'
```

**6. Check the other databases of the cluster.** The list above comes from this project's schema only. This prints the
GIN and GiST indexes and the btree indexes on `bpchar` without a length, with `reltuples` of their tables:

```bash
for db in $(docker exec db_postgres psql -U system -d postgres -Atc "SELECT datname FROM pg_database WHERE datallowconn"); do
  docker exec db_postgres psql -U system -d "$db" -Atc "
    SELECT current_database(), i.indexrelid::regclass, am.amname, t.reltuples
    FROM pg_index i
    JOIN pg_class x ON x.oid = i.indexrelid JOIN pg_am am ON am.oid = x.relam JOIN pg_class t ON t.oid = i.indrelid
    WHERE am.amname IN ('gin', 'gist') OR EXISTS (
      SELECT FROM pg_attribute a
      WHERE a.attrelid = i.indexrelid AND a.atttypid = 'bpchar'::regtype AND a.atttypmod = -1)" \
    -c "SELECT current_database(), 'extension', extname FROM pg_extension WHERE extname IN ('ltree', 'btree_gist')"
done
```

Expected: `players.ix_user_name_trgm` alone, `reltuples` a plain number, not `Infinity` or `NaN`. Rebuild
anything else it lists the same way. `ltree` and `btree_gist` have their own reindex rules in the
[18.2](https://www.postgresql.org/docs/release/18.2/) and 18.6 notes.

Nothing else in the migration notes of 18.2 to 18.7 applies to this project: it has no `ltree`, `btree_gist` or GiST
indexes, no PGP encryption through `pgcrypto`, no logical decoding plugins and no incremental backups.
[18.3](https://www.postgresql.org/docs/release/18.3/) and [18.4](https://www.postgresql.org/docs/release/18.4/) only point
back to 18.2, and 18.5 was never released.

**Rollback.** Put 18.1 back on the same data directory. None of the skipped versions' notes forbids it. The old image may
already be pruned, so pull it the same way:

```bash
docker pull dockerhub.timeweb.cloud/library/postgres:18.1 && docker tag dockerhub.timeweb.cloud/library/postgres:18.1 postgres:18.1
cd /root/postgres
sed -i 's|postgres:18\.7|postgres:18.1|' docker-compose.yml && docker compose up -d --timeout 120 postgres &&
  timeout 120 sh -c 'until docker exec db_postgres pg_isready -U system -d postgres; do sleep 1; done' &&
  docker exec db_postgres psql -U system -d postgres -Atc 'SELECT version()'
docker logs --since 10m db_postgres
```

Then repeat the pgBouncer check of step 2 with the image `postgres:18.1`; it must print 18.1.
