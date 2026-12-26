#!/bin/bash
# Keeps the monitoring stack on the rules and configs of the newest release. Runs on the monitoring host and pulls, so
# neither production nor GitHub needs a key to that host.
#
# Crontab there: */10 * * * * <checkout>/ops/monitoring/sync.sh >> <log> 2>&1
# The checkout serves nothing else: it is moved to each release tag, unless somebody left an edit in it. Its .env,
# monitoring/secrets/ and proxy/xray.json are untracked and stay.
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE="docker compose -f docker-compose.monitoring.yml"
APPLIED=$(git rev-parse --git-dir)/monitoring-applied
exec 9>"$APPLIED.lock"
flock -n 9 || exit 0 # the previous run is still pulling images

git fetch --quiet --tags --force origin master
tag=$(git describe --tags --match 'v*' --abbrev=0 origin/master)
applied=$(cat "$APPLIED" 2>/dev/null || true)
[ "$tag" != "$applied" ] || exit 0
git diff --quiet HEAD || { echo "$(date -u +%FT%TZ) $tag is waiting: this checkout has local edits" >&2; exit 1; }

if [ -z "$applied" ] || ! git diff --quiet "$applied" "$tag" -- monitoring docker-compose.monitoring.yml; then
	# Checked in a copy: the running stack mounts this checkout, and Prometheus started on a broken rule file only
	# restarts forever, with nobody left to report it.
	candidate=$(mktemp -d)
	CHECK="docker compose -p owt-monitoring-check -f $candidate/docker-compose.monitoring.yml"
	trap '$CHECK down --volumes 2>/dev/null || true; rm -rf "$candidate"' EXIT
	git archive "$tag" monitoring docker-compose.monitoring.yml | tar -x -C "$candidate"
	chmod -R a+rX "$candidate"
	$CHECK run --rm --no-deps -T --entrypoint promtool prometheus check config /etc/prometheus/prometheus.home.yml </dev/null
	git checkout --quiet --detach "$tag"
	$COMPOSE up -d --wait --force-recreate
	# `--wait` only sees that they run. Not marked as applied until they answer, so the next run tries again.
	for try in $(seq 30); do
		$COMPOSE exec -T prometheus wget -q -O /dev/null http://127.0.0.1:9090/-/ready </dev/null 2>/dev/null &&
			$COMPOSE exec -T alertmanager wget -q -O /dev/null http://127.0.0.1:9093/-/ready </dev/null 2>/dev/null && break
		[ "$try" -lt 30 ] || { echo "$(date -u +%FT%TZ) $tag: Prometheus or Alertmanager is not ready" >&2; exit 1; }
		sleep 4
	done
else
	git checkout --quiet --detach "$tag"
fi
echo "$tag" >"$APPLIED"
echo "$(date -u +%FT%TZ) monitoring is on $tag"
