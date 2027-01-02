#!/bin/bash
# Logical backup of every database in db_postgres -> Timeweb S3.
#   backup.sh          daily:  s3://$BUCKET/pg/<host>/<YYYY-MM-DD>/<db>-<stamp>.dump, kept 30 days
#   backup.sh hourly   the same under pg-hourly/, kept 3 days
# The daily run adds config-<stamp>.tar.gz.cms: what a new host needs besides the data (config_archive below).
#
# Prod (Moscow) crontab, both with >> /var/log/pg-backup.log 2>&1:
#   30 4 * * *         /root/pg-backup/backup.sh
#   30 0-3,5-23 * * *  /root/pg-backup/backup.sh hourly
set -euo pipefail
case "${1:-daily}" in
	daily) PREFIX=pg RETENTION=30d METRIC=owt_backup ;;
	hourly) PREFIX=pg-hourly RETENTION=3d METRIC=owt_backup_hourly ;;
	*) echo "usage: $0 [hourly]" >&2; exit 2 ;;
esac
HOSTTAG=${HOSTTAG:-moscow}
CONTAINER=db_postgres
PGSUPER=system
# The mirror, not Docker Hub: ops/cleanup prunes this unused image every night, so each run pulls it again, and
# anonymous Docker Hub pulls from this host hit 429 (2026-11-07: the upload failed after a good dump).
RCLONE=${RCLONE:-dockerhub.timeweb.cloud/rclone/rclone:latest}
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ENVFILE="${ENVFILE:-$SCRIPT_DIR/s3.env}"
TMP="${TMP:-$SCRIPT_DIR/tmp}"
TEXTFILE_DIR="${TEXTFILE_DIR:-/var/lib/node_exporter/textfile}"
# shellcheck disable=SC1090
set -a; . "$ENVFILE"; set +a
CONFIG_CERT="${CONFIG_CERT:-$SCRIPT_DIR/config-backup.crt}"
REPO_DIR="${REPO_DIR:-/root/overwatch-tournaments}"
# Files, directories and globs, separated by spaces. One that is not there is named in the log and left out.
CONFIG_PATHS="${CONFIG_PATHS:-$REPO_DIR/.env $REPO_DIR/backend/env/*.env $REPO_DIR/proxy/xray.json $ENVFILE
	/etc/haproxy/haproxy.cfg /root/edge /root/postgres /var/spool/cron/crontabs}"
STAMP=$(date -u +%Y%m%d-%H%M%S)
DAY=$(date -u +%Y-%m-%d)
mkdir -p "$TMP"

# textfile for monitoring/prometheus/rules/backup.yml (node-exporter already scrapes this dir)
PROM_FILE="$TEXTFILE_DIR/$METRIC.prom"
prev_metric() {
	[[ -r "$PROM_FILE" ]] || { echo 0; return; }
	awk -v k="$1" '$1 == k { print $2 }' "$PROM_FILE" | tail -1 | grep -E '^[0-9.]+$' || echo 0
}
LAST_SUCCESS="$(prev_metric "${METRIC}_last_success_timestamp_seconds")"
CONFIG_LAST_SUCCESS="$(prev_metric owt_backup_config_last_success_timestamp_seconds)"
STARTED_AT="$(date +%s)"
STATUS=0
BYTES_TOTAL=0
write_metrics() {
	local now; now="$(date +%s)"
	mkdir -p "$TEXTFILE_DIR" || return 0
	cat > "$PROM_FILE.tmp" <<EOF
# HELP ${METRIC}_last_status 1 if the last run finished, 0 if it failed.
# TYPE ${METRIC}_last_status gauge
${METRIC}_last_status $STATUS
# HELP ${METRIC}_last_attempt_timestamp_seconds Time of the last start.
# TYPE ${METRIC}_last_attempt_timestamp_seconds gauge
${METRIC}_last_attempt_timestamp_seconds $STARTED_AT
# HELP ${METRIC}_last_success_timestamp_seconds Time of the last successful S3 upload.
# TYPE ${METRIC}_last_success_timestamp_seconds gauge
${METRIC}_last_success_timestamp_seconds $LAST_SUCCESS
# HELP ${METRIC}_last_duration_seconds Duration of the last run.
# TYPE ${METRIC}_last_duration_seconds gauge
${METRIC}_last_duration_seconds $(( now - STARTED_AT ))
# HELP ${METRIC}_last_bytes Total size of objects uploaded in the last run.
# TYPE ${METRIC}_last_bytes gauge
${METRIC}_last_bytes $BYTES_TOTAL
EOF
	[[ "$PREFIX" != pg ]] || cat >> "$PROM_FILE.tmp" <<EOF
# HELP owt_backup_config_last_success_timestamp_seconds Time of the last upload of the host's configuration, 0 if never.
# TYPE owt_backup_config_last_success_timestamp_seconds gauge
owt_backup_config_last_success_timestamp_seconds $CONFIG_LAST_SUCCESS
EOF
	mv "$PROM_FILE.tmp" "$PROM_FILE"
}

# The host's configuration, which no dump carries: secrets, proxies, Compose files, the crontab. Encrypted to a
# certificate whose private key is on no server, so this host and the bucket can write archives but not read them.
# tar writes straight into openssl: nothing unencrypted reaches the disk. Left out: PostgreSQL data directories, dumps,
# and any file of a megabyte or more.
config_archive() { # <file to write>
	local path found=()
	for path in $CONFIG_PATHS; do
		if [[ -e "$path" ]]; then found+=("$path"); else echo "configuration: $path is not there" >&2; fi
	done
	((${#found[@]})) || return 1
	find -L "${found[@]}" -type d -exec test -e '{}/PG_VERSION' \; -prune -o \
		-type f -size -1024k ! -name '*.dump' ! -name '*.sql' ! -name '*.sql.gz' -print0 |
		tar --create --gzip --dereference --absolute-names --null --files-from=- |
		openssl cms -encrypt -binary -stream -aes-256-cbc -outform DER -out "$1" "$CONFIG_CERT"
}

# In a directory of its own, so that it is never part of the dumps' upload. The time limit: the lock is still held.
config_backup() {
	local dir="$TMP/config"
	mkdir "$dir" && config_archive "$dir/config-$STAMP.tar.gz.cms" &&
		timeout 300 docker run --rm --env-file "$ENVFILE" -v "$dir:/data" "$RCLONE" \
			copy /data "tw:$BUCKET/$PREFIX/$HOSTTAG/$DAY/" --s3-no-check-bucket --stats-one-line
}

cleanup() {
	local rc=$?
	write_metrics
	rm -rf "${TMP:?}"/*
	return $rc
}

# One run at a time, and none during a release's migration (ops/deploy/remote-deploy.sh takes the same lock): pg_dump
# holds a lock on every table until it ends, an ALTER TABLE queues behind it, and every read queues behind the ALTER.
exec 9>/run/lock/owt-db.lock
flock -w 1800 9 || { echo "=== $(date -u +%FT%TZ) gave up waiting for $PREFIX: the lock is held" >&2; write_metrics; exit 1; }
trap cleanup EXIT
rm -rf "${TMP:?}"/* # a run killed half-way leaves a truncated dump, and everything here gets uploaded

# The image the database runs, by id: a tag can move or be pruned by ops/cleanup, and Docker Hub is unreachable.
PG_IMAGE=$(docker inspect -f '{{.Image}}' "$CONTAINER")

echo "=== $(date -u +%FT%TZ) backup start ($PREFIX/$HOSTTAG)"
docker exec "$CONTAINER" pg_dumpall -U "$PGSUPER" --globals-only | gzip -6 > "$TMP/globals-$STAMP.sql.gz"
# Its own assignment: inside `for` a failed psql would mean no databases, nothing dumped and a run reported as good.
DATABASES=$(docker exec "$CONTAINER" psql -U "$PGSUPER" -d postgres -Atc \
    "select datname from pg_database where not datistemplate and datallowconn and datname <> 'postgres' order by 1")
[ -n "$DATABASES" ] || { echo "no databases to dump" >&2; exit 1; }
for db in $DATABASES; do
  # --statistics: pg_restore refreshes the materialized views before anything is analyzed, and without planner
  # statistics stats.mv_entity_global_stats takes minutes instead of seconds.
  docker exec "$CONTAINER" pg_dump -U "$PGSUPER" -Fc -Z6 --statistics -d "$db" > "$TMP/$db-$STAMP.dump"
  # a truncated dump is worse than no dump: refuse to upload one pg_restore cannot read
  docker run --rm -v "$TMP:/b" "$PG_IMAGE" pg_restore -l "/b/$db-$STAMP.dump" > /dev/null
  echo "dumped $db -> $(du -h "$TMP/$db-$STAMP.dump" | cut -f1)"
done
BYTES_TOTAL="$(du -sb "$TMP" | cut -f1)"
docker run --rm --env-file "$ENVFILE" -v "$TMP:/data" "$RCLONE" \
  copy /data "tw:$BUCKET/$PREFIX/$HOSTTAG/$DAY/" --s3-no-check-bucket --stats-one-line
docker run --rm --env-file "$ENVFILE" "$RCLONE" \
  delete "tw:$BUCKET/$PREFIX/$HOSTTAG/" --min-age "$RETENTION" --rmdirs --stats-one-line
LAST_SUCCESS="$(date +%s)"
STATUS=1
write_metrics # now: nothing that happens to the configuration below may cost the dumps their success
echo "=== $(date -u +%FT%TZ) backup ok ($PREFIX/$HOSTTAG)"

# Only once the dumps are safe, and never fatal: BackupConfigMissing tells of a failure.
[[ "$PREFIX" == pg ]] || exit 0
if [[ ! -r "$CONFIG_CERT" ]]; then
	echo "WARNING: the host's configuration is NOT backed up: no certificate at $CONFIG_CERT (docs/backup-rustfs.md#host-configuration)" >&2
elif config_backup; then
	CONFIG_LAST_SUCCESS="$(date +%s)"
	echo "=== $(date -u +%FT%TZ) configuration ok"
else
	echo "WARNING: the host's configuration is NOT backed up: see above" >&2
fi
