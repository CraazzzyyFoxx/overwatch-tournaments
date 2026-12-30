#!/bin/bash
# Proves ops/backup/wal.sh against a throwaway production: the last committed row survives a server killed in the middle of
# a write and a deleted data directory, a chosen moment is met, a hole in the WAL, an end that is damaged or gone and a
# history that production has left are refused, a lost slot heals even after a crash half-way, and a week of bases stays.
# A few minutes, on Linux with Docker, not as root.
# Never on the monitoring host itself: it uses the same container names. Only ssh, systemd and Prometheus are replaced.
set -euo pipefail
WAL=$(cd "$(dirname "$0")" && pwd)/wal.sh
IMAGE=${IMAGE:-postgres:19.0}
export IMAGE
WORK=$(mktemp -d)
for name in owt-wal owt-wal-position owt-wal-check owt-wal-restore owt-wal-prod; do
	! docker inspect "$name" >/dev/null 2>&1 || { echo "container $name exists here: not a host to rehearse on" >&2; exit 1; }
done
cleanup() {
	stream_off
	docker rm -fv owt-wal owt-wal-position owt-wal-check owt-wal-restore owt-wal-prod >/dev/null 2>&1 || true
	rm -rf "$WORK"
}
die() { echo "FAILED: $*" >&2; tail -n 40 "$WORK/stream.log" >&2 || true; exit 1; }
say() { echo "=== $*"; }

PASSWORD=$(openssl rand -hex 16)
mkdir "$WORK"/{bin,run,ssh,mirror,wal}
: >"$WORK/pushed"
REAL_DOCKER=$(command -v docker)
# The tunnel: production's socket is already where it would end.
printf '#!/bin/sh\nexec sleep infinity\n' >"$WORK/bin/ssh"
cat >"$WORK/bin/docker" <<SHIM
#!/bin/sh
case "\$*" in
*owt-monitoring-prometheus-1*) [ ! -e "$WORK/no-prometheus" ] || exit 1; exec cat >>"$WORK/pushed" ;;
*pg_basebackup*) [ ! -e "$WORK/no-base" ] || exit 1 ;;
*pg_verifybackup*) rm -f "$WORK/no-prometheus" ;;
*"--name owt-wal-check "*) ! rm "$WORK/no-check" 2>/dev/null || exit 1 ;;
*CREATE_REPLICATION_SLOT*) ! rm "$WORK/crash" 2>/dev/null || exit 1 ;;
esac
exec "$REAL_DOCKER" "\$@"
SHIM
chmod +x "$WORK"/bin/*
cat >"$WORK/env" <<ENV
MIRROR_DIR=$WORK/mirror
WAL_DIR=$WORK/wal
SSH_DIR=$WORK/ssh
SOURCE_HOST=nowhere
WAL_PASSWORD=$PASSWORD
ENV
export PATH="$WORK/bin:$PATH" ENVFILE="$WORK/env" RUNTIME_DIRECTORY="$WORK/run"

prod() { docker exec owt-wal-prod psql -U system -d postgres -XAtq -v ON_ERROR_STOP=1 "$@"; }
prod_up() { # data directory
	docker run -d --name owt-wal-prod --network none --user "$(id -u):$(id -g)" -v /etc/passwd:/etc/passwd:ro \
		-v "$1:/data" -v "$WORK/run:/var/run/postgresql" -e PGDATA=/data -e POSTGRES_USER=system \
		-e POSTGRES_HOST_AUTH_METHOD=trust "$IMAGE" -c checkpoint_timeout=30s -c autovacuum=off >/dev/null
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
	: >"$WORK/stream.log"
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
	docker rm -fv owt-wal owt-wal-position >/dev/null 2>&1 || true
}
trap cleanup EXIT
restores() { grep -c "^owt_wal_restore_last_success.* [1-9]" "$WORK/pushed" || true; }
never() { # base or restore: what Prometheus knows last is that this stream has had none
	[[ $(grep "^owt_wal_$1_last_success" "$WORK/pushed" | tail -1) == *' 0' ]]
}
proven() { # number of checks that must have passed
	for _ in $(seq 180); do
		[ "$(restores)" -ge "$1" ] && return
		sleep 1
	done
	die "no base with a proven restore"
}
logged() { # pattern
	for _ in $(seq 60); do
		! grep -q "$1" "$WORK/stream.log" || return 0
		sleep 1
	done
	die "the stream did not say: $1"
}
position() { prod -c "INSERT INTO t DEFAULT VALUES" -c "SELECT pg_current_wal_lsn() - '0/0'"; }
confirmed() { # position: the stream has to note that the WAL up to there is safe
	local lsn
	for _ in $(seq 60); do
		lsn=$(cat "$WORK/wal/$(cat "$WORK/wal/.current")/confirmed" 2>/dev/null || echo 0/0)
		[ $(((16#${lsn%/*} << 32) + 16#${lsn#*/})) -lt "$1" ] || return 0
		sleep 1
	done
	die "the confirmed position stays at $lsn, before $1"
}
damage() { # stream, position in its newest segment
	dd if=/dev/zero of="$(echo "$WORK/wal/$1/wal/"*.partial)" bs=1 count=8192 seek=$(($2 % 16777216)) conv=notrunc status=none
}
refused() { # pattern, command: it has to fail, and for that reason
	local pattern=$1
	shift
	! "$@" >"$WORK/refusal" 2>&1 || die "went through: $*"
	grep -q "$pattern" "$WORK/refusal" || { cat "$WORK/refusal" >&2; die "refused, but not with '$pattern': $*"; }
}
restored() { docker exec owt-wal-restore psql -U system -d postgres -XAtqc "$1"; }
streams() { find "$WORK/wal" -mindepth 1 -maxdepth 1 -name '2*' | wc -l; }

say "production with the runbook's role, rules, limit and slot"
mkdir "$WORK/data"
prod_up "$WORK/data"
prod -c "CREATE ROLE wal_stream LOGIN REPLICATION PASSWORD '$PASSWORD'" \
	-c "ALTER SYSTEM SET max_slot_wal_keep_size = '64MB'" -c "ALTER SYSTEM SET max_wal_size = '64MB'" \
	-c "CREATE TABLE t (id bigserial, at timestamptz DEFAULT clock_timestamp())"
# Over the socket, so `local`; the runbook has the same two lines with `host`.
docker exec owt-wal-prod sed -i \
	-e '1i local replication wal_stream scram-sha-256' -e '1i local all wal_stream reject' /data/pg_hba.conf
prod -c "SELECT pg_reload_conf()" -c "SELECT pg_create_physical_replication_slot('wal_home', true)" >/dev/null
sleep 1
! docker exec -e PGPASSWORD="$PASSWORD" owt-wal-prod psql -U wal_stream -d postgres -c 'SELECT 1' >/dev/null 2>&1 ||
	die "the replication role can open a normal session"

say "the first stream takes and proves a base by itself"
stream_on
proven 1

say "rows, a moment to return to, more rows, kill -9, the data directory is gone"
prod -c "SELECT pg_switch_wal()" -c "INSERT INTO t SELECT FROM generate_series(1, 1000)" >/dev/null
sleep 2
moment=$(prod -c "SELECT now() AT TIME ZONE 'UTC'")
wanted=$(prod -c "SELECT max(id) FROM t")
sleep 2
middle=$(prod -c "INSERT INTO t DEFAULT VALUES" -c "SELECT pg_walfile_name(pg_current_wal_lsn())")
prod -c "SELECT pg_switch_wal()" >/dev/null
for _ in $(seq 50); do prod -c "INSERT INTO t DEFAULT VALUES"; done
end=$(position)
last=$(prod -c "SELECT max(id) FROM t")
confirmed "$end"
# The server dies when only the full pages of a long record are flushed: the WAL ends inside it, and that is no damage.
# These two would flush the rest of it.
docker exec owt-wal-prod bash -c "kill -STOP $(prod -c "SELECT string_agg(pid::text, ' ') FROM pg_stat_activity
	WHERE backend_type IN ('background writer', 'checkpointer')")"
prod -c BEGIN -c "SELECT pg_logical_emit_message(false, 'cut', repeat('x', 100000))" -c "SELECT pg_sleep(60)" >/dev/null 2>&1 &
for _ in $(seq 40); do # the WAL writer may sleep for 5 s
	[ "$(prod -c "SELECT restart_lsn - '0/0' FROM pg_replication_slots")" -le $((end + 8192)) ] || break
	sleep 0.5
done
docker kill -s KILL owt-wal-prod >/dev/null
docker rm -fv owt-wal-prod >/dev/null
rm -rf "$WORK/data"
stream_off
partial=$(find "$WORK/wal" -name '*.partial' | wc -l)
[ "$partial" = 1 ] || die "the last rows are not in a .partial segment: this proves less than it should"

"$WAL" restore "$WORK/moment" "$moment"
[ "$(restored 'SELECT max(id) FROM t')" = "$wanted" ] || die "the moment $moment: not $wanted"
docker stop -t 120 owt-wal-restore >/dev/null
docker rm -v owt-wal-restore >/dev/null
"$WAL" restore "$WORK/restored"
[ "$(restored 'SELECT max(id) FROM t')" = "$last" ] || die "the last committed row $last is lost"
replayed=$(restored "SELECT pg_last_wal_replay_lsn() - '0/0'")
docker rm -fv owt-wal-restore >/dev/null
received=$({ cmp -l "$(find "$WORK/wal" -name '*.partial')" /dev/zero 2>/dev/null || true; } | tail -1 | awk '{ print $1 }')
unfinished=$((received - replayed % 16777216))
[ "$unfinished" -gt 8192 ] || die "the WAL does not end inside a record: this proves less than it should"
say "row $wanted at the moment, row $last at the end, $unfinished bytes of an unfinished record after it"

say "a segment from the middle is gone: PostgreSQL is content with less, the restore must not be"
old=$(cat "$WORK/wal/.current")
mv "$WORK/wal/$old/wal/$middle" "$WORK/middle"
refused "NOT COMPLETE.*missing: $middle" "$WAL" restore "$WORK/hole"
[ "$(restored "SELECT coalesce(max(id), 0) < $last FROM t")" = t ] || die "the hole was not one"
docker rm -fv owt-wal-restore >/dev/null
mv "$WORK/middle" "$WORK/wal/$old/wal/$middle"

say "only the end of the last committed row is damaged, then the newest segment is gone: for PostgreSQL both are the end"
newest=$(echo "$WORK/wal/$old/wal/"*.partial)
cp -p "$newest" "$WORK/newest"
damage "$old" $((end - 16))
refused 'NOT COMPLETE.*damaged or its end is gone' "$WAL" restore "$WORK/damaged"
[ "$(restored "SELECT max(id) < $last FROM t")" = t ] || die "the end was not damaged"
docker rm -fv owt-wal-restore >/dev/null
rm "$newest"
refused 'NOT COMPLETE.*damaged or its end is gone' "$WAL" restore "$WORK/gone"
docker rm -fv owt-wal-restore >/dev/null
mv "$WORK/newest" "$newest"

say "production goes back to the moment. No slot, so the stream refuses and says why"
prod_up "$WORK/moment"
touch "$WORK/no-base"
stream_on
logged 'production has no slot'
refused 'no base for the current stream' "$WAL" restore "$WORK/discarded"

say "the first new base fails: what production was rolled back from proves nothing and comes back only when named"
prod -c "SELECT pg_create_physical_replication_slot('wal_home', true)" >/dev/null
logged 'streaming into'
refused 'the current stream has no base' "$WAL" check
refused 'no base for the current stream' "$WAL" restore "$WORK/discarded"
old_bases=("$WORK/wal/$old"/base/*)
"$WAL" restore "$WORK/discarded" "${old_bases[0]#"$WORK/wal/"}"
[ "$(restored 'SELECT max(id) FROM t')" = "$last" ] || die "the named base did not bring back row $last"
docker rm -fv owt-wal-restore >/dev/null
never base && never restore || die "a success of the stream before passes for the new one's"
stream_off
rm "$WORK/no-base"
stream_on
proven 2

say "the slot is gone and production looks the same, as after a second restore to one moment: a new stream all the same"
before=$(cat "$WORK/wal/.current")
stream_off
prod -c "SELECT pg_drop_replication_slot('wal_home')" -c "ALTER SYSTEM RESET max_slot_wal_keep_size" \
	-c "SELECT pg_reload_conf()" >/dev/null
stream_on
logged 'production has no slot'
refused 'no base for the current stream' "$WAL" restore "$WORK/discarded-too"
prod -c "SELECT pg_create_physical_replication_slot('wal_home', true)" >/dev/null
logged 'max_slot_wal_keep_size on production is'

say "Prometheus is away until the new stream's first base is there, and the first check fails: no older success stays"
touch "$WORK/no-prometheus" "$WORK/no-check"
prod -c "ALTER SYSTEM SET max_slot_wal_keep_size = '64MB'" -c "SELECT pg_reload_conf()" >/dev/null
logged 'base ok'
for _ in $(seq 60); do [ -e "$WORK/no-check" ] || break; sleep 1; done
[ ! -e "$WORK/no-check" ] || die "there was no check to fail"
! never base || die "the new base was not reported"
never restore || die "a restore of the stream before passes for the new one's"
"$WAL" check
proven 3
[ "$(cat "$WORK/wal/.current")" != "$before" ] || die "the new slot continued the old stream"

say "a segment ends right after a commit, and then nothing is written: the confirmed position still gets past it"
confirmed "$(prod -c "INSERT INTO t DEFAULT VALUES" -c "SELECT pg_switch_wal() - '0/0'")"

say "the end is damaged while production is ahead of it: the check fails"
early=$(position)
prod -c "INSERT INTO t SELECT FROM generate_series(1, 1000)"
confirmed "$(position)"
damage "$(cat "$WORK/wal/.current")" "$early"
refused 'recovery stopped before' "$WAL" check
[ "$(streams)" -ge 2 ] || die "the restored server continued the old stream"

say "the monitoring host is away until the slot is lost, and dies between dropping it and making a new one"
stream_off
for _ in $(seq 20); do
	prod -c "INSERT INTO t SELECT FROM generate_series(1, 200000)" -c "SELECT pg_switch_wal()" -c CHECKPOINT >/dev/null
	[ "$(prod -c "SELECT wal_status FROM pg_replication_slots")" != lost ] || break
done
[ "$(prod -c "SELECT wal_status FROM pg_replication_slots")" = lost ] || die "the slot did not get lost"
touch "$WORK/crash"
stream_on
proven 4
grep -q 'the slot was lost, starting over' "$WORK/stream.log" || die "the lost slot was not reported"
[ ! -e "$WORK/crash" ] || die "there was no crash between drop and create"
[ "$(prod -c "SELECT wal_status <> 'lost' AND active FROM pg_replication_slots")" = t ] || die "the new slot is not in use"

say "after a clock that ran backwards the only base has an older name than one of an old stream: it stays"
stream=$WORK/wal/$(cat "$WORK/wal/.current")
bases=$stream/base
only=("$bases"/*)
[ ${#only[@]} = 1 ] || die "not one base: ${only[*]##*/}"
abandoned=$WORK/wal/$(date -u -d '12 days ago' +%Y%m%d-%H%M%S)-1
misnamed=$bases/$(date -u -d '20 days ago' +%Y%m%d-%H%M%S)
(
	flock 8
	mkdir -p "$abandoned"/{wal,base}
	cp -a "${only[0]}" "$abandoned/base/$(date -u -d '10 days ago' +%Y%m%d-%H%M%S)"
	mv "${only[0]}" "$misnamed"
) 8>"$WORK/mirror/.restore.lock"
"$WAL" check
[ -e "$misnamed" ] || die "the base that was just restored is deleted"
mv "$misnamed" "${only[0]}"
rm -rf "$abandoned"

say "many bases in one day do not push out the one that a week ago starts from, and little is deleted at once"
prod -c "SELECT pg_switch_wal()" -c "INSERT INTO t DEFAULT VALUES" >/dev/null
later=$(prod -c "SELECT pg_walfile_name(pg_current_wal_lsn())")
(
	flock 8
	newest=("$bases"/*)
	for ago in '20 days' '19 days' '18 days' '10 days' {1..8}' hours'; do
		cp -a "${newest[0]}" "$bases/$(date -u -d "$ago ago" +%Y%m%d-%H%M%S)"
	done
	# As after a clock that ran backwards: the oldest name, but it starts later than the others.
	sed -i "s/(file [0-9A-F]*)/(file $later)/" "$bases/$(date -u -d '10 days ago' +%Y%m%d)"-*/backup_label
) 8>"$WORK/mirror/.restore.lock"
first=$(sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]*\))$/\1/p' "$(printf '%s\n' "$bases"/* | tail -1)/backup_label")
[ "$first" != "$later" ] || die "the bases do not start in different segments: this proves less than it should"
young=$WORK/wal/$(date -u -d '1 hour ago' +%Y%m%d-%H%M%S)-1 old=$WORK/wal/$(date -u -d '9 days ago' +%Y%m%d-%H%M%S)-1
mkdir -p "$young"/{wal,base} "$old"/{wal,base}
"$WAL" check | tee "$WORK/output"
kept=("$bases"/*)
[ ${#kept[@]} = 11 ] || die "not two bases deleted: ${kept[*]##*/}"
grep -q '^1 more bases' "$WORK/output" || die "it does not say that it held one back"
[ -d "$young" ] && [ ! -e "$old" ] || die "of the streams without a base only the one over a week old should go"
"$WAL" check
kept=("$bases"/*)
[ ${#kept[@]} = 10 ] || die "not the week's nine bases and one before it: ${kept[*]##*/}"
[[ ${kept[0]##*/} == "$(date -u -d '10 days ago' +%Y%m%d)"-* ]] || die "the wrong old base stayed: ${kept[0]##*/}"
[ -e "$stream/wal/$first" ] || die "WAL that the newest base needs was deleted"
say "PASSED"
