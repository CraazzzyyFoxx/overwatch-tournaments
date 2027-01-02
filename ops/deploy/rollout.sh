#!/usr/bin/env bash
# Moves the running stack to the checked-out release without an API outage. Run it as `make prod-rollout`, which
# exports the config hashes and passes the replica counts; the images must be pulled and the migrations applied
# (ops/deploy/remote-deploy.sh does both).
#
#   ops/deploy/rollout.sh tournament-svc=2 frontend=2      a service not named runs one copy
#
# Per service: start the new copies beside the old ones, wait until they answer, move the traffic, stop the old ones.
# A copy that never gets ready is removed and the script fails with the old copies still serving. Services already on
# this release are skipped, so a failed deploy can simply be run again.
#
# Both versions work side by side for a few minutes. Like migrations, RPC and event changes must therefore be additive:
# add the new form in one release, drop the old one in the next.
set -euo pipefail
cd "$(dirname "$0")/../.."

LIVE=nginx/live
READY_SECONDS=${READY_SECONDS:-180}
DRAIN_SECONDS=${DRAIN_SECONDS:-120}
DROP_QUEUES=${DROP_QUEUES:-false} # true: recreate RabbitMQ although its queues still hold work
# Consumers first, so nobody receives a message of a version it does not know. These three run in one copy only (a bot
# session, two schedulers) and restart in place. The admin's Discord pickers ask the bot, so they wait for it.
SINGLETONS=(discord-worker stats-worker analytics-worker)
ROLLED=(identity-svc identity-auth-svc app-svc tournament-svc stats-svc balancer-svc analytics-svc stream-svc)
SCALE=("$@")

exec 8>/run/lock/owt-rollout.lock
flock -n 8 || { echo "another rollout is running" >&2; exit 1; }

compose() { docker compose -f docker-compose.production.yml "$@"; }
names() { compose ps --all --format '{{.Name}}' "$1" | sort -V; }
wanted() {
    local arg
    for arg in "${SCALE[@]}"; do [ "${arg%=*}" != "$1" ] || { echo "${arg#*=}"; return; }; done
    echo 1
}

# `-s reload` only checks the config and sends a signal; a master that then cannot apply it keeps the old workers.
reload_nginx() {
    local log=logs/nginx/error.log seen=0
    [ ! -f "$log" ] || seen=$(wc -c <"$log")
    compose exec -T nginx nginx -s reload
    sleep 2 # new workers up and the pinned names resolved
    if [ -f "$log" ] && tail -c "+$((seen + 1))" "$log" | grep -F '[emerg]' >&2; then
        echo "nginx did not take the new config" >&2
        return 1
    fi
}

# Only the named copies get HTTP traffic ("Which copies take traffic" in nginx/nginx.conf). RabbitMQ needs no such
# switch: it hands work to whoever consumes.
pin() {
    local service=$1
    shift
    case $service in
        gateway) printf 'server %s:8080 resolve max_fails=0;\n' "$@" >"$LIVE/gateway.conf" ;;
        frontend)
            printf 'server %s:3000 resolve max_fails=0;\n' "$@" >"$LIVE/pages.conf"
            printf 'server %s:3000 resolve max_fails=0 max_conns=16;\n' "$@" >"$LIVE/home.conf"
            ;;
        *) return 0 ;;
    esac
    reload_nginx
}

unpin() {
    compgen -G "$LIVE/*.conf" >/dev/null || return 0
    # nginx keeps a DNS answer for 10 s: until then the service name may still list a copy that is gone.
    sleep 12
    rm -f "$LIVE"/*.conf
    reload_nginx
}

# Whatever stops the script: copies that never took over go first, only then may the service name serve again.
starting='' old=()
abort() {
    local copy list
    if [ -n "$starting" ]; then
        echo "$starting: removing the new copies, the old ones keep serving" >&2
        # Without the list nobody knows what is left: the pins stay and keep the traffic on the old copies.
        list=$(names "$starting") || return 0
        for copy in $list; do
            [[ " ${old[*]} " == *" $copy "* ]] || docker rm --force "$copy" >/dev/null || return 0
        done
    fi
    unpin
}
trap abort EXIT

ready() {
    case $1 in
        # Distroless, so without a container healthcheck; /ready also covers its RabbitMQ connection.
        gateway) compose exec -T nginx wget -q -T 2 -O /dev/null "http://$2:8080/ready" 2>/dev/null ;;
        *) [ "$(docker inspect -f '{{.State.Health.Status}}' "$2")" = healthy ] ;;
    esac
}
all_ready() {
    local service=$1 copy
    shift
    for copy in "$@"; do ready "$service" "$copy" || { echo "$copy"; return 1; }; done
}

# Queues with work in them. Not the RPC ones, whose callers have gone by the time it matters, and not the dead letters.
busy_queues() {
    compose exec -T rabbitmq rabbitmqctl -q list_queues name messages </dev/null |
        awk '$2 + 0 > 0 && $1 !~ /^(rpc|amq)\./ && $1 !~ /\.dlq$/'
}

# RabbitMQ, recreated only when its config or image changed. First, under the old copies: they declare their queues
# again on their own, and one that fails to is replaced within minutes. Left to the `prod-up` at the end, it would take
# the connection from copies nothing replaces any more. The API answers 503 until the gateway has reconnected.
refresh_broker() {
    local container hash image left list copy deadline
    container=$(compose ps --quiet rabbitmq)
    if [ -n "$container" ]; then
        # The image by id: Compose also recreates the container when its tag names another image on this host by now.
        hash=$(compose config --hash rabbitmq)
        image=$(compose config --images rabbitmq)
        image=$(docker image inspect -f '{{.Id}}' "$image")
        [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}} {{.Image}}' "$container")" != "${hash##* } $image" ] || return 0
        echo "rabbitmq: about to be recreated, waiting for its queues to empty"
        deadline=$((SECONDS + DRAIN_SECONDS))
        while :; do
            left=$(busy_queues) # its own line: a broker that cannot answer must stop the script, not look drained
            [ -n "$left" ] || break
            if ((SECONDS >= deadline)); then
                printf '%s\n' "still queued after ${DRAIN_SECONDS}s:" "$left" >&2
                [ "$DROP_QUEUES" != true ] || break
                echo "nothing was replaced; what to do: docs/production-host.md#rabbitmq" >&2
                exit 1
            fi
            sleep 1
        done
    fi
    compose up -d --no-deps --wait rabbitmq
    list=$(names gateway)
    deadline=$((SECONDS + 60)) # its reconnects are up to 30 s apart
    for copy in $list; do until ready gateway "$copy" || ((SECONDS >= deadline)); do sleep 1; done; done
}

# Fills `old` with the running copies. What an interrupted run left behind goes: stopped copies, which `up` would start
# again, and those that never got ready, as long as another one serves.
survey() {
    local service=$1 list copy serving=() dead=()
    old=()
    compose rm --force "$service" >/dev/null 2>&1
    list=$(names "$service") # its own line: a failure here must stop the script, not look like "no copies"
    [ -n "$list" ] || return 0
    mapfile -t old <<<"$list"
    for copy in "${old[@]}"; do if ready "$service" "$copy"; then serving+=("$copy"); else dead+=("$copy"); fi; done
    if [ ${#serving[@]} -gt 0 ] && [ ${#dead[@]} -gt 0 ]; then
        docker stop "${dead[@]}" >/dev/null
        docker rm "${dead[@]}" >/dev/null
        old=("${serving[@]}")
    fi
}

roll() {
    local service=$1 list hash copy late new=() count deadline
    survey "$service"
    [ ${#old[@]} -gt 0 ] || return 0 # not running yet: `prod-up` starts it
    hash=$(compose config --hash "$service")
    if [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "${old[@]}" | sort -u)" = "${hash##* }" ] &&
        [ ${#old[@]} -eq "$(wanted "$service")" ] && all_ready "$service" "${old[@]}" >/dev/null; then
        echo "$service: already on this release"
        return 0
    fi

    pin "$service" "${old[@]}"
    count=$(wanted "$service")
    starting=$service
    compose up -d --no-deps --no-recreate --scale "$service=$((${#old[@]} + count))" "$service"
    list=$(names "$service")
    for copy in $list; do [[ " ${old[*]} " == *" $copy "* ]] || new+=("$copy"); done
    [ ${#new[@]} -eq "$count" ] || { echo "$service: wanted $count new copies, got ${#new[@]}" >&2; exit 1; }
    deadline=$((SECONDS + READY_SECONDS))
    until late=$(all_ready "$service" "${new[@]}"); do
        if ((SECONDS >= deadline)); then
            echo "$late did not get ready in ${READY_SECONDS}s" >&2
            docker logs --tail 50 "$late" >&2
            exit 1
        fi
        sleep 1
    done
    pin "$service" "${new[@]}"
    # nginx's old workers still take requests on the connections they hold, and send them to the old copies.
    case $service in gateway | frontend) sleep 11 ;; esac # keepalive_min_timeout in nginx.conf, plus one
    if ! late=$(all_ready "$service" "${new[@]}"); then
        echo "$late stopped answering as it took over" >&2
        pin "$service" "${old[@]}"
        exit 1
    fi
    starting=''
    docker stop "${old[@]}" >/dev/null
    docker rm "${old[@]}" >/dev/null
    echo "$service: ${old[*]} -> ${new[*]}"
}

refresh_broker
survey gateway
# nginx's healthcheck goes through the gateway: without one, waiting for nginx below would never end well.
[ ${#old[@]} -gt 0 ] || compose up -d --no-deps gateway
survey frontend

compose up -d --no-deps --wait "${SINGLETONS[@]}"
for service in "${ROLLED[@]}"; do roll "$service"; done
# Recreated only when its config or image changed, about one release in forty. A stopping nginx refuses new connections
# while it waits for the open ones, WebSockets included: one second, which HAProxy's retries bridge, instead of Docker's
# ten. A request still running after that second is lost.
compose up -d --no-deps --wait --timeout 1 nginx
roll gateway
roll frontend
unpin

# Compose numbers new copies upwards forever; runbooks and the metrics' `instance` label expect 1..N.
for service in "${ROLLED[@]}" gateway frontend; do
    number=0
    list=$(names "$service")
    for name in $list; do
        number=$((number + 1))
        base=${name%-*}
        base=${base#[0-9a-f]*_} # an interrupted recreate leaves Compose's temporary "<id>_" in front
        [ "$name" = "$base-$number" ] || docker rename "$name" "$base-$number"
    done
done

# Whatever is not running yet or changed besides (the telemetry agent), still under the lock.
make --no-print-directory prod-up PROD_SCALE="${SCALE[*]}"
