#!/bin/sh
# Production's side of ops/backup/mirror.sh: the S3 buckets as a read-only sftp server on this ssh session, and nothing
# else. Installed as /root/pg-backup/serve-mirror.sh; the monitoring host's key may only run it, authorized_keys:
#   restrict,command="/root/pg-backup/serve-mirror.sh" ssh-ed25519 <key> owt-mirror
# The limits are here and not only in mirror.sh, because the key's holder decides how often it connects.
# --use-server-modtime: the listing's own dates, instead of one more request per object.
[ "$(docker ps --quiet --filter label=owt-mirror | wc -l)" -lt 4 ] || { echo "too many sessions" >&2; exit 1; }
exec docker run --rm -i --label owt-mirror --cpus 1 --memory 256m --env-file /root/pg-backup/s3.env \
	dockerhub.timeweb.cloud/rclone/rclone:latest \
	serve sftp --stdio --read-only --use-server-modtime --bwlimit 20M tw:
