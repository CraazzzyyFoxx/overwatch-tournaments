#!/bin/bash
# PostgreSQL 18 -> 19.0 for a Compose project with a `postgres` service on ./pg_data and a pgBouncer in front of it.
#
#   upgrade-19.sh prepare    no downtime: pg_upgrade --check against the running server, a copy of its directory
#   upgrade-19.sh cutover    pause pgBouncer, stop 18, bring the copy up to date, turn it into 19, start, verify, resume;
#                            ./pg_data itself is never opened by pg_upgrade, and any failure starts 18 on it again
#   upgrade-19.sh rollback   after writes on 19: pause, dump 19, restore on the old 18 cluster, verify, resume; any failure
#                            keeps 19
#
# Run cutover and rollback detached: setsid nohup bash upgrade-19.sh cutover </dev/null >cutover.log 2>&1 &
set -uo pipefail
trap '' HUP INT TERM PIPE # half a cutover is the worst place to stop
DIR=${DIR:-/root/postgres} DB=${DB:-db_postgres} POOL=${POOL:-db_pgbouncer} NAME=${NAME:-anak_v5}
NET=${NET:-postgres_pg_network} FROM=${FROM:-18.7} JOBS=${JOBS:-4} SUPER=system
IMG18=postgres:$FROM IMG19=postgres:19.0 UPG=${UPG:-tianon/postgres-upgrade:18-to-19} UP=pg19_upgrade BACK=pg18_back
OLD=$DIR/pg_data NEW=$DIR/pg_data_19 COPY=$DIR/pg_data_18copy YML=$DIR/docker-compose.yml YML18=$DIR/docker-compose.yml.pg18 YML19=$DIR/docker-compose.yml.pg19
held='' READY=$DIR/.pg19-prepared V18=$(printf '%d%04d' "${FROM%.*}" "${FROM#*.}") V19=190000

[ "${BASH_VERSINFO[0]}" -ge 5 ] || { echo "needs bash 5"; exit 1; }
exec 9> "$DIR/.pg19-lock" && flock -n 9 || { echo "another run holds $DIR/.pg19-lock"; exit 1; }

now() { date +%s.%N; }
since() { echo "$(now) - $1" | bc | sed 's/^\./0./' | cut -c1-5; }
say() { echo "[$(date -u +%T)] $*"; }
die() { say "STOP: $*"; exit 1; }
sql() { docker exec "$1" psql -U $SUPER -d "$2" -XAtq -v ON_ERROR_STOP=1 -c "$3"; }
files() { docker run --rm -v "$DIR:/d" --entrypoint "$1" $IMG19 "${@:2}"; } # as root on $DIR, whoever runs the script
compose() { files cp "/d/$(basename "$1")" /d/docker-compose.yml; } # the file belongs to root on the dev server
ready() { # a server that dies at start is not worth waiting for
  for _ in $(seq 400); do
    docker exec "$1" pg_isready -h 127.0.0.1 -U $SUPER -d postgres -q 2>/dev/null && return 0
    case $(docker inspect -f '{{.State.Status}}' "$1") in exited | restarting | dead) return 1 ;; esac
    sleep 0.1
  done
  return 1
}
service() { (cd "$DIR" && docker compose up -d --no-deps --timeout 120 postgres 2>&1 | tail -1); }
serves() { # version directory: the container that answers is the one we mean
  [ "$(sql "$DB" postgres 'show server_version_num')" = "$1" ] &&
    [ "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Source}}{{end}}{{end}}' "$DB")" = "$2" ]
}
pool_id() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$POOL"; }
paused() { [ -n "$held" ] && [ "$(pool_id)" = "$held" ]; } # a restarted pgBouncer forgets the pause and lets clients write
stopped() { local r; r=$(docker ps -q --filter "name=^/$1\$") && [ -z "$r" ]; }
clean() { docker run --rm --user postgres -v "$OLD:/old:ro" --entrypoint pg_controldata "$IMG18" /old | grep -c 'cluster state: *shut down$' >/dev/null; }
upgrade() { # old directory, extra docker flags -- pg_upgrade flags
  local old=$1 flags=(); shift; while [ "$1" != -- ]; do flags+=("$1"); shift; done; shift
  # --init: as PID 1 pg_upgrade reaps strangers and loses count of its own --jobs
  timeout --kill-after=10 600 docker run --rm --name $UP --init --user postgres -w /tmp --shm-size 256m "${flags[@]}" -v "$DIR:/d" --entrypoint bash "$UPG" -c \
    's=/run/postgresql/.s.PGSQL.5432; [ -S /proc/1/root$s ] && ln -s /proc/1/root$s $s  # the running server, for --check
     exec /usr/lib/postgresql/19/bin/pg_upgrade -b /usr/lib/postgresql/18/bin -B /usr/lib/postgresql/19/bin -D /d/pg_data_19 -U system -d "$@"' _ "/d/$(basename "$old")" "$@"
}
catch_up() { # epoch: the copy becomes equal to the directory of the stopped server
  # A file not written since the copy began was copied whole. Every other one is copied again, whatever its size and time.
  docker run --rm -v "$DIR:/d" -e LC_ALL=C --entrypoint bash $IMG19 -euo pipefail -c '
    cd /d/pg_data; find . ! -type d -print0 | sort -z > /tmp/want; (cd /d/pg_data_18copy; find . ! -type d -print0 | sort -z) > /tmp/have
    comm -z -23 /tmp/have /tmp/want | (cd /d/pg_data_18copy; xargs -0 -r rm)
    find . -type d -print0 | sort -z > /tmp/wantd; (cd /d/pg_data_18copy; find . -type d -print0 | sort -z) > /tmp/haved
    comm -z -23 /tmp/haved /tmp/wantd | sort -zr | (cd /d/pg_data_18copy; xargs -0 -r rmdir)
    comm -z -13 /tmp/haved /tmp/wantd | (cd /d/pg_data_18copy; xargs -0 -r install -d -o postgres -g postgres -m 700)
    { find . ! -type d -newermt "@$1" -print0; comm -z -13 /tmp/have /tmp/want; } | sort -zu > /tmp/again
    xargs -0 -r cp -a --parents -t /d/pg_data_18copy < /tmp/again
    list() { (cd "$1"; find . -type d -printf "%P %y %m %U\n" -o -printf "%P %y %s %m %U %T@\n" | sort); }
    list /d/pg_data > /tmp/a; list /d/pg_data_18copy > /tmp/b; cmp /tmp/a /tmp/b
    echo "$(tr -cd "\0" < /tmp/again | wc -c) of $(wc -l < /tmp/a) files copied again, $(xargs -0 -r du -cm < /tmp/again | tail -1 | cut -f1) MB"' _ "$1"
}

# What must be the same on both sides. Exact row counts of every table except the frozen stats.fact.
fingerprint() { # container
  sql "$1" "$NAME" "
    select 'rows', c.oid::regclass::text, (xpath('/row/v/text()', query_to_xml(format('select count(*) as v from %s', c.oid::regclass), false, true, '')))[1]::text
      from pg_class c where c.relkind in ('r', 'm') and c.relnamespace::regnamespace::text not in ('pg_catalog', 'information_schema') and c.oid::regclass::text <> 'stats.fact';
    select 'sequence', c.oid::regclass::text, (xpath('/row/v/text()', query_to_xml(format('select last_value || '' '' || is_called as v from %s', c.oid::regclass), false, true, '')))[1]::text
      from pg_class c where c.relkind = 'S';
    select 'constraints', contype, count(*) || ' ' || count(*) filter (where convalidated) from pg_constraint where connamespace::regnamespace::text not in ('pg_catalog', 'information_schema') and contype <> 'n' group by 2;
    select 'indexes', count(*), count(*) filter (where indisvalid) from pg_index i join pg_class c on c.oid = i.indexrelid where c.relnamespace::regnamespace::text not in ('pg_catalog', 'pg_toast', 'information_schema');
    select 'triggers', count(*), count(*) filter (where tgenabled = 'O') from pg_trigger where not tgisinternal;
    select 'functions', count(*), '' from pg_proc where pronamespace::regnamespace::text not in ('pg_catalog', 'information_schema');
    select 'views', count(*), '' from pg_class where relkind = 'v' and relnamespace::regnamespace::text not in ('pg_catalog', 'information_schema');
    select 'materialized', oid::regclass::text, relispopulated::text from pg_class where relkind = 'm';
    select 'extension', extname, '' from pg_extension;
    select 'role', rolname, concat_ws(' ', rolsuper, rolcanlogin, rolcreatedb, rolcreaterole, left(rolpassword, 13)) from pg_authid where rolname !~ '^pg_';" | LC_ALL=C sort
}
fact() { sql "$DB" "$NAME" "select coalesce(pg_relation_size(to_regclass('stats.fact')), 0)"; }

# pgBouncer by signals: its console needs admin_users, and on Moscow that name has no password
pause() {
  held=$(pool_id) || return 1
  local ip; ip=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$POOL") && [ -n "$ip" ] || return 1
  docker kill -s USR1 "$POOL" >/dev/null || return 1
  for _ in $(seq 150); do
    [ "$(sql "$DB" postgres "select count(*) from pg_stat_activity where client_addr = '$ip'")" = 0 ] && return 0; sleep 0.1
  done
  return 1
}
resume() { # and a query through it: a signal that got lost must not look like success
  local pw; pw=$(awk -F'"' -v u=$SUPER '$2 == u { print $4 }' "$DIR/config/userlist.txt")
  docker kill -s USR2 "$POOL" >/dev/null &&
    [ "$(timeout 30 docker exec -e PGPASSWORD="$pw" -e PGCONNECT_TIMEOUT=20 "$DB" psql -h "$POOL" -p 6432 -U $SUPER -d "$NAME" -XAtc 'select 1')" = 1 ]
}

prepare() {
  serves "$V18" "$OLD" || die "$DB does not run $FROM from $OLD"
  grep -q "image: postgres:$FROM\$" "$YML" || die "$YML does not say postgres:$FROM"
  [ ! -e "$READY" ] && ! files test -e /d/pg_data_19 && ! files test -e /d/pg_data_18copy || die "$NEW, $COPY or $READY exists: if they are from a failed attempt and 19 does not run on them, remove all three"
  local need free i; need=$(files du -sm /d/pg_data | cut -f1); free=$(df -Pm "$DIR" | awk 'NR==2 {print $4}')
  [ "$free" -gt $((need * 2)) ] || die "needs $((need * 2)) MB free for the copy and a rollback dump, has $free"
  for i in "$IMG18" $IMG19 "$UPG"; do docker image inspect "$i" >/dev/null 2>&1 || die "image $i is missing"; done
  files install -d -o postgres -g postgres -m 700 /d/pg_data_19 || die "cannot create $NEW"
  docker run --rm --user postgres -v "$NEW:/new" --entrypoint initdb $IMG19 -D /new -U $SUPER --auth=trust --locale=en_US.utf8 --encoding=UTF8 >/dev/null || die "initdb failed"
  files cp -p /d/pg_data/pg_hba.conf /d/pg_data/postgresql.auto.conf /d/pg_data_19/ || die "cannot copy the settings" # not carried by pg_upgrade
  upgrade "$OLD" --pid "container:$DB" --network "container:$DB" -- --check || die "pg_upgrade --check failed"
  # the image, the directory, and no JIT: it is off by default on 19 and slowed most of the measured queries down
  cp -p "$YML" "$YML18" && sed -e "s|image: postgres:$FROM\$|image: $IMG19|" -e 's|\./pg_data:|./pg_data_19:|' -e '/-c jit=on/d' -e '/-c jit_above_cost=/d' "$YML18" > "$YML19" || die "cannot write the Compose files"
  docker compose --project-directory "$DIR" -f "$YML19" config --format json | python3 -c '
import json, sys
s = json.load(sys.stdin)["services"]["postgres"]
data = [v["source"] for v in s["volumes"] if v["target"] == "/var/lib/postgresql/data"]
sys.exit(not (s["image"] == "postgres:19.0" and data == [sys.argv[1]] and "jit" not in " ".join(s["command"])))' "$NEW" || die "the new Compose file is wrong"
  diff "$YML18" "$YML19"
  local from t; from=$(($(date +%s) - 5)); t=$(now)
  # the memory limit keeps this copy from pushing the live database out of the page cache
  docker run --rm --memory 1500m -v "$DIR:/d" -e LC_ALL=C --entrypoint cp $IMG19 -a /d/pg_data /d/pg_data_18copy 2> "$DIR/copy.log" || {
    # a file the server deleted meanwhile is fine, anything else is not
    [ $? = 1 ] && [ -s "$DIR/copy.log" ] && ! grep -v 'No such file or directory' "$DIR/copy.log" || die "the copy failed"
  }
  say "copied $(files du -sm /d/pg_data_18copy | cut -f1) MB in $(since "$t")s"
  echo "$from" > "$READY" || die "cannot mark the preparation"
  say "PREPARED, nothing changed yet: run cutover soon, it copies again what changes meanwhile"
}

back_to_18() {
  local left; say "FAILED: $1"
  if [ "${2:-}" = started ]; then # 19 may have taken connections: a restarted pgBouncer would have let clients write to it
    docker stop -t 60 "$DB" >/dev/null 2>&1; stopped "$DB" || die "19 DOES NOT STOP, pgBouncer is still paused"
    paused || { docker start "$DB" >/dev/null; die "PGBOUNCER RESTARTED DURING THE PAUSE: 19 may hold new writes, so it stays. Compare by hand"; }
  fi
  docker rm -f $UP >/dev/null 2>&1 # it may still run a server on the old directory
  left=$(docker ps -aq --filter "name=^/$UP\$") && [ -z "$left" ] || die "$UP IS STILL THERE: remove it, then start $FROM by hand, pgBouncer is still paused"
  compose "$YML18" && service && ready "$DB" && serves "$V18" "$OLD" || die "$FROM DID NOT COME BACK, pgBouncer is still paused"
  resume || die "$FROM RUNS, BUT PGBOUNCER DOES NOT ANSWER"
  die "$FROM serves again, nothing lost"
}

cutover() {
  serves "$V18" "$OLD" || die "$DB does not run $FROM from $OLD"
  [ -e "$READY" ] && [ -s "$YML18" ] && [ -s "$YML19" ] && [ "$(files cat /d/pg_data_19/PG_VERSION)" = 19 ] || die "run prepare first"
  sql "$DB" postgres checkpoint || die "cannot checkpoint $FROM" # else the shutdown writes it all out during the pause
  local t p f from; from=$(cat "$READY"); t=$(now)
  pause || { resume || die "PGBOUNCER DID NOT DRAIN AND DOES NOT ANSWER"; die "pgBouncer did not drain in 15 s, resumed"; }
  say "paused in $(since "$t")s"; p=$(now)
  fingerprint "$DB" > "$DIR/before.txt" && f=$(fact) || back_to_18 "cannot read $FROM"
  docker stop -t 120 "$DB" >/dev/null && clean || back_to_18 "$FROM did not stop cleanly"
  say "read and stopped $FROM in $(since "$p")s"; p=$(now)
  rm "$READY" || back_to_18 "cannot use up the preparation" # the new directory is good for one attempt
  catch_up "$from" || back_to_18 "the copy did not catch up"
  say "copy caught up in $(since "$p")s"; p=$(now)
  [ -z "${PROVE:-}" ] || files diff -rq /d/pg_data /d/pg_data_18copy || back_to_18 "the copy differs" # rehearsal only: reads everything twice
  upgrade "$COPY" -- --link --sync-method=syncfs --jobs "$JOBS" > "$DIR/pg_upgrade.log" 2>&1 || { tail -20 "$DIR/pg_upgrade.log"; back_to_18 "pg_upgrade"; }
  say "pg_upgrade in $(since "$p")s"; p=$(now)
  compose "$YML19" || back_to_18 "cannot switch the Compose file"
  service && ready "$DB" && serves $V19 "$NEW" || { docker logs --tail 20 "$DB"; back_to_18 "19 did not start" started; }
  say "19 started in $(since "$p")s"; p=$(now)
  fingerprint "$DB" > "$DIR/after.txt" && diff "$DIR/before.txt" "$DIR/after.txt" && [ "$(fact)" = "$f" ] || back_to_18 "19 differs from $FROM" started
  say "verified in $(since "$p")s: $(wc -l < "$DIR/after.txt") facts equal, stats.fact $f bytes"
  resume || die "19 RUNS, BUT PGBOUNCER DOES NOT ANSWER" # clients may have written: no automatic way back from here
  say "CUTOVER DONE on $(sql "$DB" postgres 'show server_version'), clients waited $(since "$t")s"
  files rm -rf /d/pg_data_18copy # its files live on in the new directory under their second names
}

rollback() {
  local t p renamed=0; t=$(now)
  serves $V19 "$NEW" || die "$DB does not run 19.0 from $NEW"
  [ -s "$YML18" ] && [ -s "$YML19" ] && files test -s /d/pg_data/PG_VERSION || die "the $FROM directory or a Compose file is gone"
  docker inspect $BACK >/dev/null 2>&1 && die "$BACK exists: an earlier rollback was interrupted, look at it first"
  clean || die "the $FROM directory was not shut down cleanly: is a server running on it?"
  forward() { # 19 is untouched until the very end
    say "FAILED: $1"
    if [ $renamed = 1 ]; then
      sql $BACK postgres "drop database if exists $NAME with (force)" && sql $BACK postgres "alter database ${NAME}_before_19 rename to $NAME" || say "the $FROM cluster still has ${NAME}_before_19: rename it by hand"
    fi
    docker stop -t 120 $BACK >/dev/null 2>&1; docker rm $BACK >/dev/null 2>&1
    resume || die "19 RUNS, BUT PGBOUNCER DOES NOT ANSWER"; die "19 keeps working"
  }
  # the old cluster beside 19, reachable only from its own network namespace
  docker run -d --name $BACK --network none --memory 3g --shm-size 512m -v "$OLD:/var/lib/postgresql/data" -e PGDATA=/var/lib/postgresql/data "$IMG18" \
    postgres -c shared_buffers=512MB -c maintenance_work_mem=400MB -c max_wal_size=4GB -c work_mem=32MB -c random_page_cost=1.1 -c autovacuum=off >/dev/null || forward "cannot start the old cluster"
  ready $BACK || forward "the old cluster did not start"
  files rm -rf /d/rollback_dump && files install -d -o postgres -g postgres -m 700 /d/rollback_dump || forward "cannot prepare the dump directory"
  sql "$DB" postgres checkpoint || forward "cannot checkpoint 19"
  say "$FROM started beside 19 in $(since "$t")s, clients still work"; t=$(now)
  pause || forward "pgBouncer did not drain"
  p=$(now); fingerprint "$DB" > "$DIR/before-rollback.txt" || forward "cannot read 19"
  # the old database is kept for the rows of stats.fact, all else is newer on 19; a repeated rollback finds it renamed
  if [ "$(sql $BACK postgres "select count(*) from pg_database where datname = '${NAME}_before_19'")" = 1 ]; then
    sql $BACK postgres "drop database if exists $NAME with (force)" || forward "cannot drop what the earlier rollback restored"
  else
    sql $BACK postgres "alter database $NAME rename to ${NAME}_before_19" || forward "cannot rename the old database"
  fi
  renamed=1
  sql $BACK postgres "create database $NAME template template0" || forward "cannot create the database"
  docker run --rm --user postgres --network "container:$DB" -v "$DIR/rollback_dump:/dump" --entrypoint pg_dump $IMG19 \
    -h 127.0.0.1 -U $SUPER -Fd -j "$JOBS" -Z1 --statistics --exclude-table-data=stats.fact -d "$NAME" -f /dump/d || forward "the dump failed"
  say "dumped in $(since "$p")s"; p=$(now)
  docker run --rm --user postgres --network "container:$BACK" -v "$DIR/rollback_dump:/dump" --entrypoint pg_restore $IMG19 \
    -h 127.0.0.1 -U $SUPER -d "$NAME" -j "$JOBS" --exit-on-error /dump/d || forward "the restore failed"
  say "restored in $(since "$p")s"; p=$(now)
  fingerprint $BACK > "$DIR/after-rollback.txt" && diff "$DIR/before-rollback.txt" "$DIR/after-rollback.txt" || forward "the restored database differs"
  say "verified in $(since "$p")s: $(wc -l < "$DIR/after-rollback.txt") facts equal"; p=$(now)
  docker stop -t 120 $BACK >/dev/null && clean && docker rm $BACK >/dev/null || forward "the old cluster did not stop cleanly"
  docker stop -t 120 "$DB" >/dev/null; stopped "$DB" || { resume; die "19 did not stop, it keeps working"; }
  local ok=0
  if ! paused; then say "pgBouncer restarted after the dump: newer writes are only in 19"
  elif compose "$YML18"; then
    if service && ready "$DB" && serves "$V18" "$OLD"; then ok=1; else
      docker logs --tail 20 "$DB" # it may have taken connections all the same, so stop it before asking about the pause
      docker stop -t 60 "$DB" >/dev/null 2>&1; stopped "$DB" || die "$FROM DOES NOT STOP, pgBouncer is still paused"
      paused || { docker start "$DB" >/dev/null; die "PGBOUNCER RESTARTED DURING THE PAUSE: $FROM may hold new writes, so it stays. Compare by hand"; }
    fi
  fi
  if [ $ok = 0 ]; then
    say "FAILED: $FROM does not take over"
    compose "$YML19" && service && ready "$DB" && serves $V19 "$NEW" || die "NEITHER SERVER RUNS, pgBouncer is still paused"
    resume || die "19 RUNS, BUT PGBOUNCER DOES NOT ANSWER"; die "19 serves again, nothing lost"
  fi
  say "$FROM started in $(since "$p")s"
  resume || die "$FROM RUNS, BUT PGBOUNCER DOES NOT ANSWER"
  say "ROLLBACK DONE on $(sql "$DB" postgres 'show server_version'), clients waited $(since "$t")s; the rows of the frozen stats.fact are in ${NAME}_before_19"
  files rm -rf /d/rollback_dump
}

{ # read to the end before it runs: bash reads a script as it goes, and this file may be replaced meanwhile
  case ${1:-} in prepare | cutover | rollback) "$1" ;; *) die "usage: $0 prepare|cutover|rollback" ;; esac
  exit
}
