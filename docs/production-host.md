# Production host: sizing, releases and bundled Postgres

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
- **RAM.** With `db` + `telemetry` the container memory reservations add up to ~5.4 GB at
  `small` (~6.6 GB at `large`). The limits add up to ~19 GB — ceilings, not usage. The two
  big swings are `analytics-worker` training (up to `ANALYTICS_WORKER_MEMORY`, default
  `4G`) and Postgres (`POSTGRES_MEMORY`, default `2G`).
- **Training gives way.** `analytics-worker` gets an eighth of a normal container's CPU share
  while the cores are busy, no swap above its memory limit, and is the first the kernel kills
  when the host runs out of memory. Its limit and its swap limit both follow
  `ANALYTICS_WORKER_MEMORY`. The CPU `reservations` in the Compose file have no effect
  outside Swarm.
- **Disk.** One release's image set is ~9 GB unpacked, and earlier releases stay on disk for
  rollback until the daily [`disk-cleanup.md`](./disk-cleanup.md) job removes them.
  Container logs are capped at 150 MB each. On top of that: the Postgres data, up to 2 GB
  of WAL (`max_wal_size`), up to 8 GB more while the monitoring host is away if the
  [WAL stream](./backup-rustfs.md#wal-stream) is installed (`max_slot_wal_keep_size`), and the
  dump staged in `ops/backup/tmp` before upload.
- **SSD.** The bundled Postgres is tuned for it (`random_page_cost=1.1`,
  `effective_io_concurrency=200`).
- **x86_64 only.** CI builds `linux/amd64` images
  ([`deploy-production.yml`](../.github/workflows/deploy-production.yml)). No GPU is needed.
- **Pull, don't build.** `make prod-build` on a 4-core host takes around nine minutes and
  competes with live traffic; releases pull what CI built.

On a 4 vCPU / 8 GB host, set in the root `.env`:

```dotenv
ANALYTICS_WORKER_CPUS=3
ANALYTICS_WORKER_MEMORY=3G
```

nginx publishes plain HTTP on `${APP_BIND:-127.0.0.1}:${APP_PORT}`; TLS is terminated outside
the stack, in front of it. See the `nginx` service comment in `docker-compose.production.yml`.

## Roll back a release

The older images go back in front of the newer schema: migrations are additive, so the older code works with it.

1. Read the release's own notes in [`releases/`](./releases/), if it has any. A few releases change data in a way the
   older code cannot live with, and say what to do first.
2. Make sure the repo variable `DEPLOY_FREEZE` is not `true`, or the images are only pulled.
3. Start the workflow **from `master`**, with the tag to go back to:

   ```bash
   gh workflow run deploy-production.yml --ref master -f tag=<older tag> -f rollback=true
   ```

It builds nothing, runs no migration and prints `rollback to <tag>: migrations skipped, the schema stays at the newer
revision the database is at`. Then it replaces the copies like any release. Without GitHub, on the host, from a checkout
of v2.22.27 or newer:

```bash
cd /root/overwatch-tournaments
TAG=<older tag> ROLLBACK=true PROD_SIZE=medium bash ops/deploy/remote-deploy.sh
```

To go forward again deploy a newer tag as usual: alembic continues from where the database is.

- **Without `rollback`** the deploy of an older tag stops with `Can't locate revision`, before anything is replaced.
- **The chain starts at `tournews01`.** v2.22.27 replaced all earlier migrations by one baseline with that id, the head of
  v2.22.26. So an image up to v2.22.26 knows no later revision, and a newer image cannot downgrade below `tournews01`:
  the `alembic downgrade` steps in the notes of older releases need the image of v2.22.26.
- **Back to v2.22.26 or older** also recreates RabbitMQ, at the end of the deploy and with empty queues: their Compose
  file gives it no fixed name. Check the queues first, as [below](#rabbitmq).

## RabbitMQ

Its data directory is named after the container's host name, `rabbitmq` since v2.22.27. Before, every new container got a
random name: it started empty and left the old queues behind in `/var/lib/rabbitmq/mnesia/rabbit@<12 characters>`.

A release recreates the container only when its config or image changed. `ops/deploy/rollout.sh` does that first, under the
old copies:

1. It waits up to 2 minutes for the work queues to be empty. RPC queues and dead letters (`*.dlq`) do not count. If work is
   left, it lists it and stops, with everything still running as before.
2. It recreates the container and waits until it is healthy. Every `/api` request fails with 503 from the stop until the
   gateway has reconnected. Expect 15 to 45 seconds (an estimate from the code: stop and start take about 10 s each, the
   gateway retries after 1, 2, 4, 8 and 16 s). Pages without data and cached ones keep working.
3. The workers reconnect within seconds and declare their exchanges, queues and bindings again by themselves, and so does the
   gateway its reply queue. The rollout replaces all of them right afterwards anyway.

**The first release with the fixed name, v2.22.27, starts an empty broker once.** What is still queued then is lost, and
so is everything in the dead-letter queues. From then on a new container keeps both.

Before pushing the tag, at a quiet time (no tournament, draft or log import running), on the host:

```bash
cd /root/overwatch-tournaments
C="docker compose -f docker-compose.production.yml"
$C exec -T rabbitmq rabbitmqctl -q list_queues name messages consumers | awk '$2 + 0 > 0'
$C exec -T rabbitmq ls /var/lib/rabbitmq/mnesia
```

- A work queue with messages and consumers: wait until it is empty.
- A work queue with messages and **no** consumers would stop the release. Start its worker, or decide that the messages may go.
- `*.dlq`: failed messages nobody processes again. Look at what you still need in the management UI now.

If the release stopped with `still queued after 120s`, the images are pulled and the migrations are applied. Wait and run
the workflow again, or give the messages up:

```bash
export IMAGE_TAG=<tag>
DROP_QUEUES=true make prod-rollout PROD_SIZE=medium
```

Afterwards every work queue must have a consumer. Nothing may be printed (`analytics` queues have none while
`ANALYTICS_WORKER_REPLICAS=0`):

```bash
$C exec -T rabbitmq rabbitmqctl -q list_queues name consumers | awk '$2 == "0" && $1 !~ /\.dlq$/'
```

Then delete the directories of earlier containers. `rabbit@rabbitmq` and its companions are the ones in use:

```bash
$C exec -T rabbitmq sh -c 'cd /var/lib/rabbitmq/mnesia && ls -d rabbit@* | grep -v "^rabbit@rabbitmq" | xargs -r rm -rf; ls'
```

## A new host

The server is gone and everything has to run on another one. You need the private key of the
[configuration archive](./backup-rustfs.md#host-configuration), the S3 credentials and access to the DNS zone. Nobody has
timed the whole way; write the time here when somebody does.

1. **The machine.** [Requirements](#host-requirements) above. Install Docker Engine with Compose v2, `git`, `make`, `python3`,
   `openssl`, and the TLS proxy the old host had (HAProxy).
2. **The configuration.** On your own machine fetch the newest `config-*.tar.gz.cms`, decrypt it and copy the files over
   ([commands](./backup-rustfs.md#restore-the-configuration)). Put each file where it was: paths in the archive are absolute.
   Keep `/var/spool/cron/crontabs/root` for step 7.
3. **The code.**

   ```bash
   git clone https://github.com/CraazzzyyFoxx/overwatch-tournaments.git /root/overwatch-tournaments
   cd /root/overwatch-tournaments && git checkout --detach <the tag that was running>
   mkdir -p logs/gateway && chmod 777 logs/gateway
   ```

   Then put `.env`, `backend/env/*.env` and `proxy/xray.json` from the archive into it. The running tag is the newest GitHub
   Release.
4. **The database.** Restore `/root/postgres` with its Compose file and pgBouncer's configuration, then the data: to the last
   change from the [WAL stream](./backup-rustfs.md#restore-the-database-is-gone), or the [newest dump](./backup-rustfs.md#restore).
   With the bundled Postgres instead: [First boot](#first-boot).
5. **The stack.** Log in to GHCR if the packages are private, then

   ```bash
   export IMAGE_TAG=<the tag>
   make prod-pull && make prod-up PROD_SIZE=medium
   ```
6. **The way in.** Start the TLS proxy with its configuration, point DNS (and DDoS-Guard, if it is in front) to the new
   address, and check `https://<site>/health`, signing in and one tournament page. Certificates:
   [`workspace-domains.md`](./workspace-domains.md#2-tls--https). Uploaded files are in S3 and need nothing.
7. **What ran beside it.** The crontab (`crontab <file>`), `/root/pg-backup` with `s3.env` and `config-backup.crt`, the
   [WAL stream's account and slot](./backup-rustfs.md#install), OverFast (`/root/overfast-api`, not in the archive unless added
   to `CONFIG_PATHS`). Set the secrets `DEPLOY_HOST`, `DEPLOY_USER` and `DEPLOY_SSH_KEY` of the GitHub environment to the new
   host, and `SOURCE_HOST` and `known_hosts` on the monitoring host.
8. **Run one backup** by hand and see that it ends with `backup ok`.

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

A dump from before `tournews01` stops there with `Can't locate revision`, with nothing changed. Bring it to that
revision with v2.22.26 first ([`migrations/README`](../backend/migrations/README)).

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

For a host whose Postgres lives outside this project: container `db_postgres`, Compose file
`/root/postgres/docker-compose.yml`. The data directory stays as it is, no dump and restore. The commands go from 19.0 to
19.1.

Before you start:

- Read the migration notes of every version you skip: some ask for a `REINDEX` after the upgrade.
- No tournament or draft is running: queries wait a few seconds while the container is recreated.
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

**1. Pull the image** through the mirror (the host cannot reach Docker Hub) and give it the name the Compose file uses.
Do it right before step 2: `ops/cleanup/cleanup.sh` prunes an unused image within a day.

```bash
docker pull dockerhub.timeweb.cloud/library/postgres:19.1 && docker tag dockerhub.timeweb.cloud/library/postgres:19.1 postgres:19.1
```

**2. Pause pgBouncer, recreate the database container, resume.** `USR1` is `PAUSE`, `USR2` is `RESUME`: on Moscow the
console has no usable admin. Paused, queries wait instead of failing, for up to 120 s. `--timeout 120` leaves Postgres
time for the shutdown checkpoint; if Docker kills it, the new version starts with crash recovery.

```bash
cd /root/postgres
sed -i 's|postgres:19\.0|postgres:19.1|' docker-compose.yml && grep -n 'image:' docker-compose.yml
docker kill -s USR1 db_pgbouncer
docker compose up -d --no-deps --timeout 120 postgres &&
  timeout 60 sh -c 'until docker exec db_postgres pg_isready -U system -d postgres; do sleep 0.2; done' &&
  docker exec db_postgres psql -U system -d postgres -Atc 'SELECT version()'
docker kill -s USR2 db_pgbouncer
docker logs --since 10m db_postgres
```

No version printed means Postgres did not answer within a minute: read the log, roll back. The log must say
`database system is ready to accept connections`, without `PANIC` or `FATAL` lines that repeat.

Check the path the services use; it must print the new version:

```bash
timeout 60 sh -c 'until docker run --rm --add-host host.docker.internal:host-gateway \
  --env-file /root/overwatch-tournaments/backend/env/common.env -e PGCONNECT_TIMEOUT=5 postgres:19.1 sh -c \
  "PGPASSWORD=\$POSTGRES_PASSWORD psql -h \$POSTGRES_HOST -p \$POSTGRES_PORT -U \$POSTGRES_USER -d \$POSTGRES_DB -Atc \"SELECT version()\""
do sleep 3; done' || echo 'STOP: no answer through pgBouncer'
```

**3. Run the backup once.** `/root/pg-backup/backup.sh` is a hand-made copy of the repository one: compare them first.

```bash
diff /root/overwatch-tournaments/ops/backup/backup.sh /root/pg-backup/backup.sh
/root/pg-backup/backup.sh >> /var/log/pg-backup.log 2>&1; rc=$?
tail -n 3 /var/log/pg-backup.log; [ "$rc" -eq 0 ] && echo 'backup OK' || echo "STOP: backup failed, status $rc"
```

**4. The monitoring host.** The [WAL stream](./backup-rustfs.md#wal-stream) reconnects by itself. Set the new version as
`IMAGE` in `ops/backup/wal.sh` and `ops/backup/restore-check.sh` with the next release.

**Rollback.** Step 1 and step 2 with the two versions swapped: minor versions share the data directory.

## Major upgrades of PostgreSQL

A major version needs a new data directory. [`ops/postgres/upgrade-19.sh`](../ops/postgres/upgrade-19.sh) made the move
from 18 to 19 on Moscow and on the dev server, with every query waiting instead of failing. The runbook with the timings
and the way back is [`releases/2026-12-25-postgres-19.md`](./releases/2026-12-25-postgres-19.md). For the next version
start from that script: change the versions, read the release notes for what the new planner does differently, and
rehearse it on a copy of production again. `pg_upgrade` drops the slot of the [WAL stream](./backup-rustfs.md#wal-stream):
[what to do before and after](./backup-rustfs.md#after-a-restore-or-a-major-upgrade).

What a rehearsal has to show, because no test does:

- **Slow queries keep their plans.** CI has almost no data. In 19 `NOT IN (SELECT ...)` became an anti join with a bad
  estimate, and one read went from 0.35 s to 44 s.
- **The way back works**, with rows written on the new version. A dump of the new version is not promised to load into
  the old one.
