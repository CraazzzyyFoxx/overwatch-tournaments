#!/bin/bash
# The database's WAL on the monitoring host seconds after production writes it, and a base backup every night: a restore
# to the last change before a crash, or to any moment of the last week. Runbook: docs/backup-rustfs.md, "WAL stream".
#
#   wal.sh stream                  the service owt-wal: ssh tunnel and pg_receivewal. Ends when either does, systemd restarts it
#   wal.sh check                   restores the newest base with all WAL since into a throwaway, then prunes
#   wal.sh base                    takes a base backup
#   wal.sh restore <dir> [<UTC>]   builds a data directory: the last received change, or that moment
#
# Crontab here, UTC, at the end of the mirror's line so that it never restores next to restore-check.sh:
#   ...; <checkout>/ops/backup/wal.sh check >> <log> 2>&1; <checkout>/ops/backup/wal.sh base >> <log> 2>&1
# On top of what mirror.sh reads, ops/backup/mirror.env has WAL_DIR and WAL_PASSWORD; SSH_DIR has the key wal_ed25519.
#
# $WAL_DIR/<started>-<system id>/{wal,base/<finished>}: one directory per unbroken stream, because a base is worth nothing
# past a gap. Prune deletes only after a restore has worked.
set -euo pipefail
shopt -s nullglob
umask 077 # all of it is the database
SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1090
. "${ENVFILE:-$SCRIPT_DIR/mirror.env}"
: "${WAL_DIR:?}" "${WAL_PASSWORD:?}"
export PGPASSWORD=$WAL_PASSWORD
IMAGE=${IMAGE:-postgres:19.0} # production's
SOCKET_DIR=${RUNTIME_DIRECTORY:-/run/owt-wal}
SLOT=wal_home
SUPER=system
KEEP=7 # nights
STAMP=%Y%m%d-%H%M%S

die() { echo "$(date -u +%FT%TZ) STOP: $*" >&2; exit 1; }
[ "$(id -u)" != 0 ] || die "run it as the user of the mirror's crontab: PostgreSQL does not start as root"

# One restore or base at a time; restore-check.sh takes the same lock.
lock() {
	exec 9>"$MIRROR_DIR/.restore.lock"
	flock -n 9 || { echo "waiting for the restore or base that runs now"; flock 9; }
}
# A PostgreSQL tool. Its only way out is the tunnel's socket, and --mount, unlike -v, fails when that is not there.
pg() {
	docker run --rm --init --network none ${NAME:+"--name=$NAME"} --user "$(id -u):$(id -g)" \
		--mount "type=bind,src=$SOCKET_DIR,dst=/run/pg" -v "$WAL_DIR:/wal" \
		-e PGPASSWORD -e PGHOST=/run/pg -e PGUSER=wal_stream --entrypoint "$1" "$IMAGE" "${@:2}"
}
repl() { pg psql "dbname=postgres replication=true" -XAtq -c "$1"; }
push() { # metric, value: straight into this host's Prometheus, for monitoring/prometheus/rules/backup.yml
	printf '# TYPE %s gauge\n%s %s\n' "$1" "$1" "$2" |
		docker exec -i owt-monitoring-prometheus-1 promtool push metrics http://127.0.0.1:9090
}
newest() { # name of the current stream's directory
	local all=("$WAL_DIR"/*/wal)
	[ ${#all[@]} = 0 ] || basename "${all[-1]%/wal}"
}

continues() { # stream directory, timeline and LSN of the slot: does what the slot still holds join what is here?
	local wal=$1/wal n=$((16#${3%/*} * 256 + (16#${3#*/} >> 24))) have
	segment() { printf '%s/%08X%08X%08X' "$wal" "$1" $(($2 / 256)) $(($2 % 256)); }
	have=("$wal"/*)
	[ ${#have[@]} = 0 ] || [ -e "$(segment "$2" "$n")" ] || [ -e "$(segment "$2" "$n").partial" ] ||
		[ -e "$(segment "$2" $((n - 1)))" ]
}

stream() {
	local tunnel receiver system slot lsn timeline current have
	# shellcheck disable=SC2046
	trap 'docker rm -fv owt-wal >/dev/null 2>&1; kill $(jobs -p) 2>/dev/null' EXIT
	trap 'exit 0' TERM INT
	docker rm -fv owt-wal >/dev/null 2>&1 || true
	ssh -F none -NT -i "$SSH_DIR/wal_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 \
		-o UserKnownHostsFile="$SSH_DIR/known_hosts" -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
		-o StreamLocalBindUnlink=yes -o ServerAliveInterval=15 \
		-L "$SOCKET_DIR/.s.PGSQL.5432:172.17.0.1:5432" "owt-wal@$SOURCE_HOST" &
	tunnel=$!
	until [ -S "$SOCKET_DIR/.s.PGSQL.5432" ]; do
		kill -0 "$tunnel" 2>/dev/null || die "no ssh tunnel to production"
		sleep 1
	done

	system=$(repl IDENTIFY_SYSTEM | cut -d'|' -f1)
	[ "$(repl 'SHOW max_slot_wal_keep_size')" != -1 ] ||
		die "max_slot_wal_keep_size is not set on production: with this host offline the slot would fill its disk"
	slot=$(repl "READ_REPLICATION_SLOT $SLOT") # type|LSN|timeline
	case $slot in
	'||') die "production has no slot $SLOT: create it, docs/backup-rustfs.md, \"After a restore or a major upgrade\"" ;;
	'physical||') # no LSN: this host was away for longer than max_slot_wal_keep_size
		echo "the slot was lost, starting over with a new one"
		repl "DROP_REPLICATION_SLOT $SLOT"
		repl "CREATE_REPLICATION_SLOT $SLOT PHYSICAL (RESERVE_WAL)" >/dev/null
		slot=$(repl "READ_REPLICATION_SLOT $SLOT")
		;;
	esac
	IFS='|' read -r _ lsn timeline <<<"$slot"

	current=$(newest)
	# Killed or out of disk while it made the file: pg_receivewal refuses it for ever, and nothing was written there yet.
	[ -z "$current" ] || find "$WAL_DIR/$current/wal" -name '*.partial' ! -size 16777216c -delete
	if [[ $current != *-"$system" ]] || ! continues "$WAL_DIR/$current" "$timeline" "$lsn"; then
		current=$(date -u +$STAMP)-$system
		mkdir -p "$WAL_DIR/$current/wal" "$WAL_DIR/$current/base"
		echo "new stream $current from $lsn"
	fi

	# --synchronous: on this disk, and reported to production, at once and not once per 16 MB, which is an hour of WAL.
	NAME=owt-wal pg pg_receivewal -D "/wal/$current/wal" --slot "$SLOT" --synchronous --no-loop --no-password &
	receiver=$!
	echo "streaming into $current"
	have=("$WAL_DIR/$current"/base/*)
	[ ${#have[@]} -gt 0 ] || ("$SCRIPT_DIR/wal.sh" base && "$SCRIPT_DIR/wal.sh" check) &
	wait -n "$tunnel" "$receiver" || true
	die "the tunnel or pg_receivewal ended"
}

base() {
	local current
	lock
	current=$(newest)
	[ -n "$current" ] || die "no stream yet: journalctl -u owt-wal"
	rm -rf "$WAL_DIR"/*/.new
	# Not under production's owt-db.lock: unlike pg_dump it locks no table, so a migration does not wait for it.
	pg pg_basebackup -D "/wal/$current/.new" -X stream --checkpoint=spread --max-rate=20M --no-password
	pg pg_verifybackup --quiet "/wal/$current/.new"
	# Named by its end: it can only be restored to a later moment.
	mv "$WAL_DIR/$current/.new" "$WAL_DIR/$current/base/$(date -u +$STAMP)"
	push owt_wal_base_last_success_timestamp_seconds "$(date +%s)"
	echo "=== $(date -u +%FT%TZ) base ok, $(du -sh "$WAL_DIR" | cut -f1) in $WAL_DIR"
}

query() { docker exec "$1" psql -U "$SUPER" -d postgres -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
recover() { # base, directory to build, container, moment or ''
	mkdir "$2"
	cp -a "$1/." "$2/"
	touch "$2/recovery.signal"
	# The settings are arguments, so none stay in the directory. The limits keep it from starving the host.
	# .partial is the segment still being written; it may get its final name between the first two attempts.
	docker run -d --name "$3" --network none --user "$(id -u):$(id -g)" --memory 1g --memory-swap 1g --shm-size 256m \
		-v "$2:/data" -v "${1%/base/*}/wal:/wal:ro" --entrypoint postgres "$IMAGE" -D /data \
		-c listen_addresses= -c shared_buffers=256MB -c logging_collector=off -c hot_standby=off \
		-c recovery_target_action=promote -c "recovery_target_time=$4" \
		-c 'restore_command=cp /wal/%f %p 2>/dev/null || cp /wal/%f.partial %p 2>/dev/null || cp /wal/%f %p' >/dev/null
	until docker exec "$3" pg_isready -q -U "$SUPER"; do
		[ "$(docker inspect -f '{{.State.Running}}' "$3")" = true ] ||
			{ docker logs --tail 30 "$3" >&2; die "recovery failed, its log is above"; }
		sleep 1
	done
}

check() {
	local bases tip asked arrived age
	lock
	bases=("$WAL_DIR"/*/base/*)
	[ ${#bases[@]} -gt 0 ] || die "no base yet"
	trap 'docker rm -fv owt-wal-check >/dev/null 2>&1; rm -rf "$WAL_DIR/.check"' EXIT
	docker rm -fv owt-wal-check >/dev/null 2>&1 || true
	rm -rf "$WAL_DIR/.check"
	asked=$(date +%s)
	tip=$(repl IDENTIFY_SYSTEM | cut -d'|' -f3)
	recover "${bases[-1]}" "$WAL_DIR/.check" owt-wal-check ''
	# Recovery stops at the first hole without an error. Production's own position tells whether everything came.
	IFS='|' read -r arrived age <<<"$(query owt-wal-check "SELECT pg_last_wal_replay_lsn() >= '$tip',
		greatest(0, round($asked - extract(epoch FROM pg_last_xact_replay_timestamp())))")"
	[ "$arrived" = t ] || die "recovery stopped before $tip, where production already was: WAL is missing"
	docker exec owt-wal-check pg_dumpall -U "$SUPER" >/dev/null # reads every table
	push owt_wal_restore_last_change_age_seconds "$age"
	push owt_wal_restore_last_success_timestamp_seconds "$(date +%s)"
	echo "=== $(date -u +%FT%TZ) restore ok, the newest change was $age s old"
	prune
}

prune() {
	local bases wal kept extra
	bases=("$WAL_DIR"/*/base/*)
	extra=$((${#bases[@]} - KEEP))
	[ "$extra" -le 0 ] || rm -rf "${bases[@]:0:extra}"
	for wal in "$WAL_DIR"/*/wal; do
		kept=("${wal%/wal}"/base/*)
		if [ ${#kept[@]} -gt 0 ]; then
			pg pg_archivecleanup "/wal/${wal#"$WAL_DIR/"}" \
				"$(sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]*\))$/\1/p' "${kept[0]}/backup_label")"
		elif [ "$wal" != "$WAL_DIR/$(newest)/wal" ]; then
			rm -rf "${wal%/wal}"
		fi
	done
}

restore() {
	local dir=${1:-} moment='' stamp='' bases candidate base=''
	[[ $dir == /* && ! -e $dir ]] || die "usage: $0 restore <absolute path that does not exist yet> [<moment, UTC>]"
	! docker inspect owt-wal-restore >/dev/null 2>&1 || die "an earlier restore is there: docker rm -fv owt-wal-restore"
	if [ -n "${2:-}" ]; then
		moment=$(date -u -d "$2" '+%F %T.%6N+00')
		stamp=$(date -u -d "$2" +$STAMP)
	fi
	lock
	bases=("$WAL_DIR"/*/base/*)
	for candidate in "${bases[@]}"; do
		[[ -n $stamp && ${candidate##*/} > $stamp ]] || base=$candidate
	done
	[ -n "$base" ] || die "no base from before ${moment:-now}. There are: ${bases[*]##*/}"
	echo "base ${base#"$WAL_DIR/"}, up to ${moment:-the last received change}"
	recover "$base" "$dir" owt-wal-restore "$moment"
	echo "restored, the last change is of $(query owt-wal-restore \
		"SELECT coalesce((pg_last_xact_replay_timestamp() AT TIME ZONE 'UTC')::text || ' UTC', 'the base itself')")"
	echo "look:  docker exec -it owt-wal-restore psql -U $SUPER -d <database>"
	echo "then:  docker stop -t 120 owt-wal-restore, and $dir is a data directory to start production on"
}

case ${1:-} in
stream | base | check | restore) "$@" ;;
*) die "usage: $0 stream | base | check | restore <dir> [<moment, UTC>]" ;;
esac
