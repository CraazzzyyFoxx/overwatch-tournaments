#!/bin/bash
# Second copy of what only Timeweb holds: the daily database dumps and the uploaded files. The monitoring host pulls it
# once a day, so losing the account or a bucket does not lose everything.
#
# It holds no S3 key on purpose: whoever breaks into this host must not be able to empty the buckets as well. Production
# serves them read-only to one ssh key (ops/backup/serve-mirror.sh).
#
# Crontab here, UTC, after the 04:30 dump: 45 4 * * * <checkout>/ops/backup/mirror.sh >> <log> 2>&1
# ops/backup/mirror.env here (untracked):
#   SOURCE_HOST=<production>        SSH_DIR=<directory with id_ed25519 and known_hosts>
#   BUCKET=<BUCKET of s3.env>       MEDIA_BUCKET=<S3_BUCKET_NAME of the services>
#   MIRROR_DIR=<where the copy lives>
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1090
. "${ENVFILE:-$SCRIPT_DIR/mirror.env}"
mkdir -p "$MIRROR_DIR"

# `copy`, never `sync`: what is deleted at Timeweb has to stay here. One transfer at a time: every connection starts
# another server on production.
pull() { # <bucket path> <directory here> [rclone options]
	docker run --rm --user "$(id -u):$(id -g)" -v "$SSH_DIR:/ssh:ro" -v "$MIRROR_DIR:/mirror" \
		dockerhub.timeweb.cloud/rclone/rclone:latest copy ":sftp:$1" "/mirror/$2" \
		--sftp-host "$SOURCE_HOST" --sftp-user root --sftp-key-file /ssh/id_ed25519 \
		--sftp-known-hosts-file /ssh/known_hosts --sftp-shell-type none --sftp-connections 3 \
		--transfers 1 --checkers 1 --bwlimit 20M --stats-one-line "${@:3}"
}
pull "$BUCKET/pg" pg --max-age 90d
pull "$MEDIA_BUCKET" media
find "$MIRROR_DIR/pg" -type f -mtime +90 -delete

# Straight into this host's Prometheus; BackupMirrorMissing (monitoring/prometheus/rules/backup.yml) watches its age.
printf '# TYPE %s gauge\n%s %s\n' owt_backup_mirror_last_success_timestamp_seconds \
	owt_backup_mirror_last_success_timestamp_seconds "$(date +%s)" |
	docker exec -i owt-monitoring-prometheus-1 promtool push metrics http://127.0.0.1:9090
echo "=== $(date -u +%FT%TZ) mirror ok, $(du -sh "$MIRROR_DIR" | cut -f1)"
