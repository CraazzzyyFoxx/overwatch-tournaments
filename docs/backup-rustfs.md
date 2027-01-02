# Backups: Postgres dumps to S3, the host's configuration and the WAL stream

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

The dumps are not point-in-time recovery: with them alone, up to an hour of changes is lost. The [WAL stream](#wal-stream)
to the monitoring host closes that gap to seconds, **once it is installed**: `systemctl is-active owt-wal` there prints
`active`. Until then the dumps are all there is.

**The database is lost right now?** With the stream: [the database is gone](#restore-the-database-is-gone). Without:
[Restore](#restore), from the newest hourly dump.

`pg_dump` holds a lock on every table until it ends. An `ALTER TABLE` would wait behind it and every read
behind the `ALTER`, so a run and a release's migration take turns on `/run/lock/owt-db.lock`
(`ops/deploy/remote-deploy.sh`, `make prod-migrate`).

---

## Layout

```
s3://$BUCKET/<prefix>/<host>/<YYYY-MM-DD>/
  globals-<stamp>.sql.gz
  <db>-<stamp>.dump
  config-<stamp>.tar.gz.cms      daily run only, encrypted
```

`<host>` is `HOSTTAG`. Every non-template, connectable database except `postgres` is dumped
(`pg_dump -Fc -Z6 --statistics`). Cluster roles go in `globals-*.sql.gz`. The planner statistics are in the dump because
`pg_restore` refreshes the materialized views before anything is analyzed; without them that step alone takes minutes.

Each dump is checked with `pg_restore -l` from the image the database container runs before upload. Older objects
under `<prefix>/<host>/` are deleted (`rclone delete --min-age`).

---

## Host configuration

No dump holds what the host itself needs: the env files with their secrets, the proxies, the Compose file of the database,
the crontab. Without `OAUTH_TOKEN_ENCRYPTION_KEY` even the restored OAuth tokens stay closed. The daily run packs these
files, encrypts them and uploads them beside the dumps, so the [second copy](#second-copy) has them too.

| | |
|---|---|
| What | `CONFIG_PATHS` in `s3.env`: files, directories and globs, separated by spaces. By default `.env`, `backend/env/*.env` and `proxy/xray.json` of the checkout, `s3.env`, `/etc/haproxy/haproxy.cfg`, `/root/edge`, `/root/postgres`, `/var/spool/cron/crontabs`. A path that is not there is named in the log |
| Never | PostgreSQL data directories (recognised by `PG_VERSION`), `*.dump`, `*.sql`, `*.sql.gz`, files of 1 MB and more |
| Encryption | `openssl cms`, AES-256, to the certificate `CONFIG_CERT` (default: `config-backup.crt` beside `backup.sh`). tar writes straight into openssl, nothing unencrypted touches the disk |

**The private key is on no server.** Whoever breaks into production, the monitoring host or the bucket can write archives
but not read them. Losing the key makes every archive worthless, so it lives in two places.

Without a certificate, or when the archive fails, the log says `WARNING: the host's configuration is NOT backed up`, the dumps
are uploaded all the same, and `BackupConfigMissing` fires.

### Set up

**1. Your own machine.** `openssl` asks for a passphrase. Keep `owt-config-backup.key` and the passphrase in the password
manager and a second copy of both offline, then delete the file here:

```bash
openssl req -x509 -newkey rsa:4096 -days 36500 -subj '/CN=owt-config-backup' \
  -keyout owt-config-backup.key -out config-backup.crt
scp config-backup.crt root@<production>:/root/pg-backup/config-backup.crt
```

**2. Production.** `/root/pg-backup/backup.sh` is a hand-made copy: bring it up to date, then run it once.

```bash
cp -p /root/pg-backup/backup.sh /root/pg-backup/backup.sh.old
install -m 755 /root/overwatch-tournaments/ops/backup/backup.sh /root/pg-backup/backup.sh
/root/pg-backup/backup.sh >> /var/log/pg-backup.log 2>&1; tail -n 12 /var/log/pg-backup.log
```

The log must say `encrypted the configuration` and `backup ok`. Read every `configuration: … is not there` line: a file that is
somewhere else on this host belongs in `CONFIG_PATHS`.

**3. Open it once.** Do the restore below. An archive nobody has opened is not a backup.

### Restore the configuration

On your own machine, with `s3.env` there or the file copied from the monitoring host's `MIRROR_DIR/pg/<host>/<day>/`:

```bash
set -a; . ./s3.env; set +a
docker run --rm --env-file ./s3.env -v "$PWD:/data" rclone/rclone \
  copy "tw:$BUCKET/pg/<host>/<YYYY-MM-DD>/" /data --include "config-*.cms"
mkdir -m 700 restored
openssl cms -decrypt -binary -inform DER -in config-<stamp>.tar.gz.cms -inkey owt-config-backup.key |
  tar -xzf - -C restored
find restored -type f
```

`restored/` holds every secret in the clear: delete it when the files are where they belong.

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

## WAL stream

Production sends its write-ahead log (WAL) to the monitoring host as it is written, and that host takes a base backup
every night. Together they restore the database to the last change before a crash, or to any moment of the last seven
days. **Installed or not:** `systemctl is-active owt-wal` on the monitoring host. The dumps go on either way.

| Part | Where | What |
|---|---|---|
| slot `wal_home` | production's PostgreSQL | keeps the WAL the monitoring host has not confirmed, at most `max_slot_wal_keep_size` |
| `owt-wal` | monitoring host, systemd | `ops/backup/wal.sh stream`: ssh tunnel and `pg_receivewal`, restarted 10 s after any failure |
| `wal.sh check`, `wal.sh base` | monitoring host, cron | nightly: restore the newest base with all WAL since, delete what is no longer needed, take the next base |

- **`max_slot_wal_keep_size` is 8 GB.** That is about 20 days at 0.4 GB a day, with room for a migration that rewrites
  the database (1.4 GB) several times. Past it production drops the WAL and the slot is lost.
- **It limits what the slot keeps, not the disk.** PostgreSQL applies it only when a checkpoint ends: one starts every 5
  minutes or after about 2 GB of WAL (`max_wal_size`). Between two of them `pg_wal` can grow past 8 GB, by as much as is
  written meanwhile. 44 GB are free on production, so there is room, but the disk is what to watch: `HostDiskSpaceLow`
  fires below 15 %, about 14 GB.
- **Every base of the last seven days stays, and the newest one before them,** so that any moment of the week has a base
  to start from. With one a night that is nine at most: 9 × 1.5 GB, 3 GB of WAL and one copy for the check are about
  18 GB. Each base beyond the nightly one, after a lost slot or by hand, adds 1.5 GB for a week. Nothing is deleted until
  a restore has worked, so while the check fails the disk fills by 2 GB a day. A run deletes two bases at most, so that a
  wrong clock cannot take the whole week, and says when it holds back more.
- **A lost slot heals itself.** `wal.sh stream` makes a new slot, a new directory in `WAL_DIR` and a new base. The older
  directory still restores to any moment up to the gap.
- **One directory per unbroken stream.** `WAL_DIR/.current` names the one being written. A new one starts after a gap and
  when production became another database: a new cluster, or the same one restored to an earlier moment. The check and
  a restore without a moment use the current one only, or changes that were rolled back would return.
- **A restore knows how far it has to get.** For PostgreSQL a damaged or deleted end of the WAL is simply the end. So the
  service reads every 2 seconds which position the monitoring host has confirmed as written to disk and keeps it in
  `<stream>/confirmed`. A restore to the last change that ends before it says `NOT COMPLETE`. Only damage to what came
  after that position stays unnoticed: normally 2 seconds, up to 20 when a WAL segment had just ended, and in rare cases
  longer while nobody writes to the database.
- **The check asks production how far it is**, restores, and fails if the copy or `confirmed` ends earlier. Its log line and
  `owt_wal_restore_last_change_age_seconds` say how old the newest restored change was. It runs in `owt-wal-check`:
  1 GB of memory, no network, removed afterwards, and never while `restore-check.sh` restores.
- **While the monitoring host is down, the only alert is that it is down:** production posts it to Discord
  ([`monitoring/README.md`](../monitoring/README.md)). The stream stands still then, the dumps go on, and production
  drops the WAL past 8 GB at the next checkpoint.
- **Releases** need no pause. `pg_basebackup` locks no table, so it does not take `/run/lock/owt-db.lock`, and a migration
  during it is only more WAL. It reads at most 20 MB/s.
- **Images.** Nothing new runs on production, so `ops/cleanup` and Docker Hub's limits there do not matter. The
  monitoring host uses the `postgres` image `owt-copy` already runs.

What somebody who broke into the monitoring host gets on production: one TCP address and a role that can only replicate.
They can read the whole database, which that host holds anyway, drop or add slots (each cut to 8 GB at a checkpoint) and
cause load.
They cannot change or delete data. Three things make that true, keep all of them:

- **An account of its own, not `root`.** An ssh key that may forward may also open unix sockets, whatever `permitopen`
  says, and root's reach includes Docker's.
- **`ForceCommand`.** `restrict` in `authorized_keys` does not forbid commands.
- **The `reject` line in `pg_hba.conf`.** Without it the role could log in to `anak_v5` as well.

### Install

The monitoring host needs systemd, bash 5.1+ (`bash --version`), Docker, and 25 GB free. Its commands run in the checkout, as the user whose
crontab runs `mirror.sh`; that must not be root. Production's run as root. Nothing restarts the database.

**1. Monitoring host: a key.** Keep the two printed lines, the public key and a password for the role.

```bash
. ops/backup/mirror.env   # in every new shell of steps 1 and 3
ssh-keygen -q -t ed25519 -N '' -C owt-wal -f "$SSH_DIR/wal_ed25519"
cat "$SSH_DIR/wal_ed25519.pub"; openssl rand -hex 24
```

**2. Production: the account.** Keep a second root session open until the check has passed.

```bash
useradd --system --user-group --create-home --home-dir /home/owt-wal --shell /usr/sbin/nologin --password '*' owt-wal
install -d -o owt-wal -g owt-wal -m 700 /home/owt-wal/.ssh
echo 'restrict,port-forwarding,permitopen="172.17.0.1:5432",command="/bin/false" <public key>' > /home/owt-wal/.ssh/authorized_keys
chmod 644 /home/owt-wal/.ssh/authorized_keys
cat > /etc/ssh/sshd_config.d/owt-wal.conf <<'CONF'
Match User owt-wal
	AllowTcpForwarding local
	AllowStreamLocalForwarding no
	PermitOpen 172.17.0.1:5432
	PermitTTY no
	ForceCommand /bin/false
CONF
sshd -t && systemctl reload ssh
```

Check. The first command must print `allowtcpforwarding local`, `allowstreamlocalforwarding no` and the address (if it
prints `allowusers` or `allowgroups`, add `owt-wal` there); the second must not print `forcecommand /bin/false`:

```bash
sshd -T -C user=owt-wal,host=x,addr=192.0.2.1 | grep -iE '^(allow|permitopen|forcecommand)'
sshd -T -C user=root,host=x,addr=192.0.2.1 | grep -iE '^(allow|permitopen|forcecommand)'
```

**3. Monitoring host: check the tunnel.** Expected: `accepting connections`, then two refusals.

```bash
O=(-F none -i "$SSH_DIR/wal_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o UserKnownHostsFile="$SSH_DIR/known_hosts")
T=$(mktemp -d); ssh "${O[@]}" -NT -L "$T/.s.PGSQL.5432:172.17.0.1:5432" "owt-wal@$SOURCE_HOST" & sleep 5
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$T:/run/pg" postgres:19.0 pg_isready -h /run/pg -U wal_stream
kill %%; rm -rf "$T"
ssh "${O[@]}" "owt-wal@$SOURCE_HOST" id || echo 'refused: right'
ssh "${O[@]}" -W 127.0.0.1:22 "owt-wal@$SOURCE_HOST" </dev/null || echo 'refused: right'
```

**4. Production: the role, the limit, the rules.** `\password` asks for the password of step 1.

```bash
docker exec -it db_postgres psql -U system -d postgres -c 'CREATE ROLE wal_stream LOGIN REPLICATION' -c '\password wal_stream'
docker exec db_postgres psql -U system -d postgres -c "ALTER SYSTEM SET max_slot_wal_keep_size = '8GB'"
docker exec -u postgres db_postgres bash -c 'f=$(psql -U system -d postgres -Atc "SHOW hba_file") && cp -p "$f" "$f.before-wal" &&
  sed -i -e "1i host replication wal_stream 172.16.0.0/12 scram-sha-256" -e "1i host all wal_stream all reject" "$f"'
docker exec db_postgres psql -U system -d postgres -c 'SELECT pg_reload_conf()'
```

Check. The two `wal_stream` rules come first, no line has an `error`, and the limit is `8GB`:

```bash
docker exec db_postgres psql -U system -d postgres -c 'SELECT line_number, database, user_name, auth_method, error FROM pg_hba_file_rules' \
  -c 'SHOW max_slot_wal_keep_size'
```

**5. Production: the slot.** First `df -h /`: go on only with 25 GB or more available. From here on production keeps WAL
for the other side, so go on with step 6 at once.

```bash
docker exec db_postgres psql -U system -d postgres -c "SELECT pg_create_physical_replication_slot('wal_home', true)
  WHERE current_setting('max_slot_wal_keep_size') = '8GB'"
```

`(0 rows)` means that the limit is not in force and no slot was made: back to step 4.

**6. Monitoring host: the service.** `WAL_DIR` is a new directory on the disk with the free space.

```bash
cat >> ops/backup/mirror.env <<'ENV'
WAL_DIR=<directory>
WAL_PASSWORD=<password of step 1>
ENV
chmod 600 ops/backup/mirror.env; (. ops/backup/mirror.env; mkdir -p "$WAL_DIR")
sudo tee /etc/systemd/system/owt-wal.service <<UNIT
[Unit]
Description=WAL of the production database (docs/backup-rustfs.md)
Wants=network-online.target
After=network-online.target docker.service
StartLimitIntervalSec=0

[Service]
User=$(id -un)
RuntimeDirectory=owt-wal
RuntimeDirectoryMode=0700
ExecStart=$PWD/ops/backup/wal.sh stream
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload && sudo systemctl enable --now owt-wal
journalctl -u owt-wal -f
```

Check. The log says `streaming into …`, some minutes later `base ok` and then `restore ok, the newest change was … s old`.

**7. Monitoring host: the nights.** Add this to the end of the mirror's crontab line, after `restore-check.sh`:

```
; <checkout>/ops/backup/wal.sh check >> <log> 2>&1; <checkout>/ops/backup/wal.sh base >> <log> 2>&1
```

**8. Production: the last check.** `active` is `t`, `wal_status` is `reserved`, `behind` is some kB:

```bash
docker exec db_postgres psql -U system -d postgres -c "SELECT active, wal_status, pg_size_pretty(safe_wal_size) AS left,
  pg_size_pretty(pg_current_wal_lsn() - restart_lsn) AS behind FROM pg_replication_slots WHERE slot_name = 'wal_home'"
docker exec db_postgres psql -U system -d postgres -Atc 'SELECT pg_size_pretty(sum(size)) FROM pg_ls_waldir()'; df -h /
```

The last two say what WAL takes on production's disk now and what is free. Look again the next day: the first must stay
around 2 GB at most while the stream runs.

Then time a restore to the last change (below, step 1) and write the result here: how long it takes is not known before.
Remove it afterwards, or the next one refuses to start: `docker rm -fv owt-wal-restore; rm -rf "$HOME/restore"`.

A release that changes `wal.sh` reaches cron by itself, the service only after `sudo systemctl restart owt-wal`.

### Restore: the database is gone

Everything up to the last received change, usually seconds before the crash. No stream, or the monitoring host is down
too? Take the newest hourly dump: [Restore](#restore).

**1. Monitoring host,** in the checkout. The directory must not exist yet:

```bash
ops/backup/wal.sh restore "$HOME/restore"
```

It prints `restored, the last change is of … UTC`. That is the moment you go back to. To look at the data first:
`docker exec -it owt-wal-restore psql -U system -d anak_v5`. If it says something else:

- `an earlier restore is there`: left over from a rehearsal. `docker rm -fv owt-wal-restore; rm -rf "$HOME/restore"`.
- `NOT COMPLETE`: WAL that this host had received is missing or damaged. It names the missing segments; if it names none,
  the newest one is damaged or gone. The copy runs all the same, with everything before the hole, and the message says of
  when its last change is. Compare that with the newest hourly dump, take the later one. For the copy go on with step 2.
  `an unknown position` means that only the file `confirmed` is gone: the copy may be whole, compare all the same.
- `recovery failed`: WAL that this base itself needs is damaged. The base before it in the same stream goes up to the
  damage and then says `NOT COMPLETE`, see there. The first line of the output names the stream and the base that failed:

  ```bash
  docker rm -fv owt-wal-restore; rm -rf "$HOME/restore"
  (. ops/backup/mirror.env; ls -d "$WAL_DIR"/<stream>/base/*)
  ops/backup/wal.sh restore "$HOME/restore" <stream>/base/<the one before>
  ```
- `no base for the current stream`: the stream has just started over. The message lists the older bases. If that was after
  a gap, name the newest: `ops/backup/wal.sh restore "$HOME/restore" <stream>/base/<name>` restores all that its stream
  received. If production had been rolled back, that brings the rolled back changes home too: take the newest hourly dump.

**2. Monitoring host.** Wait for the command to finish, it writes everything to disk:

```bash
docker stop -t 120 owt-wal-restore
```

**3. Production.** No other copy of the database may run: `docker stop db_postgres`. A new host first needs
`/root/postgres` with its Compose file and pgBouncer's configuration.

**4. Your own machine,** which can log in to both (the monitoring host cannot copy to production, on purpose):

```bash
set -o pipefail
d=pg_data_restored-$(date -u +%Y%m%d-%H%M%S)
ssh <monitoring host> 'tar -C "$HOME/restore" -cz .' | ssh root@<production> "set -e; cd /root/postgres; mkdir $d
  tar -C $d -xz; chown -R 999:999 $d; chmod 700 $d; du -sh $d" && echo "WHOLE: $d"
```

Go on only with a directory it calls `WHOLE`. Otherwise remove that directory on production and repeat.

**5. Production.** Start on that directory. The `grep` must show it as the source of `/var/lib/postgresql/data`:

```bash
cd /root/postgres
d=<directory from step 4>
cp -p docker-compose.yml "docker-compose.yml.before-$d"
sed -i "s|\./pg_data[^:/]*:|./$d:|" docker-compose.yml; grep -n 'pg_data' docker-compose.yml
```

```bash
docker compose up -d
docker exec db_postgres psql -U system -d anak_v5 -c 'SELECT max(created_at) FROM auth.refresh_token'
```

The site works again. The old directory is still there: keep it until you are sure.

**6. The stream** has stopped, because the restored database has no slot. Make one:
[After a restore or a major upgrade](#after-a-restore-or-a-major-upgrade).

### Restore: a moment before a mistake

Somebody deleted the wrong thing and production runs. The time is **UTC**, a little before the mistake:

```bash
ops/backup/wal.sh restore "$HOME/restore" "2027-01-15 18:29:00"
```

Production is not touched. Take only what is damaged from the copy, table by table, and load it by hand:

```bash
docker exec owt-wal-restore pg_dump -U system -d anak_v5 -Fc -t '<schema>.<table>' > table.dump
```

To put production back as a whole go on with step 2 above: everything written after that moment is lost.

- `recovery ended before configured recovery target was reached`: PostgreSQL refuses a moment it cannot reach. It is after
  the last received change of that base's stream, or behind missing WAL, which the script names. Remove the container and
  the directory. An earlier moment works; so does the base itself, `<stream>/base/<name>` from the first line of the
  output instead of the moment: it goes as far as there is WAL and says how far that was.
- `no base from before …`: older than the bases kept. Take a daily dump, they go back 90 days.

When done, on the monitoring host: `docker rm -fv owt-wal-restore; rm -rf "$HOME/restore"`.

### After a restore or a major upgrade

Neither a base backup nor `pg_upgrade` carries the slot over, and `wal.sh stream` does not make one where there is none:
the limit has to be in force first.

Wait until `journalctl -u owt-wal` on the monitoring host says `production has no slot`: only then has the service let go
of the old stream. Then on production. `(0 rows)` means that the limit is not in force and no slot was made: repeat step 4
of [Install](#install) first:

```bash
docker exec db_postgres psql -U system -d postgres -c "SELECT pg_create_physical_replication_slot('wal_home', true)
  WHERE current_setting('max_slot_wal_keep_size') = '8GB'"
```

The service finds the slot within seconds and starts a new stream with a new base: `journalctl -u owt-wal -f`. Until
`base ok` only the dumps cover what is written from now on.

For a **major upgrade** also run `sudo systemctl stop owt-wal` on the monitoring host before it, and set the new image in
`ops/backup/wal.sh` and `ops/backup/restore-check.sh` before you start the service again, still without a slot. The upgrade has to carry
`pg_hba.conf` and `postgresql.auto.conf` over, as `ops/postgres/upgrade-19.sh` does. The bases from before it open only
with the old version: `IMAGE=postgres:19.0 ops/backup/wal.sh restore …`.

### Uninstall

The monitoring host first, or the alerts and the slot outlive the service:

```bash
sudo systemctl disable --now owt-wal && sudo rm /etc/systemd/system/owt-wal.service && sudo systemctl daemon-reload
crontab -e    # remove the two wal.sh commands
```

Production, first the slot alone. Without the limit a slot that is still there keeps WAL until the disk is full:

```bash
docker exec db_postgres psql -U system -d postgres -c "SELECT pg_drop_replication_slot('wal_home')"
docker exec db_postgres psql -U system -d postgres -c 'SELECT slot_name, active FROM pg_replication_slots'
```

**Go on only when the second command does not list `wal_home`.** `is active for PID` means that the service still runs.

```bash
docker exec db_postgres psql -U system -d postgres -c 'ALTER SYSTEM RESET max_slot_wal_keep_size' -c 'DROP ROLE wal_stream'
docker exec -u postgres db_postgres bash -c 'sed -i "/ wal_stream /d" "$(psql -U system -d postgres -Atc "SHOW hba_file")"'
docker exec db_postgres psql -U system -d postgres -c 'SELECT pg_reload_conf()'
rm /etc/ssh/sshd_config.d/owt-wal.conf && sshd -t && systemctl reload ssh
userdel -r owt-wal
```

The monitoring host again. The first command makes the alerts forget the stream, the rest deletes the copies:

```bash
curl -fsS -X POST http://127.0.0.1:19090/api/v1/admin/tsdb/delete_series --data-urlencode 'match[]={__name__=~"owt_wal.*"}' \
  --data-urlencode 'match[]={slot_name="wal_home"}'
. ops/backup/mirror.env; rm -rf "${WAL_DIR:?}" "$SSH_DIR"/wal_ed25519*
sed -i '/^WAL_/d' ops/backup/mirror.env
```

### Rehearsal

`ops/backup/rehearse-wal.sh` proves all of this against a throwaway server on any Linux machine with Docker except the
monitoring host: `kill -9` in the middle of a write, a deleted data directory, a chosen moment, a missing segment, a
damaged and a deleted end, a production rolled back to an earlier moment, a lost slot. CI runs it when `wal.sh` changes;
run it before a major upgrade (`IMAGE=postgres:<new>`).

---

## Config

```bash
cp ops/backup/s3.env.example ops/backup/s3.env
chmod 600 ops/backup/s3.env
```

Keys: `RCLONE_CONFIG_TW_*` (the rclone remote `tw`), `BUCKET`. `CONTAINER`, `PGSUPER` and
`HOSTTAG` override the Postgres container, superuser and S3 prefix; for the bundled Postgres
see [`production-host.md`](./production-host.md). `CONFIG_CERT` and `CONFIG_PATHS`:
[Host configuration](#host-configuration).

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
`mirror.sh` pushes. The alerts of the WAL stream read the slot from production's Postgres exporter and what `wal.sh`
pushes. They are silent until the first base was pushed or the slot exists, and stay loud if either disappears later.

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
| `BackupWalStreamBehind` | `journalctl -u owt-wal -n 50` on the monitoring host: ssh key or `known_hosts`, `pg_hba.conf`, no slot, full disk |
| `BackupWalSlotNearLimit` | the same log: the stream must run before 8 GB are full. A lost slot heals on `sudo systemctl restart owt-wal`; the bases before it end at the gap |
| `BackupWalBaseNever` | the stream runs, but its first base failed: `journalctl -u owt-wal`, then run `wal.sh base` by hand |
| `BackupWalBaseMissing`, `BackupWalRestoreFailed` | the monitoring host's crontab and `wal.sh` log. `recovery stopped before` or `has no base yet`: run `wal.sh base`, then `wal.sh check` |
| `BackupRunFailed` | same log; rclone credentials / Postgres container down |
| `BackupConfigMissing` | same log: no certificate on the host, or what `openssl` or `tar` said. [Host configuration](#host-configuration) |
| `pg_restore -l` failed | truncated dump (disk, interrupted `docker exec`) |
| `BackupDumpSuspiciouslySmall` | wrong database or empty dump |
