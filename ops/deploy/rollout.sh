#!/usr/bin/env bash
# Moves the running stack to the checked-out release without an API outage. Run it as `make prod-rollout`, which
# exports the config hashes, passes the replica counts and starts everything else afterwards; the images must be
# pulled and the migrations applied (ops/deploy/remote-deploy.sh does both).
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
# Consumers first, so nobody receives a message of a version it does not know. These three run in one copy only (a bot
# session, two schedulers) and restart in place; no API request waits for them.
SINGLETONS=(discord-worker stats-worker analytics-worker)
ROLLED=(identity-svc identity-auth-svc app-svc tournament-svc stats-svc balancer-svc analytics-svc stream-svc)

compose() { docker compose -f docker-compose.production.yml "$@"; }
names() { compose ps --all --format '{{.Name}}' "$1" | sort -V; }
wanted() {
    local arg
    for arg in "${SCALE[@]}"; do [ "${arg%=*}" != "$1" ] || { echo "${arg#*=}"; return; }; done
    echo 1
}
SCALE=("$@")

reload_nginx() {
    compose exec -T nginx nginx -s reload
    sleep 2 # new workers up and the pinned names resolved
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
trap unpin EXIT

ready() {
    case $1 in
        # Distroless, so without a container healthcheck; /ready also covers its RabbitMQ connection.
        gateway) compose exec -T nginx wget -q -T 2 -O /dev/null "http://$2:8080/ready" 2>/dev/null ;;
        *) [ "$(docker inspect -f '{{.State.Health.Status}}' "$2")" = healthy ] ;;
    esac
}

roll() {
    local service=$1 hash old new copy deadline
    compose rm --force "$service" >/dev/null 2>&1 # stopped leftovers; `up` would start them again
    mapfile -t old < <(names "$service")
    [ ${#old[@]} -gt 0 ] || return 0 # not running yet: `prod-up` starts it
    hash=$(compose config --hash "$service")
    if [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "${old[@]}" | sort -u)" = "${hash##* }" ]; then
        echo "$service: already on this release"
        return 0
    fi

    pin "$service" "${old[@]}"
    compose up -d --no-deps --no-recreate --scale "$service=$((${#old[@]} + $(wanted "$service")))" "$service"
    mapfile -t new < <(names "$service" | grep -vxFf <(printf '%s\n' "${old[@]}"))
    deadline=$((SECONDS + READY_SECONDS))
    for copy in "${new[@]}"; do
        until ready "$service" "$copy"; do
            if ((SECONDS >= deadline)); then
                echo "$copy did not get ready in ${READY_SECONDS}s; removing the new copies, the old ones keep serving" >&2
                docker logs --tail 50 "$copy" >&2
                docker rm --force "${new[@]}" >/dev/null
                exit 1
            fi
            sleep 1
        done
    done
    pin "$service" "${new[@]}"
    docker stop "${old[@]}" >/dev/null
    docker rm "${old[@]}" >/dev/null
    echo "$service: ${old[*]} -> ${new[*]}"
}

compose up -d --no-deps --wait "${SINGLETONS[@]}"
for service in "${ROLLED[@]}"; do roll "$service"; done
# Recreated only when its config or image changed. A stopping nginx refuses new connections while it waits for the open
# ones, WebSockets included: one second, which HAProxy's retries bridge, instead of Docker's ten.
compose up -d --no-deps --wait --timeout 1 nginx
roll gateway
roll frontend
unpin

# Compose numbers new copies upwards forever; runbooks and the metrics' `instance` label expect 1..N.
for service in "${ROLLED[@]}" gateway frontend; do
    number=0
    for name in $(names "$service"); do
        number=$((number + 1))
        [ "$name" = "${name%-*}-$number" ] || docker rename "$name" "${name%-*}-$number"
    done
done
