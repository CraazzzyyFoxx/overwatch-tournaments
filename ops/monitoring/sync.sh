#!/bin/bash
# Keeps the monitoring stack on the rules and configs of the newest release. Runs on the monitoring host and pulls, so
# neither production nor GitHub needs a key to that host.
#
# Crontab there: */10 * * * * <checkout>/ops/monitoring/sync.sh >> <log> 2>&1
# The checkout serves nothing else: it is moved to each release tag. Its .env, monitoring/secrets/ and proxy/xray.json
# are untracked and stay.
set -euo pipefail
cd "$(dirname "$0")/../.."
COMPOSE="docker compose -f docker-compose.monitoring.yml"
APPLIED=$(git rev-parse --git-dir)/monitoring-applied

git fetch --quiet --tags --force origin master
tag=$(git describe --tags --abbrev=0 origin/master)
applied=$(cat "$APPLIED" 2>/dev/null || true)
[ "$tag" != "$applied" ] || exit 0

git checkout --quiet --detach "$tag"
if [ -z "$applied" ] || ! git diff --quiet "$applied" "$tag" -- monitoring docker-compose.monitoring.yml; then
	# Prometheus started on a broken rule file only restarts forever, with nobody left to report it.
	$COMPOSE run --rm --no-deps -T --entrypoint promtool prometheus check config /etc/prometheus/prometheus.home.yml </dev/null
	$COMPOSE up -d --wait --force-recreate
fi
echo "$tag" >"$APPLIED"
echo "$(date -u +%FT%TZ) monitoring is on $tag"
