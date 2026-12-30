#!/bin/bash
# Restores the newest daily dump on the monitoring host, every night: proves the backup works and leaves a fresh copy of
# production to rehearse on (docs/backup-rustfs.md). The copy holds real accounts, so the container publishes no port.
#
# Crontab here, UTC, in the mirror's line so that it follows the new dump:
#   45 4 * * * <checkout>/ops/backup/mirror.sh >> <log> 2>&1; <checkout>/ops/backup/restore-check.sh >> <log> 2>&1
# Reads MIRROR_DIR from the same ops/backup/mirror.env; HOSTTAG and SOURCE_DB there override production's names.
set -euo pipefail
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1090
. "${ENVFILE:-$SCRIPT_DIR/mirror.env}"
CONTAINER=owt-copy
IMAGE=postgres:19.0 # production's
DB=owt_copy

exec 9>"$MIRROR_DIR/.restore.lock"
# A base backup or a WAL restore (wal.sh) takes minutes: skipping the night for it would leave the dump unproven.
flock -w 7200 9 || { echo "another restore is still running after two hours" >&2; exit 1; }

# Only today's: a mirror that failed must not have yesterday's dump pass for it.
SOURCE="$MIRROR_DIR/pg/${HOSTTAG:-moscow}"
DUMP=$(find "$SOURCE" -name "${SOURCE_DB:-anak_v5}-*.dump" -mmin -1200 -printf '%T@ %p\n' | sort -n | tail -1 | cut -d' ' -f2-)
[ -n "$DUMP" ] || { echo "no dump of the last 20 hours in $SOURCE" >&2; exit 1; }
echo "=== $(date -u +%FT%TZ) restore start $(basename "$DUMP")"

# A throwaway: nothing here has to survive a crash. The limit keeps a rehearsal from starving the host.
docker inspect "$CONTAINER" > /dev/null 2>&1 ||
	docker run -d --name "$CONTAINER" --restart unless-stopped --memory 4g --memory-swap 4g --shm-size 512m \
		-e POSTGRES_HOST_AUTH_METHOD=trust "$IMAGE" -c shared_buffers=1GB -c fsync=off -c full_page_writes=off > /dev/null
docker start "$CONTAINER" > /dev/null
for _ in $(seq 60); do docker exec "$CONTAINER" pg_isready -q -h 127.0.0.1 -U postgres && break; sleep 1; done

sql() { docker exec "$CONTAINER" psql -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
sql -d postgres -c "DROP DATABASE IF EXISTS ${DB}_new WITH (FORCE)" -c "CREATE DATABASE ${DB}_new"
docker exec -i "$CONTAINER" pg_restore -U postgres -d "${DB}_new" --no-owner --no-privileges --exit-on-error < "$DUMP"

# Restored is not yet right: a dump of an empty or an old database restores just as well.
FAULTS=$(sql -d "${DB}_new" -c "
	SELECT 'empty: ' || name FROM (VALUES
		('auth.user', (SELECT count(*) FROM auth.\"user\")), ('tournament.player', (SELECT count(*) FROM tournament.player)),
		('encounter.game', (SELECT count(*) FROM encounter.game)), ('stats.match_line', (SELECT count(*) FROM stats.match_line))
	) AS t(name, n) WHERE n = 0
	UNION ALL
	SELECT 'stale: newest sign-in ' || coalesce(max(created_at)::text, 'none') FROM auth.refresh_token
	HAVING max(created_at) IS NULL OR max(created_at) < now() - interval '2 days'")
[ -z "$FAULTS" ] || { echo "$FAULTS" >&2; exit 1; }

# The old copy serves until the new one has passed.
sql -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "ALTER DATABASE ${DB}_new RENAME TO $DB"

printf '# TYPE %s gauge\n%s %s\n' owt_backup_restore_last_success_timestamp_seconds \
	owt_backup_restore_last_success_timestamp_seconds "$(date +%s)" |
	docker exec -i owt-monitoring-prometheus-1 promtool push metrics http://127.0.0.1:9090
echo "=== $(date -u +%FT%TZ) restore ok, $(sql -d "$DB" -c "SELECT pg_size_pretty(pg_database_size('$DB'))")"
