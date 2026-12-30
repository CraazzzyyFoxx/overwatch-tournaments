#!/bin/bash
# Proves ops/backup/wal.sh against a throwaway production: the last committed row survives a killed server and a deleted
# data directory, a chosen moment is met, and a lost slot heals. About five minutes, on Linux with Docker, not as root.
# Never on the monitoring host itself: it uses the same container names. Only ssh, systemd and Prometheus are replaced.
set -euo pipefail
WAL=$(cd "$(dirname "$0")" && pwd)/wal.sh
IMAGE=${IMAGE:-postgres:19.0}
export IMAGE
WORK=$(mktemp -d)
for name in owt-wal owt-wal-check owt-wal-restore owt-wal-prod; do
	! docker inspect "$name" >/dev/null 2>&1 || { echo "container $name exists here: not a host to rehearse on" >&2; exit 1; }
done
cleanup() {
	stream_off
	docker rm -fv owt-wal owt-wal-check owt-wal-restore owt-wal-prod >/dev/null 2>&1 || true
	rm -rf "$WORK"
}
die() { echo "FAILED: $*" >&2; tail -n 40 "$WORK/stream.log" >&2 || true; exit 1; }
say() { echo "=== $*"; }

mkdir "$WORK"/{bin,run,ssh,mirror,wal}
: >"$WORK/pushed"
REAL_DOCKER=$(command -v docker)
# The tunnel: production's socket is already where it would end.
printf '#!/bin/sh\nexec sleep infinity\n' >"$WORK/bin/ssh"
cat >"$WORK/bin/docker" <<SHIM
#!/bin/sh
case "\$*" in *owt-monitoring-prometheus-1*) exec cat >>"$WORK/pushed" ;; esac
exec "$REAL_DOCKER" "\$@"
SHIM
chmod +x "$WORK"/bin/*
cat >"$WORK/env" <<ENV
MIRROR_DIR=$WORK/mirror
WAL_DIR=$WORK/wal
SSH_DIR=$WORK/ssh
SOURCE_HOST=nowhere
WAL_PASSWORD=rehearsal
ENV
export PATH="$WORK/bin:$PATH" ENVFILE="$WORK/env" RUNTIME_DIRECTORY="$WORK/run"

prod() { docker exec owt-wal-prod psql -U system -d postgres -XAtq -v ON_ERROR_STOP=1 "$@"; }
prod_up() { # data directory
	docker run -d --name owt-wal-prod --network none --user "$(id -u):$(id -g)" -v /etc/passwd:/etc/passwd:ro \
		-v "$1:/data" -v "$WORK/run:/var/run/postgresql" -e PGDATA=/data -e POSTGRES_USER=system \
		-e POSTGRES_HOST_AUTH_METHOD=trust "$IMAGE" -c checkpoint_timeout=30s >/dev/null
	# Not the entrypoint's temporary server: that one runs as a child, the real one is process 1.
	for _ in $(seq 60); do
		[ "$(docker exec owt-wal-prod cat /proc/1/comm)" = postgres ] && prod -c 'SELECT 1' >/dev/null 2>&1 && return
		sleep 1
	done
	docker logs --tail 30 owt-wal-prod >&2
	die "the throwaway production did not start"
}
STREAM=
stream_on() { # systemd's part
	(while :; do "$WAL" stream || true; sleep 1; done) >>"$WORK/stream.log" 2>&1 &
	STREAM=$!
}
stream_off() {
	[ -n "$STREAM" ] || return 0
	kill "$STREAM" 2>/dev/null || true
	wait "$STREAM" 2>/dev/null || true
	STREAM=
	pkill -TERM -f "$WAL stream" || true
	while pgrep -f "$WAL stream" >/dev/null; do sleep 0.2; done
	docker rm -fv owt-wal >/dev/null 2>&1 || true
}
trap cleanup EXIT
restores() { grep -c "^owt_wal_restore_last_success" "$WORK/pushed" || true; }
proven() { # number of checks that must have passed
	for _ in $(seq 180); do
		[ "$(restores)" -ge "$1" ] && return
		sleep 1
	done
	die "no base with a proven restore"
}
restored() { docker exec owt-wal-restore psql -U system -d postgres -XAtqc "$1"; }
streams() { find "$WORK/wal" -mindepth 1 -maxdepth 1 -name '2*' | wc -l; }

say "production with the runbook's role, rules, limit and slot"
mkdir "$WORK/data"
prod_up "$WORK/data"
prod -c "CREATE ROLE wal_stream LOGIN REPLICATION PASSWORD 'rehearsal'" \
	-c "ALTER SYSTEM SET max_slot_wal_keep_size = '64MB'" -c "ALTER SYSTEM SET max_wal_size = '64MB'" \
	-c "CREATE TABLE t (id bigserial, at timestamptz DEFAULT clock_timestamp())"
# Over the socket, so `local`; the runbook has the same two lines with `host`.
docker exec owt-wal-prod sed -i \
	-e '1i local replication wal_stream scram-sha-256' -e '1i local all wal_stream reject' /data/pg_hba.conf
prod -c "SELECT pg_reload_conf()" -c "SELECT pg_create_physical_replication_slot('wal_home', true)" >/dev/null
sleep 1
! docker exec -e PGPASSWORD=rehearsal owt-wal-prod psql -U wal_stream -d postgres -c 'SELECT 1' >/dev/null 2>&1 ||
	die "the replication role can open a normal session"

say "the first stream takes and proves a base by itself"
stream_on
proven 1

say "rows, a moment to return to, more rows, kill -9, the data directory is gone"
prod -c "INSERT INTO t SELECT FROM generate_series(1, 1000)"
sleep 2
moment=$(prod -c "SELECT now() AT TIME ZONE 'UTC'")
wanted=$(prod -c "SELECT max(id) FROM t")
sleep 2
for _ in $(seq 50); do last=$(prod -c "INSERT INTO t DEFAULT VALUES RETURNING id"); done
sleep 1
docker kill -s KILL owt-wal-prod >/dev/null
docker rm -fv owt-wal-prod >/dev/null
rm -rf "$WORK/data"
stream_off
partial=$(find "$WORK/wal" -name '*.partial' | wc -l)
[ "$partial" = 1 ] || die "the last rows are not in a .partial segment: this proves less than it should"

"$WAL" restore "$WORK/moment" "$moment"
[ "$(restored 'SELECT max(id) FROM t')" = "$wanted" ] || die "the moment $moment: not $wanted"
docker rm -fv owt-wal-restore >/dev/null
"$WAL" restore "$WORK/restored"
[ "$(restored 'SELECT max(id) FROM t')" = "$last" ] || die "the last committed row $last is lost"
docker stop -t 120 owt-wal-restore >/dev/null
docker rm -v owt-wal-restore >/dev/null
say "row $wanted at the moment, row $last at the end"

say "production starts on the restored directory: no slot, so the stream refuses and says why"
prod_up "$WORK/restored"
stream_on
sleep 10
grep -q 'production has no slot' "$WORK/stream.log" || die "the missing slot was not reported"
prod -c "SELECT pg_create_physical_replication_slot('wal_home', true)" >/dev/null
proven 2
[ "$(streams)" -ge 2 ] || die "the restored server continued the old stream"

say "the monitoring host is away until the slot is lost"
stream_off
for _ in $(seq 20); do
	prod -c "INSERT INTO t SELECT FROM generate_series(1, 200000)" -c "SELECT pg_switch_wal()" -c CHECKPOINT >/dev/null
	[ "$(prod -c "SELECT wal_status FROM pg_replication_slots")" != lost ] || break
done
[ "$(prod -c "SELECT wal_status FROM pg_replication_slots")" = lost ] || die "the slot did not get lost"
stream_on
proven 3
grep -q 'the slot was lost, starting over' "$WORK/stream.log" || die "the lost slot was not reported"
[ "$(prod -c "SELECT wal_status <> 'lost' AND active FROM pg_replication_slots")" = t ] || die "the new slot is not in use"
say "PASSED"
