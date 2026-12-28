#!/bin/bash
# Production's watch over the monitoring host at home: every alert rule is evaluated there, so nothing else tells when
# that host is down. GitHub's schedule (.github/workflows/watch.yml) starts hours late or not at all.
#
# Installed as a copy in /root/watch-home, with `discord_webhook_url` (mode 600, untracked) beside it. Crontab there:
#   */5 * * * * /root/watch-home/watch-home.sh >> /var/log/watch-home.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
URL=${URL:-https://ingest.owt.craazzzyyfoxx.me/}

tell() { # the address is a secret: through --config it stays out of the process list
	jq -n --arg content "$1" '{$content}' |
		curl --silent --show-error --fail --max-time 20 -H 'Content-Type: application/json' -d @- \
			--config <(printf 'url = "%s"\n' "$(<discord_webhook_url)") >/dev/null
	echo "$(date -u +%FT%TZ) told: $1"
}

# Any HTTP answer will do: four attempts in about two minutes ride out a restart.
up=
for try in 1 2 3 4; do
	curl --silent --output /dev/null --max-time 15 "$URL" && up=yes && break
	[ "$try" = 4 ] || sleep "${PAUSE:-20}"
done

# `down` holds the time of the message. It changes only after Discord took one, so a failed post is tried again.
if [ -z "$up" ] && [ ! -e down ]; then
	tell "🔴 **The monitoring host at home does not answer.** No other alert works until it is back."
	date +%s >down
elif [ -n "$up" ] && [ -e down ]; then
	tell "🟢 **The monitoring host at home answers again.** It was reported down <t:$(<down):R>."
	rm down
fi
