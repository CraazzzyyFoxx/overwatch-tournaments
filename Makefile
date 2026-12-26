.PHONY: help dev-build dev-up dev-up-full dev-down dev-restart dev-logs dev-ps dev-health dev-rebuild \
	prod-build prod-pull prod-migrate prod-pgbouncer-reconnect prod-discord-emoji prod-rollout prod-up prod-down prod-logs prod-scale prod-small prod-medium prod-large migrate discord-emoji test clean \
	maint-on maint-eta maint-off jwt-public-key prod-jwt-public-key \
	build up down restart logs ps health build-prod up-prod down-prod logs-prod \
	app-logs identity-logs stats-logs frontend-logs discord-logs balancer-logs stream-logs \
	app-restart identity-restart stats-restart frontend-restart \
	monitoring-up monitoring-down monitoring-logs monitoring-ps \
	backup-up backup-down backup-logs backup-run backup-ls backup-restore-local cleanup-run \
	app-rebuild identity-rebuild stats-rebuild frontend-rebuild \
	loadtest loadtest-ui e2e-up e2e-down e2e

COMPOSE = docker compose
PROD_COMPOSE = docker compose -f docker-compose.production.yml
# Isolated stack for the Playwright suite (docker-compose.e2e.yml): own project,
# tmpfs database, nginx on :8090 only. The stack bind-mounts the source of
# E2E_TREE; point it at a snapshot so work in progress can't break a run:
#   git worktree add --detach ../owt-e2e-tree HEAD   (plus backend/env/*.env, .env, proxy/xray.json)
#   make e2e-up E2E_TREE=../owt-e2e-tree
E2E_TREE ?= .
E2E_COMPOSE = cd $(E2E_TREE) && docker compose -p owt-e2e -f docker-compose.yml -f docker-compose.e2e.yml
# Empty in CI, which builds the images beforehand from the registry cache.
E2E_BUILD ?= --build
# nginx.conf is bind-mounted as a single file, so a new checkout swaps the inode
# under the running container and nothing restarts it: the old config keeps
# serving. Its hash is stamped on the nginx service as a label
# (docker-compose.production.yml), so `up` recreates nginx exactly when the file
# changed. remote-deploy.sh runs `nginx -t` on the new file before that.
export NGINX_CONF_SHA := $(shell sha256sum nginx/nginx.conf 2>/dev/null | cut -c1-12)
# Same for Alloy on the production host: a moscow.alloy change alone would leave
# the agent on the old file.
export ALLOY_CONF_SHA := $(shell sha256sum monitoring/alloy/moscow.alloy 2>/dev/null | cut -c1-12)
# Monitoring runs on home, not on the production host (monitoring/README.md).
MONITORING_COMPOSE = docker compose -f docker-compose.monitoring.yml
# Backups: rclone → Timeweb S3. Moscow cron 04:30 UTC, see docs/backup-rustfs.md.
BACKUP_ENV = ops/backup/s3.env
BACKUP_COMPOSE = docker compose -f docker-compose.backup.yml --env-file $(BACKUP_ENV)

# Workers safe to replicate: RabbitMQ competing-consumers spread RPC calls + jobs
# across replicas automatically, cache lives in shared Redis, DB access goes via
# pgBouncer. balancer-svc is safe too (its draft clock is guarded by a per-draft
# Redis lock — shared/services/distributed_lock.py — so only one replica drives
# each live draft); kept out of every size because each replica can eat ~4 CPU.
# Do NOT scale analytics-worker: it starts an APScheduler on every replica
# (scheduled jobs would multi-fire) and its jobs aren't idempotent — it needs
# leader-election first.
#
# Sizes, calibrated by measured CPU per request (one faststream process = one
# event loop = 1 core ceiling, ~0.85 usable): tournament ~46 ms/req on its
# hottest uncacheable route (registration/form) = ~18 rps per replica, the user
# profile reads ~20 ms on live routes plus ~107 ms per response-cache miss
# (measured on app-svc before the /users/* and statistics reads moved to
# stats-svc, which now gets the replica counts app-svc had; app-svc is down
# to gateway-cached public reads + admin writes, so one replica in every size),
# identity ~6-12 ms and bounded by SESSIONS, not rps (the gateway caches each
# validate_token verdict for 30s). small = a 4 CPU / 8G box, large needs 8.
# `make prod-up` / `make prod-scale` / GitHub release all honour PROD_SIZE so a
# plain `docker compose up -d` cannot silently restore leftover replica counts.
# Override a size on the CLI, e.g. make prod-up PROD_SIZE=medium
# or poke one service: make prod-up PROD_SCALE='app-svc=2 balancer-svc=2'
PROD_SIZE ?= small
PROD_SCALE_small  := app-svc=1 stats-svc=1 identity-svc=1 tournament-svc=2 frontend=2
PROD_SCALE_medium := app-svc=1 stats-svc=2 identity-svc=1 tournament-svc=2 frontend=2
PROD_SCALE_large  := app-svc=1 stats-svc=2 identity-svc=2 tournament-svc=4 frontend=3
PROD_SCALE ?= $(PROD_SCALE_$(PROD_SIZE))

help:
	@echo "Available commands:"
	@echo "  make dev-build      - Build dev images"
	@echo "  make dev-up         - Start core dev stack (no workers)"
	@echo "  make dev-up-full    - Start dev stack with workers"
	@echo "  make dev-down       - Stop dev stack"
	@echo "  make dev-logs       - Follow dev logs"
	@echo "  make dev-ps         - Show dev services"
	@echo "  make dev-health     - Show dev health status"
	@echo "  make dev-rebuild    - Rebuild and restart core dev stack"
	@echo ""
	@echo "  make prod-build     - Build production images locally (CI normally builds them)"
	@echo "  make prod-pull      - Pull the images CI built (IMAGE_TAG=<release> to pin)"
	@echo "  make prod-migrate   - alembic upgrade head from the pulled image, then prod-pgbouncer-reconnect"
	@echo "  make prod-pgbouncer-reconnect - RECONNECT the bundled pgBouncer (re-prepares statements after a column retype)"
	@echo "  make prod-discord-emoji - Upload the bot's missing Discord emoji (one-shot)"
	@echo "  make prod-rollout   - Move the running production stack to this checkout without an outage"
	@echo "  make prod-up        - Start production stack (PROD_SIZE=small|medium|large)"
	@echo "  make prod-down      - Stop production stack"
	@echo "  make prod-logs      - Follow production logs"
	@echo "  make prod-scale     - Re-apply replica counts for PROD_SIZE"
	@echo "  make prod-small     - Scale production to small (1 tournament/app/identity/frontend)"
	@echo "  make prod-medium    - Scale production to medium (2 of each)"
	@echo "  make prod-large     - Scale production to large (4 tournament, 3 frontend)"
	@echo "  make maint-on       - Show the maintenance page, ETA in MIN minutes (default 180)"
	@echo "  make maint-eta      - Move the maintenance ETA to MIN minutes from now"
	@echo "  make maint-off      - Hide the maintenance page"
	@echo ""
	@echo "  make monitoring-up  - Start the monitoring stack (on home, see monitoring/README.md)"
	@echo "  make monitoring-down- Stop monitoring stack"
	@echo "  make monitoring-logs- Follow monitoring logs"
	@echo "  make monitoring-ps  - Show monitoring services"
	@echo "  make backup-run     - Run a backup now (pg_dump -> Timeweb S3)"
	@echo "  make cleanup-run    - Run disk cleanup now (see docs/disk-cleanup.md)"
	@echo "  make backup-ls      - List objects in the backup bucket"
	@echo "  make backup-restore-local DUMP=... - Restore a backup into a local postgres:19 (127.0.0.1:55433, db owt_restore)"
	@echo "  make backup-up      - Start local rustfs (optional, unused on Moscow)"
	@echo "  make backup-down    - Stop local rustfs"
	@echo "  make backup-logs    - Follow local rustfs logs"
	@echo ""
	@echo "  make migrate        - Run backend migrations"
	@echo "  make test           - Run backend test suites with coverage (SUITES='stats-service ...')"
	@echo "  make jwt-public-key - Print the gateway's JWT_PUBLIC_KEY (prod-jwt-public-key: production stack)"
	@echo "  make e2e-up         - Start the isolated e2e stack and migrate its empty DB"
	@echo "  make e2e            - Run the Playwright suite against it (E2E_ARGS='--project=api')"
	@echo "  make e2e-down       - Stop it (the DB is tmpfs: gone)"
	@echo "  make clean          - Remove compose resources"

dev-build:
	$(COMPOSE) build

dev-up:
	$(COMPOSE) up -d --wait

dev-up-full:
	$(COMPOSE) --profile workers up -d --wait

dev-down:
	$(COMPOSE) down --remove-orphans

dev-restart:
	$(COMPOSE) restart

dev-logs:
	$(COMPOSE) logs -f

dev-ps:
	$(COMPOSE) ps

dev-health:
	$(COMPOSE) ps --format "table {{.Service}}\t{{.State}}\t{{.Health}}"

e2e-up:
	$(E2E_COMPOSE) up -d --wait postgres
	$(E2E_COMPOSE) run --rm --no-deps -v "$$(pwd)/backend/migrations:/app/migrations" app-svc alembic upgrade head
	$(E2E_COMPOSE) up -d $(E2E_BUILD) --wait

e2e-down:
	$(E2E_COMPOSE) down --remove-orphans

e2e:
	cd frontend && bunx playwright test $(E2E_ARGS)

dev-rebuild:
	$(COMPOSE) up -d --build --wait

# Local build. Production images normally come from CI (GitHub Actions builds
# and pushes them to GHCR; see .github/workflows/deploy-production.yml), so this
# is for a box that has to build for itself — a hotfix with no release, or a
# host CI cannot reach.
prod-build:
	$(PROD_COMPOSE) build

# Fetch what CI built. IMAGE_TAG selects a release (defaults to :latest).
prod-pull:
	$(PROD_COMPOSE) pull

# Starts the production stack with the workers in $(PROD_SCALE) replicated
# from the first boot — no separate `prod-scale` call needed. RabbitMQ
# competing-consumers distribute RPC calls across replicas with no extra config.
# PREREQUISITE: enable pgBouncer first (DB_PGBOUNCER=true, see
# backend/env/common.env.example) or the replicas will exhaust Postgres
# connections.
prod-up:
	@test -n "$(PROD_SCALE)" || (echo "unknown PROD_SIZE=$(PROD_SIZE) (want small|medium|large)"; exit 1)
	$(PROD_COMPOSE) up -d --remove-orphans --wait $(foreach s,$(PROD_SCALE),--scale $(s))

# What a release runs: replaces the running copies one service at a time, then `prod-up` starts or recreates
# whatever is left. A release that is not additive (old code cannot live with the new schema or messages) needs the
# maintenance page and a plain `prod-up` instead.
prod-rollout:
	@test -n "$(PROD_SCALE)" || (echo "unknown PROD_SIZE=$(PROD_SIZE) (want small|medium|large)"; exit 1)
	ops/deploy/rollout.sh $(PROD_SCALE)

prod-down:
	$(PROD_COMPOSE) down --remove-orphans

prod-logs:
	$(PROD_COMPOSE) logs -f

# Re-apply replica counts on an already-running stack (same knob as `prod-up`).
prod-scale: prod-up

prod-small:
	$(MAKE) prod-scale PROD_SIZE=small

prod-medium:
	$(MAKE) prod-scale PROD_SIZE=medium

prod-large:
	$(MAKE) prod-scale PROD_SIZE=large

# Maintenance page (nginx.conf, "Maintenance mode"; runbook
# docs/releases/2026-10-23-prod-cutover.md). maint-on writes the ETA and the
# flag, creates the bypass secret on first use and recreates nginx only when the
# running one predates the mechanism (or the secret is new), so it is safe to
# repeat. MIN = minutes from now to the expected end. GNU date: host only.
MAINT_DIR = nginx/maintenance
MIN ?= 180

maint-on: maint-eta
	@touch $(MAINT_DIR)/on
	@if [ -f $(MAINT_DIR)/bypass.conf ]; then \
		$(PROD_COMPOSE) up -d --no-deps nginx; \
	else \
		printf '"%s" 1;\n' "$$(openssl rand -hex 16)" > $(MAINT_DIR)/bypass.conf; \
		$(PROD_COMPOSE) up -d --no-deps --force-recreate nginx; \
	fi
	@echo "Bypass, in the browser console on the site:"
	@echo "  document.cookie = \"owt_maint=$$(cut -d'"' -f2 $(MAINT_DIR)/bypass.conf); path=/; max-age=43200; secure\""

maint-eta:
	@printf '{"until":"%s"}\n' "$$(date -u -d '+$(MIN) min' +%Y-%m-%dT%H:%M:%SZ)" > $(MAINT_DIR)/maintenance.json
	@cat $(MAINT_DIR)/maintenance.json

maint-off:
	rm -f $(MAINT_DIR)/on $(MAINT_DIR)/maintenance.json

# Dev stack. The production one is `prod-migrate`: it runs alembic in a one-off
# container off the NEW image, which is what makes the schema land before the
# code that reads it.
migrate:
	$(COMPOSE) exec app-svc alembic upgrade head

# Under the lock ops/backup/backup.sh holds: an ALTER TABLE queues behind a running pg_dump, and every read behind it.
prod-migrate:
	flock -w 900 /run/lock/owt-db.lock $(PROD_COMPOSE) run --rm --no-deps app-svc alembic upgrade head
	@$(MAKE) --no-print-directory prod-pgbouncer-reconnect

# The services keep prepared statements behind pgBouncer, and so do the backends
# it shares between clients: after a migration that retypes a column a statement
# selects, each fails with "cached plan must not change result type" until its
# backend is recycled. RECONNECT on the admin console (ADMIN_USERS in the compose
# file) closes every server connection as its transaction ends. Bundled pgBouncer
# only (profile `db`, running); an external pooler is a manual step
# (docs/production-host.md#pgbouncer). Never fatal: the migration has landed, and
# a deploy must not stop between it and `prod-up`.
prod-pgbouncer-reconnect:
	@if $(PROD_COMPOSE) ps --status running --services | grep -qx pgbouncer; then \
		$(PROD_COMPOSE) exec -T pgbouncer sh -c 'PGPASSWORD="$$POSTGRES_PASSWORD" psql -h 127.0.0.1 -p 6432 -U "$$POSTGRES_USER" -d pgbouncer -c RECONNECT' </dev/null \
			|| echo "warning: pgBouncer RECONNECT failed; restart pgbouncer if this release retyped a column (docs/production-host.md#pgbouncer)"; \
	fi

# The gateway's JWT_PUBLIC_KEY (backend/env/gateway.env): the Ed25519 public key
# identity signs tokens with, derived from auth.env's JWT_SECRET_KEY. Computed in
# the identity image with compose's own env files, so it is exactly what identity
# logs at startup. Redo it whenever JWT_SECRET_KEY changes.
JWT_PUBLIC_KEY_CMD = run --rm --no-deps -T identity-svc python -c \
	"from src.services.security import token_codec; print(token_codec.public_key_b64)"

jwt-public-key:
	@$(COMPOSE) $(JWT_PUBLIC_KEY_CMD)

prod-jwt-public-key:
	@$(PROD_COMPOSE) $(JWT_PUBLIC_KEY_CMD)

# One-shot: upload the bot's missing Discord emoji, then exit (see the
# `discord-emoji` service). Safe to rerun: existing names are skipped.
discord-emoji:
	$(COMPOSE) run --rm discord-emoji

prod-discord-emoji:
	$(PROD_COMPOSE) run --rm --no-deps discord-emoji

# Every backend suite with coverage, as CI runs them (backend/scripts/test.sh; needs uv, starts the test Postgres).
# One suite: make test SUITES=stats-service
test:
	cd backend && bash scripts/test.sh $(SUITES)


# Locust load tests against the running edge (see loadtests/README.md).
# loadtest-ui opens the web UI on :8089; loadtest runs headless.
# Override e.g.: make loadtest LOAD_USERS=200 LOAD_TIME=10m LOAD_HOST=https://staging.example.com
LOAD_USERS ?= 50
LOAD_RATE ?= 5
LOAD_TIME ?= 5m
LOAD_HOST ?= http://localhost

loadtest:
	cd loadtests && uv run locust --headless -u $(LOAD_USERS) -r $(LOAD_RATE) -t $(LOAD_TIME) --host $(LOAD_HOST) --csv results --html report.html

loadtest-ui:
	cd loadtests && uv run locust --host $(LOAD_HOST)

clean:
	$(COMPOSE) down -v --remove-orphans

# Backward-compatible aliases
build: dev-build
up: dev-up
down: dev-down
restart: dev-restart
logs: dev-logs
ps: dev-ps
health: dev-health
build-prod: prod-build
up-prod: prod-up
down-prod: prod-down
logs-prod: prod-logs

app-logs:
	$(COMPOSE) logs -f app-svc

identity-logs:
	$(COMPOSE) logs -f identity-svc

stats-logs:
	$(COMPOSE) logs -f stats-svc stats-worker

frontend-logs:
	$(COMPOSE) logs -f frontend

discord-logs:
	$(COMPOSE) logs -f discord-worker

balancer-logs:
	$(COMPOSE) logs -f balancer-svc

stream-logs:
	$(COMPOSE) logs -f stream-svc

app-restart:
	$(COMPOSE) restart app-svc

identity-restart:
	$(COMPOSE) restart identity-svc

stats-restart:
	$(COMPOSE) restart stats-svc stats-worker

frontend-restart:
	$(COMPOSE) restart frontend

app-rebuild:
	$(COMPOSE) up -d --build --wait app-svc

identity-rebuild:
	$(COMPOSE) up -d --build --wait identity-svc

stats-rebuild:
	$(COMPOSE) up -d --build --wait stats-svc stats-worker

frontend-rebuild:
	$(COMPOSE) stop frontend && $(COMPOSE) rm -f frontend
	-docker volume rm owt_frontend-node-modules 2>/dev/null
	-docker volume rm owt_frontend-next 2>/dev/null
	$(COMPOSE) up -d --build --wait frontend

# ==============================================================================
# Monitoring stack (Compose project owt-monitoring) — runs on home and receives
# telemetry from the Alloy agent on the production host. See monitoring/README.md.
# ==============================================================================
monitoring-up:
	$(MONITORING_COMPOSE) up -d

monitoring-down:
	$(MONITORING_COMPOSE) down

monitoring-logs:
	$(MONITORING_COMPOSE) logs -f

monitoring-ps:
	$(MONITORING_COMPOSE) ps

# ==============================================================================
# Backups: same as Moscow — pg_dump + rclone to Timeweb S3.
# ==============================================================================
backup-up:
	$(BACKUP_COMPOSE) up -d --wait

backup-down:
	$(BACKUP_COMPOSE) down

backup-logs:
	$(BACKUP_COMPOSE) logs -f

backup-run:
	ENVFILE=$(BACKUP_ENV) ops/backup/backup.sh

backup-ls:
	@bash -c 'set -a; . $(BACKUP_ENV); set +a; docker run --rm --env-file $(BACKUP_ENV) rclone/rclone lsf "tw:$$BUCKET" -R --files-only --include "/pg*/**"'

backup-restore-local:
	ENVFILE=$(BACKUP_ENV) DUMP=$(DUMP) ops/backup/restore-local.sh

cleanup-run:
	ops/cleanup/cleanup.sh
