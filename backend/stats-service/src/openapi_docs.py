"""Human-readable docs (summary + description) for stats-service RPC subjects,
merged into the gateway's OpenAPI by the export script. Prose only.
"""

from __future__ import annotations

DOCS: dict[str, dict] = {
    # ── match-log admin ─────────────────────────────────────────────────────
    "rpc.stats.logs.queue_status": {
        "summary": "Match-log queue depths",
        "description": "Permission: global `log.read`. Returns per-status counts of match-log processing records.",
    },
    "rpc.stats.logs.history": {
        "summary": "List log processing records",
        "description": "Permission: `log.read` in the workspace named by the scope argument — `workspace_id`, else the tournament's, else the encounter's workspace — or global `log.read` when no scope argument is given. Lists match-log processing records filtered by tournament, encounter or workspace, plus optional status and free-text search, with pagination.",
    },
    "rpc.stats.logs.stats": {
        "summary": "Log processing stats",
        "description": "Permission: `log.read` in the workspace named by the scope argument — `workspace_id`, else the tournament's, else the encounter's workspace — or global `log.read` when no scope argument is given. Returns scope-wide processing counts per status, average completed duration and the newest record timestamp for a tournament, encounter or workspace.",
    },
    "rpc.stats.logs.retry": {
        "summary": "Retry log processing",
        "description": "Permission: workspace `log.update` in the record's workspace. Resets a failed or awaiting-link log record to pending, re-enqueues it for processing and returns the updated record (with its structured `error`, current `observation_revision`/`is_current_provenance` and, for an awaiting-link record, the document `teams` a bind map is keyed by), 404ing when the record does not exist. A `done` record is never replayed implicitly: 409 `reparse_required`; send `reparse=true` with the `expected_revision` the operator saw to replace its observations directly (409 `stale_revision` when another revision was written, 409 `stale_binding` once the job is no longer the game's current evidence). An optional `encounter_id` first attaches the log to that encounter of the record's tournament (404 unknown encounter, 400 another tournament's, 409 on a processed record), which is how an `encounter_ambiguous` failure is resolved.",
    },
    "rpc.stats.logs.upload": {
        "summary": "Upload match logs",
        "description": "Permission: workspace `log.create` in the tournament's workspace (tournament variant: `tournament_id`, optional `encounter_id`; a captain of that tournament encounter, or a holder of `cast.control` in the workspace, may upload its logs with `encounter_id` alone), or — for a pickup mix (`custom_game_id` plus exactly one of `encounter_id` / `lobby_index`) — the mix's host, a co-host or a superuser, or workspace `log.create` in the mix's workspace (the mix's status is not checked). A mix `lobby_index` (0-based) resolves server-side to the lobby's live encounter, else its newest recorded one (422 `no_mix_match` when neither exists); a mix `encounter_id` that is not that mix's is 404. Giving both or neither of `tournament_id` / `custom_game_id` is 422. Multipart (base64) upload of one or more log files, storing each to S3 and enqueueing processing, with per-file errors collected. Re-uploading the same file for a mix revives a job whose match was removed by a mix Undo/Cancel. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    "rpc.stats.logs.process_tournament": {
        "summary": "Process tournament logs",
        "description": "Permission: workspace `log.update` in the tournament's workspace. Enqueues reprocessing of all stored match logs for a tournament and returns an ack message — the work itself runs asynchronously on the log queue — 404ing on an unknown tournament. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    # ── canonical match ingest ───────────────────────────────────────────────
    "rpc.stats.ingest.submit": {
        "summary": "Submit a canonical match document",
        "description": "Permission: a workspace API key whose `stats.ingest` scope is backed by the owner's effective `stats.ingest` permission; sessions, service tokens and owner privilege alone are refused (403 `api_key_required` / `scope_required`). The request body is the bare `owt.match/1` document (Content-Type `application/json`, up to 25 MiB); the workspace is always the key's own. Idempotent per `(source.kind, source.external_id)` when an external id is present, otherwise per the SHA-256 of the exact request bytes: the same bytes return the existing job, changed bytes or discipline under one external id answer 409 `idempotency_conflict`. Answers 202 with the job while it is `pending`/`processing`, and 200 with the actual job when it already finished (`done`, `awaiting_link`, `failed`; a failed duplicate is never retried implicitly). A structurally valid document whose codes do not resolve is persisted as a failed job with diagnostics and answers 422 with `ingest_job_id`; malformed JSON answers 400, a non-JSON content type 415, an oversized body 413.",
    },
    "rpc.stats.ingest.get": {
        "summary": "Read a canonical ingest job",
        "description": "Permission: same workspace API key and `stats.ingest` scope as submit. Returns the job's actual status, attempts, timestamps, structured error `{code,message,issues}` and, only while the job is still the current evidence of a match, its binding `{encounter_game_id,match_id,revision}`. A job of another workspace is indistinguishable from an absent one (404 `ingest_job_not_found`).",
    },
    "rpc.stats.ingest.game_observation": {
        "summary": "Read a game's current observation",
        "description": "Permission: workspace `log.read` in the game's workspace (404 `binding_target_not_found` for an unknown game). Returns the target game's authoritative current observation `{encounter_game_id, match_id, revision, ingest_job_id, is_historical}`; an unoccupied game answers `match_id`/`ingest_job_id` null and `revision` 0. `is_historical` marks an observation without a job or from a historical import, which no bind or reparse can replace. `revision` is what a bind's `expected_revision` must equal.",
    },
    "rpc.stats.ingest.suggestion": {
        "summary": "Suggest where an unbound log belongs",
        "description": "Permission: workspace `log.read` in the job's workspace. For an `awaiting_link` (or `failed`) job with a stored document: the encounter, game and seats its participants' rosters point at in the hinted tournament, whatever map the games name. Returns `{encounter_id, encounter_game_id, teams, map_id, map_name, mode_id, mode_name, replaces_map}`, the map and mode being the document's; what the evidence does not single out is null (`teams` empty). A game that already has an observation is never suggested, nor is one on another map without a confirmed result. `replaces_map` = the suggested game names another map or mode than the document, so the bind needs `replaced_map_id`. Read-only: nothing is bound. A job in another state answers 409 (`reparse_required`, `ingest_pending`, `ingest_busy`), one without a readable stored document 409 `stored_document_invalid`.",
    },
    "rpc.stats.ingest.bind": {
        "summary": "Bind an unlinked ingest job to a game",
        "description": "Permission: workspace `log.update` in the job's workspace. Binds an `awaiting_link` (or `failed`) job's stored document or raw source to `encounter_game_id` with the operator's complete `teams` map (`document team key -> encounter.team id`, a bijection onto the game's participating teams; a participant contradicting the chosen team is refused, zero overlap is allowed) and publishes it in the same transaction, returning the committed job. The client never sends the document. The target may be a cancelled game (a series entered whole cancels its unplayed positions); its map must be the document's or not named yet, unless `replaced_map_id` is given: the map of the game the operator was shown. While the game still names it (else 409 `binding_map_mismatch`) and its result is confirmed (else 409 `replace_map_unconfirmed`), it is accepted and takes the document's map and mode, its scores and result unchanged; a game the document already fits has no map to replace (409 `binding_stale`). A decided encounter (confirmed, or a series claim/admin/import/host result) skips the map-pool check: the log only adds statistics there. When the target game already has an observation `expected_revision` is required (`0` = none, `n` = replace exactly revision `n`) and is compared again under the final lock: 409 `stale_revision` / `expected_revision_required`. A `done` job is replayed only by retry with `reparse=true`; a busy job answers 409 `ingest_busy`. Refusals roll back and leave the job as it was: 404 `binding_target_not_found`, 409 `binding_mismatch` / `binding_map_mismatch` / `identity_conflict`, 409 `participant_other_team` (a participant the tournament rosters have on another team only; the error names `participant`, `played_for` and `rostered_on`), 422 `invalid_team_map`.",
    },
    "rpc.stats.ingest.mix_fetch": {
        "summary": "Import a mix round's match by its external id",
        "description": "Permission: the mix's host, a co-host or a superuser, or workspace `log.create` in the mix's workspace (the log upload's audience; the mix's status is not checked). Body `{external_id}`: the round's match as its discipline's source names it (422 `invalid_external_id` for another shape, 422 `unsupported_ingestor` for a game without a match fetcher). The worker fetches it, retrying with backoff for 24 h while the source does not serve it yet, then stores it like an uploaded log and ingests it as statistics of the round: the round's result is never touched, and the statistics stay inside the mix. Idempotent per `(external_id, round)`; a failed request is reset to pending. Another id for the same round replaces its statistics once ingested. One match id serves one game of a workspace: 409 `match_already_imported` while another game holds it. 404 for a round of another mix. Returns the request `{id, status (pending|done|failed), attempts, last_error, external_id, created_at, warnings}`.",
    },
    "rpc.stats.ingest.mix_fetch_list": {
        "summary": "List a mix round's match imports",
        "description": "Permission: same as the submit. The round's import requests, newest first, shaped like the submit's answer, with the organizer warnings: `fetch_failed`, `participants_dropped` (`count` players the round seated but the match does not show, e.g. private profiles) and `banned_character_played`.",
    },
    "rpc.stats.ingest.mix_search": {
        "summary": "Search a mix round's match by its players again",
        "description": "Permission: same as the import. Starts the round's search by its players again (`stats.match_search`): a fresh 24 h window with the import's backoff, due at the worker's next tick, also for a round recorded before the automatic search's window; a search still looking is left as it is. A single fit is filed as the round's match import, several or none end it as `not_found` again. 422 `unsupported_match_search` for a game whose matches cannot be found by players, 409 `match_search_settled` for a round that has statistics or a pending/done import. Answers 204.",
    },
    # ── impact baselines ──────────────────────────────────────────────────────
    "rpc.stats.impact.recompute_baselines": {
        "summary": "Recompute impact baselines",
        "description": "Permission: superuser. Rebuilds the native Overwatch baselines used for MVP-impact scoring (`stats.stat_baseline`) for the active formula version (`impact_v3`): per-role and per-hero mean/standard deviation of each impact feature's rate, the role scale, and the rank-quintile expectation and badge threshold, from the per-hero player facts and kill feeds of the most recent maps within the last 365 days (at most 5000 maps) across workspaces. Fails while the impact weights are not fitted. Returns the row count and formula version. Each run atomically replaces that discipline/version's rows and aborts rather than wiping them when aggregation yields nothing. Repeated runs are safe but scan the historical facts and clear the 10-minute baseline cache.",
    },
    # ── native rank collection ───────────────────────────────────────────────
    "rpc.stats.rank.user_history": {
        "summary": "User rank history",
        "description": "Permission: public; no authentication required. Returns a user's collected native rank time series with configurable granularity, date range, platform and role filters. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.game_account_history": {
        "summary": "Game account rank history",
        "description": "Permission: public; no authentication required. Returns one game account's rank time series (`discipline` names the game, default `overwatch`) with granularity, date range, platform and role filters; League series are per queue. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.user_current": {
        "summary": "Current user ranks",
        "description": "Permission: public; no authentication required. Returns a user's current collected native ranks for the requested platform. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.user_career": {
        "summary": "User game career",
        "description": "Permission: public; no authentication required. Every game account of the user shown on their public profile (accounts hidden from it are left out), with its upstream profile (display name, avatar, game attributes, whether it is public now) and, per platform and queue, its career as the game shows it now: time, games, winrate, per-10-minute rates, roles with their pool size and mains, and characters. Where the game publishes hero rates for the platform and queue, each character carries them (`meta`: pick, win and ban rate as fractions) at the account's current division in the character's role (every division when unranked there), and the queue its time-weighted `meta_fit` (pick rate) and `ban_exposure` (ban rate). A closed profile shows no career. A seasonal queue covers its current season. `discipline` query parameter names the game; 404 `rank_collection_unsupported` for a game that collects none.",
    },
    "rpc.stats.rank.play_days": {
        "summary": "User play days",
        "description": "Permission: optional authentication; the player always reads their own days; anybody else reads only the game accounts of the public profile, and gets 403 `sessions_private` once the player hides their sessions (`sessions_visible`). What the player played outside the site, collected from the growth of their game career: five weeks of played days with won, lost and drawn games, and one day in full: each queue, the sessions (the play between two updates of the game's profile), the characters with their per-10-minute rates against the player's own usual, and up to three things that went well and badly. A day runs from 06:00 to 06:00 in the reader's timezone. `day` (`YYYY-MM-DD`) names the day, the last played one by default; `tz` is an IANA timezone (default `Europe/Moscow`); `earlier` and `later` name a day of the neighbouring five weeks with play. A day is dated by the profile update that showed it: `spread` marks games of several days shown at once, and a day without games is absent, for the game may simply not have shown them. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects none.",
    },
    "rpc.stats.rank.play_refresh": {
        "summary": "Refresh my play days",
        "description": "Permission: authenticated (active) user, for their own player only (403 otherwise; 404 `player_not_linked` without a linked player). Reads the player's game accounts again ahead of the background sweep; an account read within the last ten minutes, or already queued, is left alone. Returns how many reads were enqueued: the new figures arrive in the play days a few seconds later, when `accounts[].fetched_at` moves. `discipline` query parameter names the game.",
    },
    "rpc.stats.rank.career_signals": {
        "summary": "Career signals for admission",
        "description": "Permission: workspace `rank.read` when `workspace_id` is given (only the game accounts of that workspace's players are read), otherwise global `rank.read`. For 1 to 200 `user_id` values: each player's current-season competitive role shares, hours, last time their profile changed, and signals: `profile_not_found`, `previously_found` (the tag resolved before: likely renamed), `profile_private`, `never_collected`, `renamed` (read by the account's stable id under another name), `low_hours_high_rank` (`value` = hours) and `inactive` (no change for 30 days). `discipline` query parameter names the game; 404 `rank_collection_unsupported` for a game that collects none.",
    },
    "rpc.stats.rank.career_health": {
        "summary": "Career collection health",
        "description": "Permission: workspace `rank.read` when `workspace_id` is given (only the game accounts of that workspace's players are counted), otherwise global `rank.read`. How much of the players' game careers the collector sees: players and accounts linked, found by the game now, with an open career, not found and never collected; and up to 200 accounts to fix: `lost` (the tag stopped resolving after it had, most recently seen first) and `renamed` (read by the account's stable id while the game shows another name). `discipline` query parameter names the game; 404 `rank_collection_unsupported` for a game that collects none.",
    },
    "rpc.stats.rank.stats": {
        "summary": "Rank collection health stats",
        "description": "Permission: workspace `rank.read` when `workspace_id` is given (aggregates are then scoped to the game accounts of that workspace's players), otherwise global `rank.read`. Aggregated native rank-collection health: account state counts by status and priority tier, snapshot coverage over 24h/7d, last successful capture, last-24h fetch-outcome mix with error rate, upstream circuit state, and the active config. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.fetch_log": {
        "summary": "Rank fetch log",
        "description": "Permission: workspace `rank.read` when `workspace_id` is given (rows are then scoped to the game accounts of that workspace's players), otherwise global `rank.read`. Lists native rank-collection fetch-log entries filtered by status, source and cursor. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.user_collection": {
        "summary": "User rank collection status",
        "description": "Permission: workspace `rank.read` when `workspace_id` is given (empty unless the player is a member of that workspace), otherwise global `rank.read`. Returns the native rank-collection status for each of a user's game accounts. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.collect": {
        "summary": "Trigger rank collection",
        "description": "Permission: workspace `rank.update` when `workspace_id` is given (only that workspace's players' accounts are touched), otherwise global `rank.update`. Enqueues a native rank-collection run for a user or specific linked game accounts and returns the enqueued count. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    "rpc.stats.rank.reenable_disabled": {
        "summary": "Re-enable disabled rank collection",
        "description": "Permission: workspace `rank.update` when `workspace_id` is given (only that workspace's players' accounts are requeued), otherwise global `rank.update`. Requeues game accounts that were auto-disabled by a transient upstream outage (status disabled -> pending, failure counter reset), spreading them across the collection interval; optionally limited to accounts that previously succeeded. Returns the re-enabled count. `discipline` query parameter names the game (default `overwatch`); 404 `rank_collection_unsupported` for a game that collects no ranks.",
    },
    # ── subscription collection admin ─────────────────────────────────────────
    "rpc.stats.subscription.stats": {
        "summary": "Subscription collection health stats",
        "description": "Permission: workspace `subscription.read` when `workspace_id` is given (aggregates are then scoped to that workspace), otherwise global `subscription.read`. Aggregated subscription-collection health: entitlement counts by state and provider, distinct-user check coverage over 24h/7d, last successful check, last-24h check-outcome mix with error rate, the number of open tournaments enforcing a subscription, and the active config.",
    },
    "rpc.stats.subscription.check_log": {
        "summary": "Subscription check log",
        "description": "Permission: workspace `subscription.read` when `workspace_id` is given (rows are then scoped to that workspace), otherwise global `subscription.read`. Lists append-only subscription check-log entries (the collection history) filtered by state, source, provider, auth user and cursor.",
    },
    "rpc.stats.subscription.user_collection": {
        "summary": "User subscription collection status",
        "description": "Permission: workspace `subscription.read` when `workspace_id` is given (only that workspace's entitlement is returned), otherwise global `subscription.read`. Returns the current subscription entitlement per workspace and provider for one player.",
    },
    "rpc.stats.subscription.collect": {
        "summary": "Trigger subscription collection",
        "description": "Permission: workspace `subscription.update` when `workspace_id` is given (the re-check is then limited to that workspace), otherwise global `subscription.update`. Runs a live subscription re-check for one player (optionally limited to specific providers) or sweeps every open tournament that requires a subscription, and returns the number of checks performed.",
    },
    # ── achievement calculate ─────────────────────────────────────────────────
    "rpc.stats.ach.calculate": {
        "summary": "Run achievement calculation",
        "description": "Permission: workspace `achievement.update` in the payload's `workspace_id`. Runs the achievement condition-tree engine over one discipline of a workspace (the required `discipline` must be enabled for it; optionally seeding that discipline's built-in rules first and scoping the run to given slugs) and returns the slugs actually evaluated, rejecting unknown slugs and a missing workspace_id with 400. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    "rpc.stats.ach.calculate_tournament": {
        "summary": "Calculate tournament achievements",
        "description": "Permission: workspace `achievement.update` in the tournament's workspace. Runs the achievement engine for a single tournament — the workspace is taken from the tournament unless an explicitly matching workspace_id is supplied — and returns the tournament id plus the slugs evaluated, 404ing on an unknown tournament and 422 when the required `discipline` is not the tournament's. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    # ── achievement rules admin (workspace-scoped) ────────────────────────────
    "rpc.stats.ach.condition_types": {
        "summary": "List condition types",
        "description": "Permission: workspace `achievement.read`. Returns the catalog of achievement condition-tree leaf types the required `discipline` (query) can evaluate, with their grain; a discipline with no conditions returns an empty list.",
    },
    "rpc.stats.ach.validate": {
        "summary": "Validate condition tree",
        "description": "Permission: workspace `achievement.read`. Validates an achievement condition tree against the required `discipline` and returns errors plus the inferred grain.",
    },
    "rpc.stats.ach.list": {
        "summary": "List achievement rules",
        "description": "Permission: workspace `achievement.read`. Pages a workspace's achievement rules with search, category, and enabled filters: every game's, or only the optional `discipline`'s (422 `discipline_not_installed` for an unknown code). Each rule names its own `discipline`.",
    },
    "rpc.stats.ach.get": {
        "summary": "Get achievement rule",
        "description": "Permission: workspace `achievement.read`. Returns a single achievement rule scoped to the workspace.",
    },
    "rpc.stats.ach.create": {
        "summary": "Create achievement rule",
        "description": "Permission: workspace `achievement.create`. Creates a workspace achievement rule in the explicit `discipline` after validating its condition tree, its `entity_id` character and enforcing slug uniqueness (409 when the slug belongs to a rule of any discipline). The discipline is immutable afterwards; the retired `hero_id` is rejected.",
    },
    "rpc.stats.ach.update": {
        "summary": "Update achievement rule",
        "description": "Permission: workspace `achievement.update`. Updates an achievement rule, revalidating and bumping its version on condition-tree change and re-running evaluation. Omitted fields are unchanged, `entity_id: null` clears the character link, an explicit `{}` tree is an empty tree; `discipline` and the retired `hero_id` are rejected.",
    },
    "rpc.stats.ach.delete": {
        "summary": "Delete achievement rule",
        "description": "Permission: workspace `achievement.delete`. Deletes a workspace achievement rule and returns no content, 404ing when the rule does not exist in that workspace.",
    },
    "rpc.stats.ach.seed": {
        "summary": "Seed achievement rules",
        "description": "Permission: workspace `achievement.create`. Seeds the required `discipline`'s built-in achievement rules into a workspace and returns seeded/removed counts; other disciplines' rules are never touched, a same-slug rule of another discipline is a 409 and a discipline with no catalog is a 422, both before any write.",
    },
    "rpc.stats.ach.reset": {
        "summary": "Reset achievement rules",
        "description": "Permission: workspace `achievement.update`. Hard-resets one discipline of a workspace by reseeding its rules and clearing that discipline's evaluation results, returning the new run. Other disciplines' rules, results and overrides are untouched.",
    },
    "rpc.stats.ach.export": {
        "summary": "Export achievement rules",
        "description": "Permission: workspace `achievement.read`. Returns a portable v2 JSON export payload (`discipline` + `entity_id` per rule) of a workspace's achievement rules of the required `discipline`. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    "rpc.stats.ach.import": {
        "summary": "Import achievement rules",
        "description": "Permission: workspace `achievement.create` in the target workspace, plus membership of (or superuser over) the source workspace when one is named. Imports portable v2 achievement rules (each names its discipline) into a workspace and returns the import result. The whole batch is validated before any write: v1/`hero_id`, an unknown or foreign character, a disabled discipline or an invalid tree reject it (400/422), a slug owned by a rule of another discipline is a 409. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    "rpc.stats.ach.evaluate": {
        "summary": "Evaluate achievement rules",
        "description": "Permission: workspace `achievement.update`. Triggers a manual achievement evaluation run for the required `discipline`: explicit rule ids must be that discipline's rules, absent ids select its enabled rules, an empty list selects none; the optional tournament must belong to the workspace and discipline.",
    },
    "rpc.stats.ach.runs": {
        "summary": "List evaluation runs",
        "description": "Permission: workspace `achievement.read`. Returns the 50 most recent achievement evaluation runs for a workspace.",
    },
    "rpc.stats.ach.rule_users": {
        "summary": "List rule's qualifying users",
        "description": "Permission: workspace `achievement.read`. Returns a paginated, sortable list of users who earned a rule's achievement with counts and first-qualified timestamps.",
    },
    "rpc.stats.ach.test": {
        "summary": "Test achievement rule",
        "description": "Permission: workspace `achievement.update`. Dry-runs a rule's condition tree (in the rule's own discipline) against an optional tournament of that discipline and returns the qualifying count plus a sample of results.",
    },
    "rpc.stats.ach.lib_workspaces": {
        "summary": "List library workspaces",
        "description": "Permission: workspace `achievement.read`. Lists other workspaces (visible to the caller) that have achievement rules of the required `discipline` available to import as a library.",
    },
    "rpc.stats.ach.lib_list": {
        "summary": "List library rules",
        "description": "Permission: workspace `achievement.read` in the target workspace, plus membership of (or superuser over) the source workspace. Lists the source workspace's achievement rules of the required `discipline` available for library import.",
    },
    "rpc.stats.ach.lib_import": {
        "summary": "Import library rules",
        "description": "Permission: workspace `achievement.create` in the target workspace, plus membership of (or superuser over) the source workspace. Imports selected achievement rules of the required `discipline` from a source workspace's library into the target workspace, warning on missing slugs; the same all-or-nothing validation as a portable import applies. Metered: over quota the call answers 429 with `code=rate_limited` and the exceeded limit in `details.limit_name`.",
    },
    "rpc.stats.ach.overrides_list": {
        "summary": "List achievement overrides",
        "description": "Permission: workspace `achievement.read`. Lists manual grant/revoke achievement overrides of the required `discipline` for a workspace.",
    },
    "rpc.stats.ach.override_create": {
        "summary": "Create achievement override",
        "description": "Permission: workspace `achievement.update`. Creates a manual achievement override (grant or revoke) for a user on a rule, stamped with the granting actor; a tournament or match it names must belong to the rule's workspace and discipline and agree with each other.",
    },
    "rpc.stats.ach.override_delete": {
        "summary": "Delete achievement override",
        "description": "Permission: workspace `achievement.update`. Deletes a manual achievement override scoped to the workspace.",
    },
    # ── catalog sync ──────────────────────────────────────────────────────────
    "rpc.stats.catalog.sync": {
        "summary": "Start a discipline's catalog sync",
        "description": "Permission: superuser only. Starts a background sync of the discipline module's catalog source (named in the snapshot's `source`) into catalog.entity, mirroring images to S3, and returns its first snapshot (`status: running`) at once. Existing rows keep their name and attrs; an existing parent is kept; a missing one is filled from the source; nothing is deleted. Stages run in order: `source`, then the discipline's kinds `mode`, `map`, `character`; a kind counts the images it actually downloads (`done`/`total`) and reports the rows it created, committing on its own. Every change is published whole as `catalog_sync.progress` on the caller's `user:{id}:catalog-sync` topic (non-durable). A failed sync is `status: failed` with `error.code` `catalog_source_unavailable` (the source timed out, is unreachable or answered an error), the code of the module's refusal (e.g. `catalog_conflict`), `interrupted` or `internal_error`; the stage it died in is `failed`, finished stages stay `done`. 404 for a discipline without a sync; 409 `catalog_sync_running` while a sync of the same discipline runs.",
    },
    "rpc.stats.catalog.sync_status": {
        "summary": "Read a discipline's catalog sync",
        "description": "Permission: superuser only. The discipline's last catalog sync snapshot, the same body `catalog_sync.progress` carries; `null` when nothing ran in the last 15 minutes, or when a running sync stopped reporting for 5 minutes (its worker died). 404 for a discipline without a sync.",
    },
    # ── global settings ─────────────────────────────────────────────────────
    "rpc.stats.settings.list": {
        "summary": "List global settings",
        "description": "Permission: superuser. Returns all global key/value settings.",
    },
    "rpc.stats.settings.get": {
        "summary": "Get global setting",
        "description": "Permission: superuser. Returns a single global setting by key.",
    },
    "rpc.stats.settings.upsert": {
        "summary": "Upsert global setting",
        "description": "Permission: superuser. Creates or updates a global setting by key, stamping the updating user.",
    },
    # ── public reads: statistics, /users/* and achievements ───────────────────
    "rpc.stats.statistics.character_playtime": {
        "summary": "Character playtime shares",
        "description": "Permission: public; no authentication required, though a hidden tournament, or with `user_id` a hidden workspace, 404s unless the optional identity may view it. Returns one discipline's paginated character playtime shares (fractions of the returned set, not seconds), optionally scoped to a user, tournament and workspace. 404 `discipline_not_installed` for an unknown game.",
    },
    "rpc.stats.statistics.character_leaderboard": {
        "summary": "Character leaderboard",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it. Returns a paginated player leaderboard for one character of the path discipline, resolved against the workspace context and its division grid. In a scoped read a row's `div` is a number on the workspace grid named by its `division_grid_version_id`, returned once in `division_grids`; with `workspace_id=all` it is the canonical number on the game's native ladder (`null` for a game without one), `division_grid_version_id` is `null` and `division_grids` empty. 404 when the id is not a character of that discipline.",
    },
    "rpc.stats.statistics.tournament_player_stats": {
        "summary": "Tournament player stats",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it (404 too for an unknown tournament). Returns every player's tournament average and rank for `impact_rank` (MVP placement), `kda`, `eliminations`, `deaths`, `assists`, `hero_damage_dealt` and `damage_delta` — the same values and ranks as the per-stat tournament leaderboard, pivoted by player (`player_id` is the user id); a player carries only the stats they have data for. Rank 1 is best: Deaths and the MVP placement rank ascending. `total_players` is the largest ranked population across those stats. `team`, `placement`, `division` and `character_ids` are the leaderboard row's.",
    },
    "rpc.stats.statistics.tournament_moments": {
        "summary": "Tournament moments",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it (404 too for an unknown tournament). Returns every moment of the tournament's parsed maps: one player killing at least four different players of the enemy team within 12 seconds of one round. Overlapping bursts of a player are one moment, the one with the most victims, then the shortest. `kills` counts distinct victims, `t` is the match time of the first kill, `round` the round it happened in, `map_index` the map's position in the series (null for a match not bound to a game). Most kills first, then the shortest; empty for a tournament without kill events.",
    },
    "rpc.stats.statistics.champion": {
        "summary": "Most-champion players",
        "description": "Permission: public; no authentication required, though a hidden workspace's board is empty unless the optional identity may view it. Returns paginated, sortable players ranked by tournaments won, across every game or only the optional `discipline` (404 `discipline_not_installed` for an unknown code), optionally workspace-scoped. Every workspace together leaves the hidden ones out.",
    },
    "rpc.stats.statistics.winrate": {
        "summary": "Top winrate players",
        "description": "Permission: public; no authentication required, though a hidden workspace's board is empty unless the optional identity may view it. Returns paginated, sortable players ranked by win rate (players with more than three tournaments), across every game or only the optional `discipline` (404 `discipline_not_installed` for an unknown code), optionally workspace-scoped. Every workspace together leaves the hidden ones out.",
    },
    "rpc.stats.statistics.players": {
        "summary": "Players almanac table",
        "description": (
            "Permission: public; no authentication required. Returns every player with at least one public"
            " tournament (substitute entries excluded), across every game or only the optional"
            " `discipline` (404 `discipline_not_installed` for an unknown code), optionally workspace-scoped: titles,"
            " tournaments, maps won/lost, map win rate (null without maps) and `low_sample` (three tournaments or"
            " fewer). `sort` = `titles` (default) | `tournaments` | `maps_won` | `winrate` (only players above the"
            " low-sample threshold), `order` = `desc` (default) | `asc`. `rank` is the competition rank (1, 2, 2, 4) over"
            " the whole population; the optional case-insensitive name search `query` filters the page without"
            " renumbering it, and `total` counts the filtered rows. Ties: win rate desc (null last), then name."
        ),
    },
    "rpc.stats.statistics.season": {
        "summary": "Season table",
        "description": (
            "Permission: public; no authentication required. Returns one season (the calendar year a tournament ended"
            " in) ranked by points, across every game or only the optional `discipline` (404"
            " `discipline_not_installed` for an unknown code), optionally workspace-scoped. A place earns 100, 70, 50,"
            " 40, then 25 (5-8), 10 (9-16) and 5 points, x1.5 in a field of 20 or more and x0.5 below 10, a half"
            " rounded up; a player's `points` are the sum of their best six tournaments (`counted`, best first)."
            " Public finished tournaments with teams of two or more count, substitutes earn nothing. `year` defaults"
            " to the latest season with results (`years` lists them, newest first); before 2026 it is a 422. `rank` is"
            " the competition rank (1, 2, 3, 3, 5) over the whole season; the optional case-insensitive name search"
            " `query` filters the page without renumbering it, and `total` counts the filtered rows. Ties: titles,"
            " podiums, then id."
        ),
    },
    "rpc.stats.statistics.records": {
        "summary": "All-time records",
        "description": (
            "Permission: public; no authentication required. Returns the all-time records of public"
            " tournaments (mixes never count), optionally workspace-scoped, in a fixed order; a record with no data is"
            " omitted. Always: `win_streak` (most consecutive series won by a player's team), `biggest_upset` (series"
            " won by the roster with the lower average SR, largest gap relative to the loser's), `underdog_champion`"
            " (champion with the lowest roster SR rank within its own tournament: `value` = rank, `of_total` = rated"
            " teams) and `closest_final` (a finished tournament's final with the highest closeness). With a"
            " `discipline` (404 `discipline_not_installed` for an unknown code) also the parsed-log records the game"
            " has: the highest single-map player `hero_damage`, `healing`, `eliminations`, `damage_blocked` and"
            " `solo_kills`, `most_mvps` (maps at impact rank 1) and `longest_map`."
        ),
    },
    "rpc.stats.statistics.maps": {
        "summary": "Map statistics",
        "description": (
            "Permission: public; no authentication required. Returns the path discipline's maps (404"
            " `discipline_not_installed` for an unknown game) grouped by the mode each game was played in (the game's"
            " or parsed map's own mode, not the map's catalog parent, so one map can sit under several modes; games"
            " without a mode in a last null bucket), optionally workspace-scoped, most played first. A game is one of"
            " a completed series of a public tournament: the series' confirmed games with a map when it has"
            " any, else its parsed maps, so nothing counts twice. `share` is a map's games over its mode's;"
            " `avg_duration_s` averages the parsed maps of that map and mode (null when none)."
        ),
    },
    "rpc.stats.users.get_profile": {
        "summary": "User profile",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns a player's profile resolved against the workspace context; `workspace_id=all` leaves out the tournaments of hidden workspaces for everyone, here and in every read about one player. With `discipline` it is that game's profile (its tournaments, roles and characters on that game's division grid) and `games` is empty. Without it the header aggregates span every game, `roles`/`character_statistics` are empty, `most_played_character` is null, and `games` lists one summary per game played (`discipline`, that game's `roles` without their grid version, `tournaments_count`, `tournaments_won`), most tournaments first, ties in installed order. Every `tournaments[]` entry carries its `discipline`; only `roles[]` carry a `division_grid_version`.",
    },
    "rpc.stats.users.draft_card": {
        "summary": "User draft card",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns the draft room's player card for a user in the required `discipline`: career record, per-role and per-character map records, MVP maps and the last five tournaments, scoped to the workspace.",
    },
    "rpc.stats.users.overview": {
        "summary": "Users overview",
        "description": (
            "Permission: public; no authentication required, though a hidden workspace's list is empty unless the "
            "optional identity may view it. Returns a paginated, workspace-normalized "
            "player overview table built from the workspace grid. `workspace_id=all` reads across every "
            "workspace that is not hidden instead: divisions (the `divisions` filter and every role's `division`) are then canonical "
            "numbers on the game's native ladder, each rank resolved on its own tournament's grid first; "
            "`division_grid_version_id` is `null`, `division_grids` is empty, and for a game without a native "
            "ladder `division` is `null` and `divisions` is a 422 `division_grid_required`. A missing `workspace_id` is a 400. The optional "
            "`discipline` narrows every aggregate to one game; without it the aggregates span every game, "
            "`roles` and `top_characters` are empty and `role`/`divisions` are a 422 (`<param> requires "
            "discipline`). Every row lists the games the player played in `disciplines`. `query` finds the players "
            "`/users/search` finds, by nickname or by an account shown on their profile."
        ),
    },
    "rpc.stats.users.overview_stats": {
        "summary": "Users overview stats",
        "description": (
            "Permission: public; no authentication required, though a hidden workspace's are zero unless the "
            "optional identity may view it. Returns aggregate statistics for the "
            "players-overview table computed against the workspace grid, or across every workspace that is not hidden "
            "with `workspace_id=all` (`division_counts` then on the game's native ladder: empty for a game without "
            "one, where `divisions` is a 422 `division_grid_required`). Without the optional `discipline` "
            "the counts span every game and `role_counts`, `flex_count`, `flex_declared_count` and "
            "`division_counts` are empty; `role`/`divisions` are then a 422."
        ),
    },
    "rpc.stats.users.overview_catalog": {
        "summary": "Users overview catalog",
        "description": (
            "Permission: public; no authentication required, though a hidden workspace's is empty unless the "
            "optional identity may view it. Returns the A-Z player catalog for the "
            "players-overview table from the workspace grid, or across every workspace that is not hidden with "
            "`workspace_id=all` (native-ladder divisions, as in the overview). Without the optional `discipline` the cards span every "
            "game with empty `roles`/`top_characters`; every card lists its `disciplines`; `role`/`divisions` "
            "are then a 422."
        ),
    },
    "rpc.stats.users.sub_roles": {
        "summary": "Sub-roles players play",
        "description": (
            "Permission: public; no authentication required. Returns, per role, the sub-role each of 1-200 players "
            "(repeated `user_id`; none, more or a non-integer is a 422) plays in the required `discipline`. The newest "
            "sub-role an organizer's roster gave the player on the role in the last 180 days wins and is returned as "
            "its workspace wrote it. Otherwise it is told from the player's hero time on the role in tournaments of "
            "the last 365 days: the likelier sub-role from 0.75 confidence, `generalist` below it, nothing for less "
            "than an hour of play. Covers every workspace; hidden tournaments and hidden workspaces are left out for "
            "everyone, and mixes never count. A player with nothing to show is absent, and `users` is empty for a "
            "game without calculated sub-roles. New logs show within the hour."
        ),
    },
    "rpc.stats.users.compare": {
        "summary": "Compare users",
        "description": (
            "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the "
            "optional identity may view it. Returns a head-to-head comparison between the given user and "
            "others, resolved against the `workspace_id` workspace's division grid and tournaments, or "
            "across every workspace with `workspace_id=all` (the default), where `div_min`/`div_max` are canonical "
            "numbers on the game's native ladder (a 422 `division_grid_required` for a game without one)."
        ),
    },
    "rpc.stats.users.compare_characters": {
        "summary": "Compare user characters",
        "description": (
            "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the "
            "optional identity may view it. Returns a per-character head-to-head comparison for the given user "
            "against others in the required `discipline`, resolved against the `workspace_id` workspace's division "
            "grid and tournaments, or across every workspace with `workspace_id=all` (the default; `div_min`/`div_max` "
            "then on the game's native ladder, a 422 `division_grid_required` without one). A character or "
            "map id of another game is a 404; a `stats` code the game does not declare as a character stat is a 422 "
            "`stat_not_declared`."
        ),
    },
    "rpc.stats.users.tournaments": {
        "summary": "User tournaments",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns the tournaments a player participated in — every game's, or only the optional `discipline`'s (404 `discipline_not_installed` for an unknown code) — scoped to the workspace context and grid, as `results`; each row names its own `discipline` and the `division_grid_version_id` its divisions are tiers of, and `division_grid_versions` carries each of those versions once (ordered by id). A roster player's `characters` are references (`id`, `slug`, `name`, `image_path`). `has_player_stats`: whether anybody in the tournament has an MVP placement.",
    },
    "rpc.stats.users.tournament": {
        "summary": "User tournament stats",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it. Returns a player's participation and stats for one tournament, resolved against that tournament's division grid.",
    },
    "rpc.stats.users.tournament_encounters": {
        "summary": "User tournament encounters",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it. Returns a player's encounters (with per-match stats) within one tournament — the lazy detail behind the Tournaments-tab dossier, fetched only for the tournament currently open in the UI. Each match carries its `map` and its own `mode` (null when none), the viewer's facts, and `member_totals` limited to the stats the game's match renderer ranks the viewer against.",
    },
    "rpc.stats.users.tournament_leaderboard": {
        "summary": "Tournament stat leaderboard",
        "description": "Permission: public; no authentication required, though a hidden tournament 404s unless the optional identity may view it. Returns every player in a tournament ranked by a single stat — the full ranked list behind a user's per-stat rank/total on the tournament-stats page. Inverse stats like Deaths rank ascending. The `stat` must be one of the ranked tournament stats. Each row also names the player's `team` (the one they played most of their ranked maps for, a stand-in's included; null without one), its final `placement` (null until the tournament is finished), their `division` on the tournament's grid and up to three `character_ids`, longest played first.",
    },
    "rpc.stats.users.maps": {
        "summary": "User maps",
        "description": "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the optional identity may view it. Returns a player's paginated, sortable per-map record (win/loss/draw/winrate), optionally workspace-scoped. `mode_id` counts only the matches played in that mode (the match's own mode, not the map's catalog parent).",
    },
    "rpc.stats.users.maps_summary": {
        "summary": "User maps summary",
        "description": "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the optional identity may view it. Returns aggregate totals for a player's per-map record, optionally workspace-scoped; `mode_id` filters by the match's own mode as in the per-map list.",
    },
    "rpc.stats.users.encounters": {
        "summary": "User encounters",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns a player's paginated encounters — every game's, or only the optional `discipline`'s (404 `discipline_not_installed` for an unknown code), each naming its own `discipline` — filterable by result, stage, MVP (`mvp1` needs `discipline`, else 422), log availability, and opponent. `sort=played_at` lists the completed encounters first in either order, then the unplayed ones by schedule. Expansions are opt-in through `entities` (repeatable): `tournament`, `stage`, `stage_item`, `teams`, `teams.players` (implies `teams`; `user_team_id` is then the seat that names the player, else the team they are registered in, else null) and `matches` (`matches.map` is the same: a match always carries its `map` and its own `mode`, null when none). An entity not requested is null/empty and not read. Each match carries the viewer's facts and `member_totals` limited to the stats the game's match renderer ranks the viewer against.",
    },
    "rpc.stats.users.matches_summary": {
        "summary": "User matches summary",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns aggregate match totals for a player, optionally workspace-scoped.",
    },
    "rpc.stats.users.characters": {
        "summary": "User characters",
        "description": "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the optional identity may view it. Returns a player's paginated per-character stats in the required `discipline` for the requested stat names, optionally scoped to a tournament and workspace; rejects invalid stat values with 422. Each row also carries the player's scoped map record on the character (`games`/`win`/`loss`/`draw`; a draw is a game, not a win), every player's discipline-wide `win_rate_all` (unscoped, like `avg_10_all`) and the player's career-best game (`record`) in the stat the character's class is judged by. `best_all`, everyone's best game, is null when it was played in a tournament the public may not see. `avg_10` and `avg_10_all` are null, not zero, when no match has a length to average over.",
    },
    "rpc.stats.users.teammates": {
        "summary": "User best teammates",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns a player's paginated, sortable best teammates by winrate and shared tournaments, optionally workspace-scoped.",
    },
    "rpc.stats.users.rivals": {
        "summary": "User rivals",
        "description": "Permission: public; no authentication required, though a hidden workspace 404s unless the optional identity may view it. Returns the enemies a player traded the most kills with in the required `discipline`, over the tournament maps with a kill feed: `kills` is how often the player killed the rival, `deaths` how often the rival killed the player, `maps` how many such maps they played on opposite sides. The top-level `maps` counts all the player's maps with a kill feed. `workspace_id` is required (`all` for every workspace, else 400); `limit` is 1-20, 6 by default. Most kills between the two first, then maps, then id; empty without parsed logs.",
    },
    "rpc.stats.achievements.get": {
        "summary": "Get achievement",
        "description": "Permission: public; no authentication required, though a hidden workspace's achievement is a 404 unless the optional identity may view it. Returns a single achievement rule by id (with its `discipline`/`entity_id`; `entities=entity` expands the character), 404 if not found. Pooled numbers use the rule's own discipline.",
    },
    "rpc.stats.achievements.list": {
        "summary": "List achievements",
        "description": "Permission: public; no authentication required, though a hidden workspace's list is empty unless the optional identity may view it. Returns a paginated, sortable list of achievements optionally filtered by workspace. Each rule carries its `discipline` and `entity_id`; `entities=entity` expands the linked character. The cross-workspace view lists one rule per (discipline, slug), none of a hidden workspace, and divides earners by that discipline's players.",
    },
    "rpc.stats.achievements.user": {
        "summary": "User achievements",
        "description": "Permission: public; no authentication required, though a hidden tournament or workspace 404s unless the optional identity may view it. Returns a player's earned (and optionally locked) achievements, scoped by tournament or without-tournament and workspace, and optionally to one game's rules (`discipline`; unknown code 404 discipline_not_installed); rejects combining tournament_id with without_tournament=true. `tournaments` and `matches` (where each was earned) are filled only when `entities` names them; otherwise they are empty and not read.",
    },
    "rpc.stats.achievements.users": {
        "summary": "Achievement earners",
        "description": "Permission: public; no authentication required, though a hidden workspace's list is empty unless the optional identity may view it. Returns a paginated list of players who earned a given achievement.",
    },
    # ── annual recap ─────────────────────────────────────────────────────────
    "rpc.stats.recap.catalog": {
        "summary": "Annual recap catalog",
        "description": "Permission: public; an optional identity personalises the answer. Returns `{years, admin, authenticated}`: the available years, newest first, each `{year, asOf, phase (preview|open|frozen), personal, heroImage, scopes[{id, name, personal}]}` — only years and scopes that exist for the viewer. Calendar years are Europe/Moscow: a future year is a `preview` visible only to an authenticated active superuser, the recap is `open` from Dec 25 and `frozen` from Jan 1, past years stay available. `heroImage` is the image URL of the viewer's own most-played hero in the `all` aggregate, or null — never another player's, and null when the viewer has no such story or the aggregate is not public. The one in-site `recap.ready` notification per account and season is written by the stats worker, not by this call. Never cached: `Cache-Control: private, no-store`.",
    },
    "rpc.stats.recap.story": {
        "summary": "Own annual recap story",
        "description": "Permission: authenticated. Returns the viewer's own story of the path `year` for the `scope` (`all` or a numeric workspace id): `{year, asOf, phase, scope{id, name}, player, shares}`, where `shares` maps each card kind (`personal`, `awards`, `duo`) the viewer has published to its share token. `player_id` is honoured for an active superuser only (admin preview of another player); anyone else always gets their own story, and no other player's history or any player directory is exposed. A future year is a preview for superusers only. Never cached: `Cache-Control: private, no-store`.",
    },
    "rpc.stats.recap.community": {
        "summary": "Community annual recap",
        "description": "Permission: public; an optional identity decides preview visibility. Returns `{year, asOf, phase, scope{id, name}, community}` — the aggregate recap of the path `year` for one workspace `scope`, or the `all` aggregate. Shareable by URL once the recap is open; before that only an authenticated active superuser sees it. Never cached: `Cache-Control: private, no-store`.",
    },
    "rpc.stats.recap.publish": {
        "summary": "Publish a recap card",
        "description": "Permission: authenticated. Takes no body. Snapshots the viewer's own recap card of `kind` (`personal`, `awards` or `duo`) for the path `year` and `scope` — limited strictly to the fields shown on that card — and returns `{token}`, a random URL-safe token readable by anyone at `GET /recap/cards/{token}`. Only an explicit call publishes; viewing or downloading a card never does. An admin preview cannot be shared before the recap is open. Never cached: `Cache-Control: private, no-store`.",
    },
    "rpc.stats.recap.revoke": {
        "summary": "Revoke a recap card",
        "description": "Permission: authenticated. Takes no body. Withdraws the viewer's own published card of `kind` for the path `year` and `scope` and returns `{revoked}` — false when nothing was published. The token stops resolving at once. Never cached: `Cache-Control: private, no-store`.",
    },
    "rpc.stats.recap.card": {
        "summary": "Read a shared recap card",
        "description": "Permission: public; no authentication required. Returns the snapshot a player published, by its share token: a card object discriminated by `kind` (`personal`, `awards`, `duo`) with `year` and the display `scope` name, holding only the fields of that card — never a profile or history. 404 for an unknown or revoked token. Never cached: `Cache-Control: private, no-store`.",
    },
}
