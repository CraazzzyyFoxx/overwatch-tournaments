#!/bin/bash
# The database's WAL on the monitoring host seconds after production writes it, and a base backup every night: a restore
# to the last change before a crash, or to any moment of the last week. Runbook: docs/backup-rustfs.md, "WAL stream".
#
#   wal.sh stream                  the service owt-wal: ssh tunnel and pg_receivewal. Ends when either does, systemd restarts it
#   wal.sh check                   restores the newest base with all WAL since into a throwaway, then prunes
#   wal.sh base                    takes a base backup
#   wal.sh restore <dir> [<UTC> | <stream>/base/<name>]
#                                  builds a data directory: the last received change, that moment, or the end of that base's stream
#
# Crontab here, UTC, at the end of the mirror's line so that it never restores next to restore-check.sh:
#   ...; <checkout>/ops/backup/wal.sh check >> <log> 2>&1; <checkout>/ops/backup/wal.sh base >> <log> 2>&1
# On top of what mirror.sh reads, ops/backup/mirror.env has WAL_DIR and WAL_PASSWORD; SSH_DIR has the key wal_ed25519.
#
# $WAL_DIR/<started>-<system id>/{identity,confirmed,wal,base/<finished>}: one directory per unbroken stream, because a base
# is worth nothing past a gap; $WAL_DIR/.current names the one being written. Prune deletes only after a restore has worked.
set -euo pipefail
shopt -s nullglob
umask 077 # all of it is the database

die() { echo "$(date -u +%FT%TZ) STOP: $*" >&2; exit 1; }
# `wait -n` with a list of jobs: before 5.1 it returns for any job.
[ $((BASH_VERSINFO[0] * 100 + BASH_VERSINFO[1])) -ge 501 ] || die "needs bash 5.1, this is $BASH_VERSION"
[ "$(id -u)" != 0 ] || die "run it as the user of the mirror's crontab: PostgreSQL does not start as root"

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1090
. "${ENVFILE:-$SCRIPT_DIR/mirror.env}"
: "${WAL_DIR:?}" "${WAL_PASSWORD:?}"
export PGPASSWORD=$WAL_PASSWORD
IMAGE=${IMAGE:-postgres:19.0} # production's
SOCKET_DIR=${RUNTIME_DIRECTORY:-/run/owt-wal}
SLOT=wal_home
SUPER=system
STAMP=%Y%m%d-%H%M%S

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
# Until this has reached Prometheus, the last successes there are an older stream's. Under the lock, so that a check of
# that stream which still runs reports before it and not after.
forget_successes() { # stream
	[ -e "$WAL_DIR/$1/unreported" ] || return 0
	push owt_wal_base_last_success_timestamp_seconds 0 &&
		push owt_wal_restore_last_success_timestamp_seconds 0 && rm "$WAL_DIR/$1/unreported"
}
content() { [ ! -e "$1" ] || cat "$1"; }
current_stream() { content "$WAL_DIR/.current"; }
publish() { # file, content: whole, and on disk before anything depends on it
	echo "$2" >"$1.new"
	sync "$1.new"
	mv -T "$1.new" "$1"
	sync "${1%/*}"
}
forget_stream() {
	rm -f "$WAL_DIR/.current"
	sync "$WAL_DIR"
}
position() { echo $(((16#${1%/*} << 32) + 16#${1#*/})); } # LSN
segment_of() { echo $(($(position "$1") >> 24)); }        # LSN

production() { # sets tip, its WAL position, and identity: a restored server keeps its system id, but not its timeline's history
	local answer system timeline
	answer=$(repl IDENTIFY_SYSTEM)
	IFS='|' read -r system timeline tip _ <<<"$answer"
	identity="$system $timeline"
	if [ "$timeline" != 1 ]; then
		answer=$(repl "TIMELINE_HISTORY $timeline")
		identity+=$'\n'$answer
	fi
}
of_production() { # stream: positions can only be compared within one history
	[ -n "$1" ] && [ "$(content "$WAL_DIR/$1/identity")" = "$identity" ]
}

continues() { # stream directory, timeline and LSN of the slot: does what the slot still holds join what is here?
	local wal=$1/wal n have
	n=$(segment_of "$3")
	segment() { printf '%s/%08X%08X%08X' "$wal" "$1" $(($2 / 256)) $(($2 % 256)); }
	have=("$wal"/* "$1"/base/*)
	[ ${#have[@]} = 0 ] || [ -e "$(segment "$2" "$n")" ] || [ -e "$(segment "$2" "$n").partial" ] ||
		[ -e "$(segment "$2" $((n - 1)))" ]
}

# How far the WAL is safely on this disk: a restore has to get there, and after a disaster production cannot be asked.
# With --synchronous the slot stands where pg_receivewal has flushed. PostgreSQL often sends WAL up to the end of a page,
# in the middle of a record, where no replay ends: those positions are passed over. Any other is the end of a record, and
# one comes soon even when nothing else is written: 15 s after a change at the latest the server logs a snapshot.
keep_position() { # stream directory
	local kept lsn at
	kept=$(content "$1/confirmed")
	kept=$(position "${kept:-0/0}")
	NAME=owt-wal-position pg sh -c "echo 'READ_REPLICATION_SLOT $SLOT \\watch 2' |
		psql 'dbname=postgres replication=true' -XAtq -v ON_ERROR_STOP=1" |
		while IFS='|' read -r _ lsn _; do
			at=$(position "$lsn")
			if [ $((at % 8192)) != 0 ] && [ "$at" -gt "$kept" ]; then
				publish "$1/confirmed" "$lsn"
				kept=$at
			fi
		done
}

stream() {
	local tunnel receiver keeper limit slot lsn timeline current have dropped=$WAL_DIR/.slot-dropped
	# shellcheck disable=SC2046
	trap 'docker rm -fv owt-wal owt-wal-position >/dev/null 2>&1; kill $(jobs -p) 2>/dev/null' EXIT
	trap 'exit 0' TERM INT
	docker rm -fv owt-wal owt-wal-position >/dev/null 2>&1 || true
	ssh -F none -NT -i "$SSH_DIR/wal_ed25519" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 \
		-o UserKnownHostsFile="$SSH_DIR/known_hosts" -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes \
		-o StreamLocalBindUnlink=yes -o ServerAliveInterval=15 \
		-L "$SOCKET_DIR/.s.PGSQL.5432:172.17.0.1:5432" "owt-wal@$SOURCE_HOST" &
	tunnel=$!
	until [ -S "$SOCKET_DIR/.s.PGSQL.5432" ]; do
		kill -0 "$tunnel" 2>/dev/null || die "no ssh tunnel to production"
		sleep 1
	done

	production
	current=$(current_stream)
	# Before the slot is looked at: from here on no restore takes the history production has left for the newest one.
	if [ -n "$current" ] && ! of_production "$current"; then
		echo "production no longer is the database of stream $current"
		forget_stream
		current=''
	fi

	slot=$(repl "READ_REPLICATION_SLOT $SLOT") # type|LSN|timeline
	if [ "$slot" = 'physical||' ]; then # no LSN: this host was away for longer than max_slot_wal_keep_size
		echo "the slot was lost, starting over with a new one"
		publish "$dropped" "$identity"
		repl "DROP_REPLICATION_SLOT $SLOT"
		slot='||'
	fi
	if [ "$slot" = '||' ] && [ "$(content "$dropped")" != "$identity" ]; then
		# Restored to the same moment twice, production looks the same both times: only the missing slot tells.
		forget_stream
		die "production has no slot $SLOT: create it, docs/backup-rustfs.md, \"After a restore or a major upgrade\""
	fi
	limit=$(repl 'SHOW max_slot_wal_keep_size')
	[[ $limit =~ ^[1-9][0-9]*[kMGT]?B$ ]] ||
		die "max_slot_wal_keep_size on production is '$limit', not a size: with this host offline the slot would fill its disk"
	if [ "$slot" = '||' ]; then
		repl "CREATE_REPLICATION_SLOT $SLOT PHYSICAL (RESERVE_WAL)" >/dev/null
		slot=$(repl "READ_REPLICATION_SLOT $SLOT")
	fi
	[[ $slot == physical\|?*\|?* ]] || die "cannot make sense of the slot: $slot"
	rm -f "$dropped"
	IFS='|' read -r _ lsn timeline <<<"$slot"

	# Killed or out of disk while it made the file: pg_receivewal refuses it for ever, and nothing was written there yet.
	[ -z "$current" ] || find "$WAL_DIR/$current/wal" -name '*.partial' ! -size 16777216c -delete
	if [ -z "$current" ] || ! continues "$WAL_DIR/$current" "$timeline" "$lsn"; then
		current=$(date -u +$STAMP)-${identity%% *}
		mkdir "$WAL_DIR/$current" "$WAL_DIR/$current/wal" "$WAL_DIR/$current/base"
		publish "$WAL_DIR/$current/identity" "$identity"
		publish "$WAL_DIR/$current/unreported" "$current"
		publish "$WAL_DIR/.current" "$current"
		echo "new stream $current from $lsn"
	fi

	# --synchronous: on this disk, and reported to production, at once and not once per 16 MB, which is an hour of WAL.
	NAME=owt-wal pg pg_receivewal -D "/wal/$current/wal" --slot "$SLOT" --synchronous --no-loop --no-password &
	receiver=$!
	keep_position "$WAL_DIR/$current" &
	keeper=$!
	echo "streaming into $current"
	have=("$WAL_DIR/$current"/base/*)
	[ ${#have[@]} -gt 0 ] || ("$SCRIPT_DIR/wal.sh" base "$current" && "$SCRIPT_DIR/wal.sh" check) &
	wait -n "$tunnel" "$receiver" "$keeper" || true
	die "the tunnel, pg_receivewal or the reading of its position ended"
}

base() { # [stream]
	local stream
	lock
	push owt_wal_disk_free_bytes $(($(df -B1 --output=avail "$WAL_DIR" | tail -1))) || true # a base is worth more
	stream=${1:-$(current_stream)}
	[ -n "$stream" ] || die "no stream yet: journalctl -u owt-wal"
	forget_successes "$stream" || true
	production
	of_production "$stream" || die "production no longer is the database of stream $stream: journalctl -u owt-wal"
	rm -rf "$WAL_DIR"/*/.new
	# Not under production's owt-db.lock: unlike pg_dump it locks no table, so a migration does not wait for it.
	pg pg_basebackup -D "/wal/$stream/.new" -X stream --checkpoint=spread --max-rate=20M --no-password
	pg pg_verifybackup --quiet "/wal/$stream/.new"
	# Named by its end: it can only be restored to a later moment.
	mv -T "$WAL_DIR/$stream/.new" "$WAL_DIR/$stream/base/$(date -u +$STAMP)"
	forget_successes "$stream"
	push owt_wal_base_last_success_timestamp_seconds "$(date +%s)"
	echo "=== $(date -u +%FT%TZ) base ok, $(du -sh "$WAL_DIR" | cut -f1) in $WAL_DIR"
}

first_segment() { sed -n 's/^START WAL LOCATION: .* (file \([0-9A-F]*\))$/\1/p' "$1/backup_label"; } # base
received() { # base: sets newest, the number of the newest segment of its stream, and absent, the segments missing before it
	local wal=${1%/base/*}/wal start file top='' n found
	start=$(first_segment "$1")
	for file in "$wal"/*; do
		file=${file##*/}
		if [[ $file =~ ^[0-9A-F]{24}(\.partial)?$ && ${file:8:16} > $top ]]; then top=${file:8:16}; fi
	done
	newest=$((16#0${top:0:8} * 256 + 16#0${top:8:8}))
	absent=()
	for ((n = 16#${start:8:8} * 256 + 16#${start:16:8}; n < newest; n++)); do
		printf -v file '%08X%08X' $((n / 256)) $((n % 256))
		found=("$wal"/????????"$file" "$1"/pg_wal/????????"$file") # on any timeline, or in the base itself
		[ ${#found[@]} -gt 0 ] || absent+=("${start:0:8}$file")
	done
}

query() { docker exec "$1" psql -U "$SUPER" -d postgres -XAtq -v ON_ERROR_STOP=1 -c "$2"; }
recover() { # base, directory to build, container, moment or ''
	mkdir "$2"
	cp -a "$1/." "$2/"
	touch "$2/recovery.signal"
	# The settings are arguments, so none stay in the directory. The limits keep it from starving the host.
	# .partial is the segment still being written; it may get its final name between the first two attempts.
	# A moment it cannot reach is a failure of PostgreSQL itself. Without one it stops at the first hole and is content.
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
	local current bases asked answer arrived age kept waited=0
	lock
	current=$(current_stream)
	bases=("$WAL_DIR/$current"/base/*)
	[ -z "$current" ] || forget_successes "$current" || true
	[ -n "$current" ] && [ ${#bases[@]} -gt 0 ] || die "the current stream has no base yet: nothing restores production as it is now"
	trap 'docker rm -fv owt-wal-check >/dev/null 2>&1; rm -rf "$WAL_DIR/.check"' EXIT
	docker rm -fv owt-wal-check >/dev/null 2>&1 || true
	rm -rf "$WAL_DIR/.check"
	asked=$(date +%s)
	production
	of_production "$current" || die "production no longer is the database of stream $current: journalctl -u owt-wal"
	recover "${bases[-1]}" "$WAL_DIR/.check" owt-wal-check ''
	# Production's own position tells whether everything came.
	answer=$(query owt-wal-check "SELECT pg_last_wal_replay_lsn() >= '$tip',
		greatest(0, round($asked - extract(epoch FROM pg_last_xact_replay_timestamp())))")
	IFS='|' read -r arrived age <<<"$answer"
	received "${bases[-1]}"
	[ "$arrived" = t ] || die "recovery stopped before $tip, where production already was. Missing: ${absent[*]:-nothing, so WAL is damaged}"
	# A restore after a disaster relies on it. To the end of a page it need not get, and it may be some seconds late: see
	# keep_position.
	until kept=$(content "$WAL_DIR/$current/confirmed") && [ -n "$kept" ] &&
		{ [ $(($(position "$tip") % 8192)) = 0 ] || [ "$(position "$kept")" -ge "$(position "$tip")" ]; }; do
		[ $((waited += 2)) -le 60 ] ||
			die "the WAL came, but its confirmed position stays at ${kept:-nothing}, production already was at $tip"
		sleep 2
	done
	docker exec owt-wal-check pg_dumpall -U "$SUPER" >/dev/null # reads every table
	[ "$(current_stream)" = "$current" ] || die "production became another database meanwhile: this proves nothing about it"
	prune "${bases[-1]}"
	forget_successes "$current"
	push owt_wal_restore_last_change_age_seconds "$age"
	push owt_wal_restore_last_success_timestamp_seconds "$(date +%s)"
	echo "=== $(date -u +%FT%TZ) restore ok, the newest change was $age s old"
}

prune() { # the base that was just restored: it stays, whatever a wrong clock has named it
	local cutoff base expired extra i dir bases
	cutoff=$(date -u -d '7 days ago' +$STAMP)
	mapfile -t expired < <(for base in "$WAL_DIR"/*/base/*; do
		[[ ! ${base##*/} < $cutoff || $base == "$1" ]] || echo "${base##*/} $base"
	done | sort | cut -d' ' -f2-)
	# The newest of them stays: the days up to the next base start from it. Two a night, so a wrong clock costs no week.
	extra=$((${#expired[@]} - 1))
	for ((i = 0; i < extra && i < 2; i++)); do rm -rf "${expired[i]}"; done
	[ "$extra" -le 2 ] || echo "$((extra - 2)) more bases are over a week old: held back, two go per run. Is the clock right?"
	for dir in "$WAL_DIR"/*/wal; do
		dir=${dir%/wal}
		bases=("$dir"/base/*)
		if [ ${#bases[@]} -gt 0 ]; then
			# From where the earliest of its bases starts, whatever their names say.
			pg pg_archivecleanup "/wal/${dir##*/}/wal" \
				"$(for base in "${bases[@]}"; do first_segment "$base"; done | sort -k1.9 | head -1)"
		elif [[ ${dir##*/} < $cutoff && ${dir##*/} != "$(current_stream)" ]]; then
			rm -rf "$dir"
		fi
	done
}

restore() {
	local dir=${1:-} want=${2:-} moment='' stamp='' current all bases candidate base='' answer lsn at kept
	[[ $dir == /* && ! -e $dir ]] ||
		die "usage: $0 restore <absolute path that does not exist yet> [<moment, UTC> | <stream>/base/<name>]"
	! docker inspect owt-wal-restore >/dev/null 2>&1 || die "an earlier restore is there: docker rm -fv owt-wal-restore"
	lock
	all=("$WAL_DIR"/*/base/*)
	if [[ $want == */base/* ]]; then
		base=$WAL_DIR/${want%/}
		[ -e "$base/backup_label" ] || base=''
	elif [ -n "$want" ]; then
		moment=$(date -u -d "$want" '+%F %T.%6N+00')
		stamp=$(date -u -d "$want" +$STAMP)
		for candidate in "${all[@]}"; do
			if [[ ! ${candidate##*/} > $stamp && ${candidate##*/} > ${base##*/} ]]; then base=$candidate; fi
		done
	else
		current=$(current_stream)
		bases=("$WAL_DIR/$current"/base/*)
		# An older stream may hold changes that production was rolled back from, so it is never taken unasked.
		[ -z "$current" ] || [ ${#bases[@]} = 0 ] || base=${bases[-1]}
	fi
	[ -n "$base" ] || die "no base for ${want:-the current stream, ${current:-which does not exist}}. Name a moment, or one of:
$(printf '  %s\n' "${all[@]#"$WAL_DIR/"}")"
	echo "base ${base#"$WAL_DIR/"}, up to ${moment:-the last received change}"
	received "$base"
	[ ${#absent[@]} = 0 ] || echo "WAL is missing here: ${absent[*]}"
	kept=$(content "${base%/base/*}/confirmed")
	recover "$base" "$dir" owt-wal-restore "$moment"
	answer=$(query owt-wal-restore "SELECT pg_last_wal_replay_lsn(),
		coalesce((pg_last_xact_replay_timestamp() AT TIME ZONE 'UTC')::text || ' UTC', 'the base itself')")
	IFS='|' read -r lsn at <<<"$answer"
	# PostgreSQL cannot tell a damaged end from the end: the confirmed position does. For what came in the seconds after it
	# there are the segments. One less is no sign: a crash may leave the record that crosses into the newest one unfinished.
	[ -n "$moment" ] || { [ -n "$kept" ] && [ "$(position "$lsn")" -ge "$(position "$kept")" ] &&
		[ ${#absent[@]} = 0 ] && [ $((newest - $(segment_of "$lsn"))) -le 1 ]; } ||
		die "NOT COMPLETE. WAL was received up to ${kept:-an unknown position} at least, but replay ended at $lsn; missing: ${absent[*]:-no segment before the newest, so WAL is damaged or its end is gone}
owt-wal-restore runs with the last state before that, the last change is of $at. Nothing newer can be restored from this base"
	echo "restored, the last change is of $at"
	echo "look:  docker exec -it owt-wal-restore psql -U $SUPER -d <database>"
	echo "then:  docker stop -t 120 owt-wal-restore, and $dir is a data directory to start production on"
}

case ${1:-} in
stream | base | check | restore) "$@" ;;
*) die "usage: $0 stream | base | check | restore <dir> [<moment, UTC> | <stream>/base/<name>]" ;;
esac
