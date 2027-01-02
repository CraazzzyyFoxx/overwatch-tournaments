# Stats Service (stats-svc, stats-worker)

Stats owns everything that turns raw match artefacts into domain data — match-log files uploaded
from the tournament admin or dropped into a Discord channel, rank telemetry polled from each game's
upstream, the declarative achievement engine evaluated on top of parsed results, and the MVP impact
scoring derived from match statistics — and the public reads over that data: the statistics almanac,
character and map statistics, the `/users/*` player statistics and the achievement reads. It also
syncs discipline catalogs through their modules (OverFast for Overwatch, Data Dragon for LoL).

It is two headless FastStream processes from one image (`owt-stats`), on RabbitMQ: no HTTP server,
no uvicorn. The **RPC process** (`stats-svc`) answers request/reply RPC on `rpc.stats.<method>`,
published by the Go gateway (the only process speaking HTTP to the outside) under `/api/v1` with an
`x-deadline-ms` budget, with an `{ok, data, error}` envelope. The **worker** (`stats-worker`) runs
every durable queue consumer and every schedule and answers no RPC. Ingest work is minutes-long,
IO-bound and bursty — one log parse holds a database session and one unacked delivery for as long as
the file takes — so it lives only in the worker: a decode never delays an RPC reply, the interactive
reads never share a channel with it, and exactly one process family owns the schedules.

| | `stats-svc` | `stats-worker` |
| --- | --- | --- |
| Compose service | `stats-svc` | `stats-worker` |
| Entry point | `serve_rpc.py` | `serve_worker.py` |
| Run command | `faststream run serve_rpc:app` | `faststream run serve_worker:app` |
| Registers | typed `rpc.stats.*` handlers only; the public reads on a channel of their own | `stats.ingest.<discipline>` (selected) + upload/tournament fanout, achievements, `tournament_encounter_completed`, `tournament_encounter_games_changed`, `discord_member_changed`, the `cache.invalidated` consumer, the selected disciplines' own jobs (rank fetch and registration rank checks: OverFast for Overwatch, Riot API for LoL, deadlock-api for Deadlock, RivalsTracker for Marvel Rivals) |
| Schedules | outbox drain | rank collection, stall reaper (selected disciplines), failed-log retention, match fetch (selected disciplines), subscription collection, outbox drain; the debounced `stats.mv_entity_global_stats` refresh |
| Health | `GET :9100/health` | `GET :9100/health` |

Both share `src/core/lifecycle.py` (broker/cache/realtime/quota wiring, observability, client
close order). `GET /health` on the metrics listener (`WORKER_METRICS_PORT`, 9100 in dev and prod)
returns 200 only once the process finished starting, its broker connection answers and every one
of its consumers is running; otherwise 503 with the reason. `/metrics` stays Prometheus.

- **Selecting disciplines:** `STATS_DISCIPLINES` (comma-separated installed discipline codes, e.g.
  `overwatch,lol`). Omitted = every installed discipline. A configured empty value, an empty entry,
  a duplicate or an unknown code stops both processes at startup: there is no fallback.
- **Transport:** RabbitMQ request/reply (`rpc.stats.*`); no HTTP
- **Metrics:** Prometheus on `WORKER_METRICS_PORT` (dev 9100, prod 9100 in each container)

System overview: [`../../docs/architecture.md`](../../docs/architecture.md). Code layering:
[`../ARCHITECTURE.md`](../ARCHITECTURE.md). Shared kernel: [`../shared/README.md`](../shared/README.md).

## Responsibilities

- **Match-log ingestion** — owns the `stats.ingest_job` lifecycle and native observations in
  `stats.match`, `stats.match_team`, `stats.match_player`, `stats.segment`, `stats.match_line`,
  `stats.round_line` and `stats.event`. One match belongs to one existing live encounter game. A line
  holds every stat of one player in one match (or round), in total or on one character, as an array
  indexed by `stats.stat_def.slot`; `shared/repository/stats_queries.py` is how readers take a stat out of it.
- **Catalog name resolution** — Overwatch map/gamemode/hero names resolve through canonical names
  or `catalog.entity.aliases`, scoped to the discipline and kind, never through code. Unknown names
  fail the attempt rather than silently dropping observations. After rollback, their
  `catalog.alias_miss` breadcrumbs are committed separately with the actual `stats.ingest_job` id;
  adding the missing alias and explicitly retrying preserves the original raw bytes.
- **Player resolution from logs** — resolves real workspace members and historical game
  participations, including substitutes and event-only players. Roster snapshot repairs and
  battlenet renames share the observation transaction; ingestion does not grant workspace access.
- **Native rank collection** — each game's module collector selects due accounts in `rank.account_state`
  (its `discipline`), fetches them upstream (Overwatch: the whole OverFast profile per BattleTag; LoL:
  Riot API Solo/Duo and Flex per Riot ID; Deadlock: deadlock-api `/v1/players/rank`, up to 1000 Steam
  accounts per request; Marvel Rivals: RivalsTracker per self-declared UID) and keeps the
  per-account collection state, snapshot series and fetch log.
- **Overwatch profile and career collection** — the same OverFast poll also keeps the account's current
  profile (`rank.account_profile`: name, avatar, namecard, title, endorsement level, Blizzard career id)
  and its current career statistics per platform, queue and hero (`rank.career_snapshot`, one row per
  season, updated only when the series moved; competitive rows carry their season, since Blizzard shows only
  the last season played). Written after the poll's ranks commit, in a transaction of its own: a failure is logged
  and costs no ranks. A BattleTag that stops resolving is read by its stored Blizzard id (a renamed
  account); the id is resolved through Blizzard's player search, at most once a week per account. A daily
  snapshot of Blizzard's hero pick, win and ban rates goes to `rank.character_rate` (PC, Europe:
  competitive overall, per division and per map; quick play overall). `account_profile.is_public` records
  whether the poll saw the career: the `private` status only means "no competitive rank".
- **Overwatch play sessions** — a poll that finds the career moved also keeps the difference as a session
  (`rank.play_session`: games won and lost, time and per-hero counters of one account and queue between two
  changes of its profile). Blizzard publishes totals, never matches, and often only once the game is closed, so
  a session is dated by the profile's own "last changed" moment. A first read, a profile just reopened, counters
  that fell and a growth no time since the last change could hold (another person behind the BattleTag) are
  starting points, not play.
- **Play days** — `rank.play_days` (`GET /users/{id}/play-days`): the sessions added up per gaming day (06:00 to
  06:00 on the reader's clock), one day in full with its heroes against the player's own usual and up to three
  things that went well and badly (`shared/disciplines/overwatch/collector/sessions.py`). The player always reads
  their own; others only public accounts, and nothing once the player hides them (`players.user.sessions_visible`,
  on by default). A day whose rank moved in games Blizzard hides is listed with `ranked_hidden`.
  `rank.play_refresh` (the player only) reads their accounts again ahead of the sweep when the last read is older
  than ten minutes. discord-service's `/session` draws the same answer.
- **Career reads** — `rank.user_career` (public, `GET /users/{id}/career`): each account on the player's
  public profile with its profile and, per platform and queue, the career as the game shows it now (time,
  games, winrate, per-10-minute rates, roles with pool size and mains, heroes; competitive covers the
  current season); a closed profile shows no career. `rank.career_signals` (`rank.read`,
  `GET /admin/rank/career-signals?user_id=…`, up to 200 players): competitive role shares, hours, last
  profile change and the admission signals `profile_not_found`, `previously_found`, `profile_private`,
  `never_collected`, `renamed`, `low_hours_high_rank`, `inactive`. Both read the newest row of each
  career series (`shared/disciplines/overwatch/collector/portrait.py`); the public read compares each
  hero with the game's newest rates at the account's division in its role (`meta`, `meta_fit`,
  `ban_exposure`). `rank.career_health` (`rank.read`, `GET /admin/rank/career-health`): players and
  accounts found, open, not found and never collected, and the `lost`/`renamed` tags to fix.
- **Achievement evaluation** — owns the condition-tree engine, the rules admin surface, the
  evaluation runs and the manual grant/revoke overlay.
- **MVP impact scoring** — derived stats (`ImpactPoints`, `ImpactRank`, `OverperformanceScore`,
  `OverperformanceBadge`, the `Contrib*` feature contributions), the versioned baselines they are scored against, and the
  idempotent historical backfill. The Workshop decoder and these formulas are the Overwatch module's (`shared/disciplines/overwatch/`: `ingest`, `impact`, `baselines`, `backfill`); stats-service reaches them through `shared.disciplines`.
  A Workshop log without a single kill keeps its captures, payload progress and round ends as events (`objectives`).
- **Subscription entitlement collection** — periodic and on-demand re-checks of Boosty (Discord
  roles, asked of discord-service over RabbitMQ) and Twitch subscription entitlements used as a
  registration admission condition.
- **Public reads** — the statistics almanac (champion/winrate boards, players table, all-time
  records), one game's character playtime, leaderboard and maps, the `/users/*` player statistics
  (overview grid, profile, draft card, tournament/encounter/map/character/teammate/match histories,
  comparisons) and the achievement reads, with their Redis read caches, the `cache.invalidated`
  consumer that keeps them fresh and the global character-stats materialized view.
- **Global settings.** The per-tournament Discord channel binding (`stats.discord_channel`) is
  discord-service's (`rpc.discord.channel.*`).

## Interface

RPC namespace: `rpc.stats.*` (single namespace, registered in `src/rpc/`).

| Method group | Surface |
| --- | --- |
| `rpc.stats.logs.*` | Match-log admin: queue depths, processing history and stats (with each job's structured error, observation revision, current-provenance flag, while awaiting link its document teams and, for two weeks after the upload, what a done raw log lacks), upload, retry (`reparse` + `expected_revision` for a done log), whole-tournament reprocess |
| `rpc.stats.ingest.*` | Canonical ingest: `submit`/`get` (workspace API key with `stats.ingest`) and the admin `bind` of an awaiting-link job to a game with the operator's team map |
| `rpc.stats.rank.*` | Public rank reads (user and game-account history, current ranks, the game career), a player's play days and their refresh, plus collection admin: health stats, fetch log, career signals, trigger collection, re-enable auto-disabled accounts. `?discipline=` (default `overwatch`) picks the game's collector; a game without one answers 404 `rank_collection_unsupported` |
| `rpc.stats.ach.*` | Achievement rules CRUD, condition-type catalog and tree validation, seed/reset, export/import and cross-workspace library import, evaluation trigger and runs, rule test/dry-run, qualifying-user list, manual overrides |
| `rpc.stats.subscription.*` | Subscription collection admin: health stats, check log, per-user entitlement, trigger a re-check or a sweep |
| `rpc.stats.impact.*` | Superuser recompute of the impact-scoring baselines |
| `rpc.stats.catalog.sync`, `rpc.stats.catalog.sync_status` | Superuser `POST`/`GET /api/v1/admin/catalog-sync/{discipline}`: POST starts a background sync through `shared.disciplines` from that module's source (OverFast, Data Dragon, deadlock-api, valorant-api.com or the Marvel Rivals Wiki) and returns its first snapshot, 409 `catalog_sync_running` while one runs; GET reads the snapshot from Redis (`catalog_sync:{discipline}`, `null` when none). Stage changes are published to the starter's `user:{id}:catalog-sync` topic (`src/services/catalog_sync.py`) |
| `rpc.stats.settings.*` | Superuser global settings CRUD (`public.settings`) |
| `rpc.stats.statistics.*` | Public statistics: `character_playtime`, `character_leaderboard`, `maps`, `champion`, `winrate`, `players`, `season`, `records`, `tournament_player_stats`, `tournament_moments` (see [Public reads](#public-reads)) |
| `rpc.stats.users.*` | Public `/users/*` player statistics: `overview`, `overview_stats`, `overview_catalog`, `compare`, `compare_characters`, `get_profile`, `draft_card`, `tournaments`, `tournament`, `tournament_encounters`, `tournament_leaderboard`, `maps`, `maps_summary`, `encounters`, `matches_summary`, `characters`, `teammates`, `rivals`. The player directory, search and name lookup stay app-service's (`rpc.app.users.{list,search,by_name}`) |
| `rpc.stats.achievements.*` | Public achievement reads: `list`, `get`, `user` (a user's earned/locked achievements), `users` (the earner list of one achievement). Not to be confused with the `rpc.stats.ach.*` rules admin |

The full method list with request/response schemas is published at `/api/docs`, generated from
`src/openapi_schemas.py` (`OPERATIONS`) and `src/openapi_docs.py` (`DOCS`).

### Public reads

| HTTP (`GET /api/v1/…`) | Subject |
| --- | --- |
| `statistics/{discipline}/characters/playtime`, `statistics/{discipline}/characters/{entity_id}/leaderboard`, `statistics/{discipline}/maps` | `rpc.stats.statistics.{character_playtime,character_leaderboard,maps}` |
| `statistics/champion`, `statistics/winrate`, `statistics/players`, `statistics/season`, `statistics/records` | `rpc.stats.statistics.{champion,winrate,players,season,records}` |
| `tournaments/{id}/player-stats`, `tournaments/{id}/moments` | `rpc.stats.statistics.{tournament_player_stats,tournament_moments}` |
| `users/overview`, `users/overview/stats`, `users/overview/catalog` | `rpc.stats.users.{overview,overview_stats,overview_catalog}` |
| `users/{id}/profile`, `users/{id}/draft-card` | `rpc.stats.users.{get_profile,draft_card}` |
| `users/{id}/compare`, `users/{id}/compare/characters` | `rpc.stats.users.{compare,compare_characters}` |
| `users/{id}/tournaments`, `users/{id}/tournaments/{tournament_id}`, `…/encounters`, `…/leaderboard` | `rpc.stats.users.{tournaments,tournament,tournament_encounters,tournament_leaderboard}` |
| `users/{id}/maps`, `users/{id}/maps/summary`, `users/{id}/encounters`, `users/{id}/matches/summary`, `users/{id}/characters`, `users/{id}/teammates`, `users/{id}/rivals` | `rpc.stats.users.{maps,maps_summary,encounters,matches_summary,characters,teammates,rivals}` |
| `achievements`, `achievements/{id}`, `achievements/{id}/users`, `achievements/user/{user_id}` | `rpc.stats.achievements.{list,get,users,user}` |

Gateway route tables: `gateway/internal/stats/routes.go` (`PublicReadRoutes`, `AchievementsSubtreeRoutes`); the
anonymous response-cache allowlist is `PublicCacheableReads` (`cacheable.go`). Handlers: `src/rpc/statistics.py`,
`src/rpc/users.py`, `src/rpc/achievement_reads.py`, over `src/services/{statistics,hero,map,user,achievement_reads}`
(layering enforced by the `read-services-layers` contract in `.importlinter`).

**Disciplines.** Every game-shaped statistics read names its `discipline` (422 absent, 404 `discipline_not_installed`),
except the champion/winrate boards, the players table and the records, where it is optional (absent or `all`: every
game; the parsed-log records then are left out). Every `/users/*` statistics read takes a required `discipline`, except
the tournaments and encounters tabs, where it is optional (absent or `all`: every game, each row naming its own
`discipline`; `mvp1` then is a 422); the per-tournament reads use their tournament's own game. Readers use native
`stats.match_line`/`stats.stat_def` queries bound to the request's explicit discipline (`UserService.of(code)`,
`HeroQueries.of(code)`) and workspace-member ownership; historical observations survive membership removal. The
per-user maps read filters by `mode_id` and expands `parent` / `character_stats`. GET role filters carry JSON
`RoleRef`s: on overview, overview stats and overview catalog reads omission means no filter, while explicit
`role=null` selects no rated-role assignment (the UI's Flex chip); compare controls do not offer Flex.

**Hidden workspaces.** A read about one player (`users/{id}/*`, `achievements/user/{user_id}`,
`statistics/{discipline}/characters/playtime?user_id=`) leaves the tournaments
and achievement rules of hidden workspaces out of the all-workspaces scope for every viewer: `community_scope`
(`shared/services/tournament/visibility.py`). Scoped to a hidden workspace it answers its members and superusers and is
a 404 for the rest: `gate_workspace` (`src/rpc/_common.py`), before the cached read. An all-time character record set in
a tournament the public may not see is not shown (`best_all` is null).

The lists follow the same split: the users overview with its stats and catalog, the achievements list and the
champion/win-rate boards. Over all workspaces they leave hidden ones out, rows and counts, so a player of hidden
workspaces alone is not in the directory. Scoped to a hidden workspace they answer its members and superusers and are
empty for the rest (`workspace_visible`, `src/rpc/_common.py`). The directory's logs, role and division filters match a
member by rows of any visible workspace and of the requested one, never of another hidden one (`visible_facts_scope`).
One achievement of a hidden workspace is a 404 for the rest, and its earners are empty, both like a missing one.
Achievement rarity and the discipline-wide character averages and win rates still count hidden workspaces and hidden
tournaments.

**Hidden tournaments.** An organizer's preview, or the container of a workspace's scrims, counts nowhere in those same
reads, whatever the scope and the viewer: the cached answers are shared, so its organizers and the player get what
everybody gets. Lists, totals, opponents, maps, characters, teammates, placements, roles, awards earned there (an
award's other earnings stay) and the directory's filters all follow `community_history_scope` / `visible_facts_scope`.
A read of one `tournament_id` is gated by `gate_tournament` instead and answers whoever may see that tournament.
Mix games are not in a player's history at all: their stats stay inside the mix.

**Semantics.** Profile and achievement match expansions bulk-load bound games and their historical participant slots:
home/away means slots 1/2, never ingestion source order or today's active seats. `map_index` is the game's position.
Hidden-tournament policies, strict >60-second character qualification, the 600-second leaderboard threshold, rank
ties and null handling are preserved. Profile/comparison per-10 denominators are match duration; character
leaderboards use character playtime. A character comparison scales only summed stats to 10 minutes: accuracy and K/D
are a mean over the maps. A side under 600 seconds on the character has null averages. A comparison baseline is the
players with a map in a finished tournament, not every account; a pair carries `baseline.head_to_head`. Comparison and overview
placements count a tournament once, by the member's final team, and their map records include team-less seats.
MVP placement is `ImpactRank` (absent for an unscored player, never 0). See
[player statistics semantics](../../docs/users-identity.md#93-public-player-app-service-identity-stats-service-statistics).
Native floating-point reductions have a fixed observation order: match and historical workspace member, then
character/stat identity when a group spans them; rolled-up character totals use character identity order. A last-bit
difference against the legacy executor can move a displayed total by 0.01 at a rounding boundary; the P4 parity
policy proves these changes bit-for-bit from the frozen operands.

**Channel.** `serve_rpc.py` registers the three read modules on `_PUBLIC_READS_CHANNEL`, a channel of their own with
`RPC_PREFETCH_COUNT`. That prefetch applies per consumer (FastStream `global_qos=False`), not to the channel, so it does
not ration a burst of cold 20–30 s compare reads against the admin/ingest RPC handlers: all of them draw on the
process's one pool of `RPC_PREFETCH_COUNT` handler permits (`shared.rpc.deadline.configure_rpc_concurrency`).

**Read caches.** The `/users/*`, map, all-time-record and achievement-rarity reads are cashews caches declared with
`shared.services.cache_generations.versioned` on Redis `/4` (prefix `backend:`; `lock:`, `LOCK` and `PING` are
registered there too for stampede protection, `src/core/caching.py`). Their keys carry the
`shared.services.user_cache` generations: `TOURNAMENT_DATA` (every tournament write `emit`s it), the subject user's
generation (bumped by app-service profile/identity edits) and, for the compare reads, any user's. The records
(`RECORDS_GENERATIONS`) add `tournament.encounters` and live until the data changes; app-service bumps the tournament
generations when a workspace is hidden, shown or deleted. Achievement rarity (`RARITY_GENERATIONS`) depends on rosters,
any user's edit and `ACHIEVEMENTS`: whoever changes an award, an override or a rule must bump it after the commit
(`invalidate_after_commit`). Nothing is invalidated by pattern; the TTLs (`USERS_CACHE_TTL`,
`USER_PROFILE_CACHE_TTL`, `RECORDS_CACHE_TTL`) are the safety net. The RPC process FLUSHDBs `/4` at startup and after shutdown, so a redeploy never serves entries written by the previous
image's serializers (app-svc flushes the same database).

**Invalidation consumer (worker).** `cache_invalidation_stats_service` (`CACHE_INVALIDATION_STATS_QUEUE`), bound to
the `cache.invalidation` exchange (`cache.invalidated.#`), on its own channel (prefetch 4). A service whose write
stales a tournament resource enqueues a `CacheInvalidatedEvent` through the transactional outbox
(`shared.services.realtime.enqueue_invalidation_outbox`). On each event (`shared/services/realtime/consumer.py`) the
worker re-bumps the event's generations — the writer's commit already bumped them; this is the durable retry — and,
on `tournament.standings`, requests the materialized-view refresh below. Worker replicas share the queue; no other
service may consume it.

**`stats.mv_entity_global_stats` refresh (worker).** `src/services/hero_stats_refresh.py`, requested on every
`tournament.standings` invalidation. Debounced to one run per hour by the key
`stats:hero_global_stats:refresh_cooldown` in the shared Redis (`SET NX EX`, shared by every replica; not in the
read-cache database, which every deploy flushes), guarded by a Postgres advisory lock, executed with
`statement_timeout` disabled, as a background task that never blocks the consumer. An
invalidation inside the cooldown sets `stats:hero_global_stats:refresh_pending`, and one waiter refreshes when the
window closes, so the last change of a burst is never dropped. Worker startup refreshes only an unpopulated view,
bypassing the cooldown (plus a pending refresh whose waiter stopped with the previous worker); a populated one is left
as it is, so a deploy does not start a refresh. `stats01` populates the view during migration; runtime refreshes use `CONCURRENTLY`,
an explicitly unpopulated rebuild a first plain refresh. Unpopulated reads and refresh failures are errors, not empty
statistics.
The refresher role must own this MV and have SELECT on its native sources; ordinary readers need only SELECT on it.

### Queues consumed (worker)

| Queue | Event | Effect |
| --- | --- | --- |
| `upload_match_log` | `UploadMatchLogEvent` | Persist the original decoded bytes to a content-addressed S3 key, create/find the native ingest job and commit its ingest request (carrying the upload's `correlation_id`/`channel_id`/`message_id` and what the log lacks) in the same transaction |
| `stats.ingest.<discipline>` | `ProcessIngestJobEvent` | Process one authorized `ingest_job_id` of that discipline (a job of another discipline is rejected to the DLQ untouched); one queue per selected discipline, each on its own channel, prefetch 2 |
| `stats.ingest.<discipline>.replay` | `ProcessIngestJobEvent` + `reparse_expected_revision` | Revision-fenced reparse of one DONE job asked for by a tournament-wide reprocess; **no message TTL** (a DONE job is not reaper-recoverable), own `.replay.dlq`, one at a time; declared/consumed only by workers selecting the discipline |
| `process_tournament_logs` | `ProcessTournamentLogsEvent` | Re-pend the tournament's actual native jobs, each committed with its ingest request in the outbox, including imported raw references |
| `achievement_evaluate` | `AchievementEvaluateEvent` | Run the achievement engine for a workspace |
| `achievement_evaluate.deferred` | `AchievementEvaluateEvent` | Resumes a `queued` run an unverified workspace's manual/`rule_version_bump` recompute was parked as; own channel, prefetch 1 |
| `tournament_encounter_completed` | `EncounterCompletedEvent` | Bound to the `tournament.events` exchange; fills in the encounter's Push/Clash map scores (`match_logs/objectiveless.py`), re-queues the tournament's fresh `awaiting_link` logs, then enqueues an achievement evaluation |
| `tournament_encounter_games_changed` | `EncounterGamesChangedEvent` | Bound to the `tournament.events` exchange; a game was confirmed, corrected, cancelled or given another map: brings the Push/Clash map scores in line with the games while the series goes on |
| `rank_player_refresh` | `PlayerRefreshRequestedEvent` | Bound to the `player.events` exchange (routing key `player.refresh_requested`: tournament registration approved or re-checked, mix signup); prioritises and enqueues a rank check for an Overwatch player, skips another game's |
| `rank_fetch`, `rank_fetch_priority` | `FetchRankEvent` | One OverFast call per battle tag; shared channel with prefetch `RANK_FETCH_WORKER_PREFETCH` |
| `lol_rank_fetch`, `lol_rank_fetch_priority` | LoL fetch request | One Riot API fetch per Riot account; shared channel with prefetch `LOL_RANK_FETCH_WORKER_PREFETCH` (3) |
| `lol_rank_player_refresh` | `PlayerRefreshRequestedEvent` | Bound to `player.events` (`player.refresh_requested`); priority-fetch every Riot account of a LoL player, skips another game's |
| `deadlock_rank_fetch`, `deadlock_rank_fetch_priority` | `DeadlockFetchRequest` (up to 1000 Steam accounts) | One deadlock-api `/v1/players/rank` request per batch; shared channel with prefetch 1 |
| `deadlock_rank_player_refresh` | `PlayerRefreshRequestedEvent` | Bound to `player.events` (`player.refresh_requested`); priority-fetch every Steam account of a Deadlock player in one batch, skips another game's |
| `marvel_rivals_rank_fetch`, `marvel_rivals_rank_fetch_priority` | `MarvelRivalsFetchRequest` | One account per message; shared channel with prefetch 2 and a shared request budget |
| `marvel_rivals_rank_player_refresh` | `PlayerRefreshRequestedEvent` | Priority-fetch each UID of a Marvel Rivals registrant without changing the declared rank; ignores other games |
| `discord_member_changed` | `DiscordMemberChangedEvent` | Re-resolves the member's Boosty entitlement in every workspace bound to the guild (`subscription_collection/member_events.py`); own channel, prefetch 2; the scheduled sweep stays the slow reconciliation |
| `cache_invalidation_stats_service` | `CacheInvalidatedEvent` | Bound to the `cache.invalidation` exchange; re-bumps the event's cache generations and, on `tournament.standings`, requests the debounced MV refresh (see [Public reads](#public-reads)); own channel, prefetch 4 |

Every one of those queues carries `x-dead-letter-exchange=dlx` and an `x-message-ttl`; the worker
declares and binds its own DLQs at startup, so an expired or rejected job is visible in
`<queue>.dlq` instead of being dropped by an unbound routing key.

Each `stats.ingest.<discipline>` queue gets a channel of its own because ingest is the one minutes-long
handler here: a delivery that outlives RabbitMQ's `consumer_timeout` closes its whole channel, and that
must not take another game's ingest, `upload_match_log`, `process_tournament_logs` or
`achievement_evaluate` down with it. Every producer (outbox, reaper, retry, tournament fanout) routes by
the job's discipline through `shared.messaging.config.ingest_queue`; the admin queue-depth monitor
lists the selected disciplines' ingest queues.

### Ingestion path

1. **Arrival.** The gateway relays a multipart upload as base64 to `rpc.stats.logs.upload`
   (`log.create` on the tournament's workspace; for one match its captain or a holder of
   `cast.control` will do), or Discord publishes `UploadMatchLogEvent`.
   Discord resolves the uploader through their linked social account; source is `discord` or
   `upload`. Filenames are display metadata, not job identity.
2. **Store.** `uploads.py` validates size, UTF-8, a finished log, and a filename of at most
   500 characters without path separators, `..` or NUL. It hashes the actual bytes (SHA-256),
   stores those same bytes at `logs/{tournament_id}/{content_hash}`, then records the job.
   A failed PUT never creates a dangling job; a failed DB insert may leave an unreferenced object.
   The match number our lobby code writes into the log (its `owt_match` row) is kept as the file's claim in
   `ingest_job.lobby_encounter_id`; a log without one, or with a broken one, is stored like any other.
   Imported `raw_ref` values are preserved and remain readable by their job ids.
   A log written with kills or ultimates switched off is stored and parsed like any other; the reply
   names what it lacks (`missing_events`: the discipline's `expected_events` that no row proves), and so
   does `match_log_result`. The console reads the same from the stored events of a done log.
3. **Deduplicate.** New uploads use `external_id = NULL` and a workspace/content-hash unique key.
   Concurrent uploads of identical bytes return the same job without resetting its status,
   attempts, filename, uploader or hints. Same filename with different bytes creates distinct
   jobs and objects. A same-workspace hash with conflicting discipline/tournament intent returns
   `stats_upload_scope_conflict` (409); invalid owner/game hints return
   `stats_upload_hint_conflict` (422). Different workspaces never deduplicate together.
4. **Enqueue and claim.** `ProcessIngestJobEvent` carries `ingest_job_id`, common event metadata and, for
   an upload, what its result has to echo (`channel_id`, `message_id`, `missing_events`). Processing uses that row's authorized `raw_ref`, checks the stored hash, and commits
   the `processing` claim/attempt before parsing. Ownership is the exact saved
   `(attempts, started_at)` pair, checked before observations, completion and failure writes;
   an explicit retry may reset the attempt budget but cannot revive an old worker's claim.
   A delivery finding an active claim acknowledges without parsing or publishing a terminal
   result. Duplicate terminal delivery returns the persisted state. Bulk processing enumerates
   native jobs, never guessed S3 filenames.
5. **Bind before replacement.** `ingest/process.py` loads the job's stored document envelope
   (`{document, producer}`); a raw job without one is decoded by the discipline module's
   `INGESTORS[(discipline, source_kind)]` (unknown pair: `unsupported_ingestor`) and gets a
   `decoded` envelope. The document is validated against the workspace vocabulary, then
   `ingest/identity.py` looks its participants up **read-only** (provider-constrained exact handle;
   a decoded Workshop name also matches the part before `#`; several players behind one identity are the
   one who signed in with it, else narrow to the workspace's own, else `identity_conflict`) and `ingest/binding.py` searches
   non-cancelled games of the workspace/discipline on the document's map (a hinted or linked document
   may also take a game that names no map yet; a mode only has to agree when game and document both
   have one). A document team is
   tied to a seat only by identity: every known participant rostered on that one seat and no
   other, at least one, and the teams map one-to-one onto the game's participating teams (inactive
   historical seats count). A unique fitting game is the binding whether or not it already has an
   observation; several fitting games, or none, persist `awaiting_link` with the document, a
   structured explanation and **zero** writes (no virtual identity, anchor, observation or success
   event). Several fitting games are told apart by time only (`domain/log_timing.py`): when each has a
   confirmed result, the one confirmed −2 to +15 minutes after the log's end wins, the log's local clock
   (its file name) read under the whole-hour UTC offsets of the same uploader's bound logs of games
   confirmed within 30 days of it, either way; no offset, not exactly one such game, or a document team of
   which at most half of the participants are on that seat's line-up or its tournament team's roster waits.
   Unless an operator hinted the encounter or the game, time also refutes a fitting game, the only one
   included: under every UTC offset (−12..+14) the log ends more than 15 minutes after the game's
   confirmation or over 48 hours before it. A tie is never decided by such a refusal alone. Nor does a log
   replace the observation of another play of the map (durations over 60 s or clock minutes over 5 min apart).
   When no game on the map fits, a series with an official result counted in map wins still may
   (`_find_off_map`), unless the same teams are playing another one right now. First the one confirmed game
   without an observation that names another map, was confirmed −2 to +15 minutes after the log's end and was
   won by the log's winner: the bind replaces its map through `match.ingested`. A log without a winner, or with
   another score, does this only when the result counts no map the games leave out. Then a series reported whole:
   its result minus the confirmed games and the logs already on cancelled positions leaves maps nobody named, and
   the log takes a free cancelled position (kept by tournament-service, `keep_unrecorded_maps`) if its winner
   still has a win left. Several such series are told apart by a position that names the map, then by a bound log
   of the same uploader within 30 minutes. A hinted encounter, then a hinted tournament, where most of each team
   never met is dropped for the next wider scope. The log's own match number (`lobby_encounter_id`) comes
   last: the search runs as if there were none, and only when it ends undecided between several matches does the
   number choose among exactly those. The chosen game passes the same checks as one picked by time. A tie that holds an
   observed game, or whose numbered match is decided while another one is still open, is left to an administrator. So
   a number only ever turns a waiting log into a bound one.
   Without a hint (and not pinned to a linked game by a reparse) the one fitting game must
   also hold **every** participant on the line-up of the seat their team maps to; a participant
   outside it (unknown, rostered after the line-up was taken, another team's member) leaves the
   document `awaiting_link`. A hint only narrows candidates: a hinted game the participants contradict fails with
   `binding_mismatch`, one that plays another map or mode with `binding_map_mismatch`, never a binding.
   Stage-generated seats carry their team's roster line-up (tournament-service, P8); stage encounters
   generated before that have none.
6. **Write atomically.** Final lock order is encounter, game, job, existing `stats.match`; the
   claim token, roster evidence, map, mode and the tournament/stage/round pool are checked again under
   them: the pool's map items refuse another map (`map_not_in_pool`), its mode items another mode
   (`mode_not_in_pool`); a pool of only maps or only modes leaves the other free. Only then are virtual
   players (`auth_user_id` NULL, no visibility row) and observation anchors created
   (`insert_observation_members`: `workspace_member.observed_only = true`, `removed_at` stays NULL;
   token memberships, hidden-workspace visibility and link-time role autofill skip such anchors, a
   real admission through `get_or_create_workspace_member` clears the flag, a genuinely removed
   member is never touched), the discipline's `derive_match`
   runs (decoded input only, fed P4's tournament-player registration rank; a canonical document
   persists exactly what it supplied, and Push/Clash score normalization only touches decoded
   observations) and `writer.write_observations` replaces children via `replace_observations` and increments the
   revision once. Match team rows keep the document's array order as `source_position`. The
   `match.ingested` outbox event (`match.ingested:{match_id}:{revision}`: placements, the observed map
   and mode — an accepted result fills a game that names neither — and the
   participants the bound roster lacks, observed roles as dimension/role codes), the tournament
   invalidations, the `done` transition and the two disjoint evidence records
   (`stats.reparse` for the match, `stats.job_transition` for the job) share one commit. The
   header (id, workspace, discipline, game) is never rebound; its map and mode are the latest observation's.
7. **Failure and result.** Decode, validation or write failures roll back the observation
   transaction, then mark the matching claim `failed` in a separate fenced transition with a
   structured `{code, message, issues}` error (`error_message` holds that JSON; historical text
   reads as code `historical`), preserving the previous revision. A superseded claim changes
   nothing. After commit the worker sends the actual state in `MatchLogProcessedEvent` (only
   for jobs somebody waits on: a tournament hint or a correlation id).
8. **Admin bind and reparse.** `POST /api/v1/admin/logs/{id}/bind` (`rpc.stats.ingest.bind`,
   workspace `log.update`) takes the operator's complete team map
   (`document team key -> encounter.team id`) and an optional `expected_revision` (`0` none,
   `n` that revision; required when the target is occupied). It never carries the document: the
   job's stored document is validated, bound and published by the same writer in **one**
   transaction that also claims the job, so no broker delivery competes and a refusal
   (`stale_revision`, `binding_mismatch`, `binding_map_mismatch`, `participant_other_team`, `identity_conflict`, `invalid_team_map`, `ingest_busy`)
   leaves the parked job exactly as it was. The operator's map is checked against the line-ups
   (`check_forced_teams`) and, for the participants no line-up places, against the encounter's
   tournament rosters (`check_roster_owners`): one rostered on other teams of the tournament only (a
   reversed map over seats without a line-up, a third team's member, an unregistered stand-in) is
   `participant_other_team`, which names the participant and both teams; a registered substitute of the
   mapped team passes, whatever other team they play for — the
   match layer's `extra_member_other_team` rule applied before anything is written (mix encounters
   skip it). Retry of a `done` log is refused
   (`reparse_required`); `retry` with `reparse=true` and the `expected_revision` the operator saw
   replays it directly with its original team mapping (document keys joined to the match's
   `source_position`): a canonical job reloads its document, a decoded one decodes its raw bytes
   anew. A job no longer the game's current provenance answers `stale_binding`.
   Tournament-wide processing never re-pends a `done` job: current ones replay through this branch
   with the revision seen at selection (stale/busy outcomes are logged per job); only
   pending/failed/awaiting jobs use the queue. `GET /api/v1/admin/logs/games/{encounter_game_id}/observation`
   (`rpc.stats.ingest.game_observation`, workspace `log.read`) answers the target game's current observation
   (`match_id`, `revision`, `ingest_job_id`, `is_historical`) or `null`: the authoritative `expected_revision`
   for a bind. `GET /api/v1/admin/logs/{id}/suggestion` (`rpc.stats.ingest.suggestion`, `log.read`)
   proposes the encounter, game and seats for an unbound job from rosters and time, ignoring the map
   (`binding.suggest`); it writes nothing.
   `replaced_map_id` on a bind (the map the operator was shown) accepts a game that names another map or mode,
   while it still names that one (`binding_map_mismatch`) and only if its result is confirmed
   (`replace_map_unconfirmed`): the event of such a bind never decides a game. The observation is written
   here and `match.ingested` carries `replaced_map_id`/`replaced_mode_id`; the match layer, the only writer
   of `encounter.game`, then gives the game the document's map if it still names the replaced one. Until it
   does, the observation is left out of the per-game statistics reads. Its Push/Clash score is the standing
   result of the bound game, written with the bind. The audit row keeps both maps.

**Result routing.** A Discord upload's `channel_id`/`message_id` (and `correlation_id`) ride the
job's `ProcessIngestJobEvent` and come back on its `MatchLogProcessedEvent`, published to the
`match_log_result` work queue; whichever bot replica consumes it reacts on that message, so no
replica keeps an in-memory waiter. A failure before any job exists answers with the same ids.
Filename/tournament are display fields only. A pending or failed job is never inferred from a
latest-by-filename database query.

**Follow-up and recovery.** Successful observation writes enqueue `AchievementEvaluateEvent`
with `stats.match`, `stats.fact` (the event's name for a match's numeric observations) and `stats.event`; a job
reaching `done`/`failed`/`awaiting_link` (and a new upload) uses `stats.ingest_job`. Their `event_id` is
`achievement:<workspace>:<tournament or 0>:<source>:<key>`, unique per emission (`event_outbox.event_id`
is UNIQUE). Every transition to `pending` stages its ingest request. These durable outbox rows and
their creation evidence share the writing transaction; both stats processes drain the outbox every
second. The reaper
claims stalled `pending`/`processing` jobs with `FOR UPDATE SKIP LOCKED`; only entering processing
costs an attempt. Exhausted claims become `failed`. `failed` is never retried automatically;
`awaiting_link` is: whenever the tournament side completes a series that has a confirmed game without
an observation or was reported whole, the tournament's awaiting logs of the last 24 hours are queued again, and a
bound log queues the awaiting ones its uploader recorded within 90 minutes of it. Explicit admin retry resets the
budget after ownership/hint validation.

**Maintenance cutover.** Drain the retired `process_match_log` queue (and its `.dlq`) before deploying
the per-discipline queues: no consumer reads it afterwards and there is no compatibility adapter.
The outbox event type is `process_ingest_job`.

### Achievement engine

Rules are data, not code. An `achievements.rule` row carries a JSON condition tree of `AND` / `OR` /
`NOT` nodes over leaf conditions; each leaf is `{"type": ..., "params": {...}}` dispatched through a
decorator-populated registry (`shared/domain/achievements/registry.py`, one table per discipline), so
adding a condition type means adding one executor registered by the discipline's module (Overwatch:
`shared/disciplines/overwatch/achievements/conditions/`), and authoring an achievement means editing
JSON through the admin API. A discipline with no `achievement_conditions` hook (LoL) has no
conditions, and `NOT` needs its `achievement_eligible_keys` hook: unsupported games are rejected,
never evaluated against an empty universe. Evaluation returns sets of tuples whose shape follows the rule's grain — `(user_id)`,
`(user_id, tournament_id)` or `(user_id, tournament_id, match_id)`.

A run is a reconcile, not an append: the differ loads the stored results for the rule (optionally
sliced to one tournament or match), computes insert/delete sets against the fresh evaluation, and
applies them with `INSERT ... ON CONFLICT DO NOTHING`, so two concurrent runs for the same workspace
converge instead of colliding on the dedup index. Re-running an unchanged rule is therefore a no-op.
Incremental runs narrow the rule set by `depends_on` against the event's `changed_tables`.

Manual admin decisions live in a **separate overlay**, `achievements.override` (grant or revoke,
with reason and granting actor). The engine never reads or writes that table, so no re-evaluation
can erase an admin decision; the two are merged only at read time, by
`shared.services.achievement_effective` — grants union into the effective set, revokes filter out of
it.

**Every rule belongs to one discipline, and nothing writes or evaluates across that line.** The discipline is
explicit on create, seed/reset, condition metadata, validation, manual evaluation, export/library requests and every
portable rule (there is no default; `achievements.rule.discipline` has none since `achievement06`), is immutable once
set, and must be enabled for the workspace. A rule's `entity_id` is a `character` of its own discipline; a missing,
foreign or wrong-kind one is a 422, never a cleared link. `UNIQUE(workspace_id, slug)` stays the identity, so a slug
held by another discipline's rule is a 409 that leaves that rule alone. Seeding needs the discipline's
`achievement_catalog` (no hook: 422 before any deletion) and replaces, resets and clears results for that
discipline only. Portable format v2 (`schema_version: 2`, `discipline`, `entity_id`) is the only accepted shape —
v1 and `hero_id` are validation errors, not aliases — and a batch is validated whole before the first rule or image
write.

The runner resolves the trigger's owner (tournament and/or match, verified against the workspace) *before* selecting
rules: a tournament or match trigger evaluates only its discipline's rules, a workspace-wide trigger partitions the
stored rules by discipline, and each discipline gets its own grid, normalizer and leaf cache. `rule_ids=None` is
the unrestricted selection (enabled rules), `[]` selects nothing, and a deferred run persists the concrete ids it
resolved so a later seed or import cannot widen it. A rule whose discipline has no conditions, or no required grid,
is reported on the run and its stored results are left untouched.

**Verified live (opt-in, `RUN_P5_LIVE_SMOKE=1`, P5's real-process stack).** `test_ingest_live_smoke.py` seeds one rule per
Overwatch case plus a LoL *sentinel* rule and award, then asserts on native rows: an Overwatch ingest reaches `done`, the
writer's `AchievementEvaluateEvent` (through the outbox) makes the worker award exactly the three qualifying members once
(evidence carries the rule slug, run `parse_complete`); the standings invalidation still reaches its original
tournament-service consumer (a computation job exists); completing the best-of-3 encounter evaluates again and converges;
redelivering the same event twice creates and removes nothing; awaiting-link and failed ingests award and observe
nothing; a LoL ingest reaches `done` and its run only reports that LoL has no conditions — the sentinel survives and no
Overwatch award, run or event touches the LoL tournament. Analytics is a separate process with its own tests.

**Verified live for both games (opt-in, `RUN_P8_LIVE_SMOKE=1`, the same stack plus app-service and balancer-service).**
`test_two_game_live_scenarios.py` runs the Overwatch and LoL ingest lifecycle (concurrent identical uploads → one job;
changed content or another game's document under the same key → `409 idempotency_conflict`; a new-id correction →
same match, revision 2, exact native reads), hinted binding by seeded stage line-ups, awaiting-link → admin bind
(stale and reversed maps refused, the right map `done`), the `logs_official` matrix (disabled, accepted, duplicate,
late `result_locked`, admin-locked), five single-field diagnostics (`unknown_code`, alias-miss row, no observation)
and LoL's empty condition registry (`condition-types` 200 `[]`, no LoL award). 10 passed / 1 skipped (the source flag)
at `8588e360e`; recipe in the P5 release note, section 15.1.

### Rank synchronisation

Collection is bound to a linked `social_account` (a battlenet account owned by a player), never to a
bare BattleTag string: `rank.account_state` is keyed on `social_account_id`, and the
snapshots it produces are attributed to that account's user. An unlinked tag is not collected.

Per-tag state carries `next_eligible_at`, `consecutive_failures` and `status`. On success the tag is
rescheduled at the admin-configured `interval_seconds` with jitter and the failure counter resets.
A **private** profile is not a failure: the status becomes `private`, failures reset, and the tag is
rescheduled at 4× the base interval — the account still exists and may be opened later. `not_found`
gets 8×. A permanent failure backs off exponentially (`backoff_base_seconds * 2^n`, clamped to six
hours) and, once `max_consecutive_failures` is reached, disables the tag. Transient upstream failures
(OverFast 5xx/timeouts, 429) back off the same way but never disable, because an outage would
otherwise permanently disable healthy accounts with no recovery path;
`rpc.stats.rank.reenable_disabled` is the operator escape hatch for tags disabled in the past.
Redis carries the rest of the protection: per-account enqueue and in-flight dedup keys, a fixed
per-minute window (over it a tag is deferred past the window rather than fetched — the only rate
control the priority queue has, since registration approvals bypass the scheduler's pacing) and a
global cooldown key set on a 429.

League's collector (`shared/disciplines/lol/collector.py`) follows the same rules for `riot`
accounts, keyed `lol_rank:*`. It has no `private` status, and a Riot 401/403 (missing or expired key)
is transient. A 400 on a stored PUUID means it was minted under another Riot project's key: the fetch
re-resolves the PUUID once by Riot ID, and if that also fails it clears `external_id` and `region`.
Only a verified Riot account's RSO subject is trusted as its PUUID.

Deadlock's collector (`shared/disciplines/deadlock/collector.py`) follows the same rules for `steam`
accounts, keyed `deadlock_rank:*`, with a batched upstream: the tick claims up to `batch_size` (≤ 1000)
due accounts and publishes **one** fetch; the consumer asks `GET /v1/players/rank?account_ids=…` once,
with no transaction open, then writes every account's outcome in one transaction. A badge
(`tier * 10 + subrank`) appends a snapshot only when it changed; badge 0 is ok and unranked; an
account missing from the answer is `not_found`; a handle that is not a Steam account id is never sent
and is `disabled` after `max_consecutive_failures`. A failed batch (5xx, timeout, open circuit, 429)
defers every claimed account by `backoff_base_seconds` without counting a failure and logs one summary
row; a 429 also sets `deadlock_rank:cooldown`. `rate_limit_per_minute` counts requests (20 without
`DEADLOCK_API_KEY`, 100 with it). There is no per-account pending/in-flight dedup.

Marvel Rivals (`shared/disciplines/marvel_rivals/collector.py`) polls unverified `marvel_rivals` UIDs on
RivalsTracker. A profile holds one entry per season and platform; the entry of the current season with
finished placement matches (`fixed_finished`) is the rank, of several platforms the one updated last. The
game files a default tier and then an estimate before that, so any other entry, last season's included, is
**no rank**. The season's number is cached for 6 h; while it is unknown the fetch is deferred. The API
`level` determines the tier; the score is clamped to its band. The best fresh account rank applies to all
three roles.

A hidden profile (`visibility.overview` false) is `not_found` with the error `private profile`, and an unranked
snapshot retires the rank collected while it was open. An unknown UID (404), an outage, a 429 or an answer of
an unknown shape writes no snapshot: the stored rank stays, subject to its 30 days. Once a poll is stored,
RivalsTracker is asked to refresh the profile, which a later poll sees. The answer to that request holds a hidden
profile's ranks too, so only its status is used.

### Events published

- `match_log_result` (work queue) — `MatchLogProcessedEvent` with the upload's `channel_id`/`message_id`, consumed by discord-service.
- `stats.ingest.<discipline>` — the ingest request, staged on the outbox with the job, and by every transition to `pending` (tournament-wide requeue, retry, the stall reaper; `stats.ingest.reclaimed` counts reaper outcomes).
- `process_tournament_logs` — through the outbox, with the admin audit row.
- `achievement_evaluate` — transactionally enqueued for native observations, new uploads, terminal job statuses and `EncounterCompletedEvent`.
  The consumer runs it as the workspace's `achievement_eval_mode` allows: `live` every change; `stage_end` only on a
  tournament-service `reason` of `stage_completed` / `tournament_finished` (every enabled rule over the tournament),
  or any change once the tournament is finished; `manual` never — a rule edit does not recompute either.
- `achievement_evaluate.deferred` — through the outbox, with the run row: a manual or `rule_version_bump` run for a workspace whose
  `verification_status` is `unverified`: the run row is created `queued` and the message carries its
  id, so the consumer finishes that row instead of opening a second one. `parse_complete` is never
  deferred.
- `rank_fetch` / `rank_fetch_priority` (Overwatch), `lol_rank_fetch` / `lol_rank_fetch_priority`
  (LoL), `deadlock_rank_fetch` / `deadlock_rank_fetch_priority` (Deadlock) and `marvel_rivals_rank_fetch` /
  `marvel_rivals_rank_fetch_priority` (Marvel Rivals) — from the collection tick, the admin collect RPC
  and registration approval.
- Through the transactional outbox (`public.event_outbox`): achievement evaluation and tournament
  score/cache invalidations; `EncounterCompletedEvent` is emitted when the encounter is already
  completed, without accepting a live-game result on the log's authority.

### Realtime

`logs.updated` on the workspace-scoped topic `workspace:{id}:logs`, published straight to Redis for
the gateway to relay to the admin log monitor. Non-durable and payload-free: no journal row, no
replay cursor — the monitor refetches `/admin/logs/history` on the signal and does an initial fetch
on subscribe, so a missed signal self-heals, and the actual log data stays gated by `log.read`.

### Scheduled work

The jobs below are APScheduler interval jobs guarded by a Redis leader lock, so only one replica acts
per tick. Each rank collector also runs a fetch-log purge without a lock, because its delete is
idempotent (`ow_rank_fetch_log_purge`, `lol_rank_fetch_log_purge`, `deadlock_rank_fetch_log_purge` and
`marvel_rivals_rank_fetch_log_purge`; at startup and then daily, 7-day retention, 5000 rows per transaction).

| Job | Cadence | What it does |
| --- | --- | --- |
| OverFast rank collection | 60s tick | Selects and *claims* due battle tags and publishes one `FetchRankEvent` each — it never calls OverFast itself. Per-tag cadence comes from `next_eligible_at`, so changing the admin interval needs no restart. No-ops while collection is disabled in settings. |
| OverFast hero rates | 1h tick | Leader-locked (`ow_rank:character_rates:leader`); does nothing once today's `rank.character_rate` rows exist, else asks OverFast's `/maps` and every slice's `/heroes/stats` (a map outside the competitive rotation answers 400 and is skipped) within the rank fetches' per-minute budget and 429 cooldown, and writes the day in one transaction. No-ops while OverFast rank collection is disabled. |
| LoL rank collection | 60s tick | The same for League (`lol_rank:*` keys, `lol.rank_collection` settings): claims due Riot accounts and publishes one fetch each. Off by default. |
| Deadlock rank collection | 60s tick | The same for Deadlock (`deadlock_rank:*` keys, `deadlock.rank_collection` settings): claims up to 1000 due Steam accounts and publishes them as one batched fetch. On by default (seeded by `deadlock01`). |
| Marvel Rivals rank collection | 60s tick | `marvel_rivals_rank:*` leader and per-account dedup keys, `marvel_rivals.rank_collection` settings. On by default (`marvelrivals01`), registrations only, every 6 h per account. |
| Match-log stall reaper | `LOG_REAPER_TICK_SECONDS` (300s) | Requeues native jobs dropped by the queue: `pending` older than `LOG_REAPER_PENDING_AFTER_SECONDS` and `processing` older than `LOG_REAPER_PROCESSING_AFTER_SECONDS`. Exhausted attempts become `failed`; awaiting-link is never claimed. Keep the pending threshold above the queue TTL. |
| Failed match-log retention | 1h tick | Deletes only expired failed jobs whose raw reference is unused by another job or match. A linked match keeps both its job row and raw object, not an orphaned object with no usable reference. Storage deletion failure keeps the row; an upload's raw-key lock prevents concurrent deletion. Alias breadcrumb SET NULL and deleted-owner evidence share the deletion transaction. Invalid/uncompleted uploads are rejected before persistence; processing never deletes raw bytes as validation cleanup. |
| Match fetch | 60s tick (selected disciplines with a `match_fetchers` entry) | Import by external id (`stats.match_fetch`, `src/services/ingest/fetch.py`): per discipline, under that discipline's own Redis lease (`stats:match_fetch:leader:<code>`, shared by every worker selecting it, renewed before each attempt), calls the module's fetcher for up to 20 due `pending` rows. `MatchFetchNotReady` backs off 1, 2, 5, 10, 20, 40 min then hourly, until 24 h after the request (`failed`, `last_error`); `MatchFetchFailed` fails at once. Fetched bytes are stored and queued exactly like an upload (`logs/{tournament}/{sha256}` or `logs/mix/{mix}/{sha256}`, the normal ingest job with the game hint); a workspace's match already stored reuses its job, whatever the source answers now, and a job orphaned by a mix Undo is re-pointed at the request's game and re-pended. Tournament requests come from tournament-service over the internal `rpc.stats.ingest.fetch` / `fetch_list`; a pickup mix round's come over this service's own `rpc.stats.ingest.mix_fetch` / `mix_fetch_list` (`/api/v1/custom-games/{custom_game_id}/matches/{match_id}/match-import`, the mix log upload's audience, `hint_tournament_id` NULL, statistics only). One workspace's match id is reserved for one game (a transaction advisory lock serializes concurrent submissions, the loser gets 409 `match_already_imported`); organizer warnings (`fetch_failed`, `participants_dropped` against the tournament format's starters or the mix round's seats, `banned_character_played`) are derived on the list read. |
| Match search | 60s tick (selected disciplines with a `match_searchers` entry) | A pickup mix round's match looked up by its players (`stats.match_search`, `src/services/ingest/search.py`), under its own lease `stats:match_search:leader:<code>`. Enrolls one row per round recorded within 24 h. A round whose encounter has a bot-lobby match id (`mix.bot_lobby.match_id`, reported by the game source's bot, see balancer-service) files that id directly through `submit_fetch` (no requester; `found`) and needs no linked account; a round that already has statistics or a filed id ignores it. Otherwise, for up to 20 due rows, the module's searcher is asked for the matches the round's linked accounts (`identity_provider`) played between Start − 5 min and Record. A match fits when every round team has at least half of its linked members on one distinct side and none on another; one another game of the workspace already holds does not. One fit is filed through `submit_fetch` as the round's import (`found`); several end the search (`not_found`, `ambiguous: …`); none backs off like a fetch until 24 h after enrollment (`not_found`). A round with statistics or a pending/done filed id stops (`stopped`); filing an id stops a pending search at once, and an import that failed leaves the round to the search. While a search is `searching`, the mix's match history carries why and when (`no_match_yet` / `source_unavailable`, next attempt). The import's audience restarts it over `rpc.stats.ingest.mix_search` (`POST /api/v1/custom-games/{custom_game_id}/matches/{match_id}/match-search`, 204): the row (created if the round was never enrolled) goes back to `pending` with a fresh 24 h window; 409 `match_search_settled` while the round has statistics or a pending/done import. |
| Subscription collection | 60s heartbeat | Decides inside the tick whether the admin-configured `interval_seconds` has elapsed (read from the append-only check log), then re-checks entitlements for active tournament participants. |

## Data owned

Writes:

- `stats` — `ingest_job`, `match_fetch`, `match_search`, `match`, `match_team`, `match_player`, `segment`, `fact`, `event` and
  `stat_baseline`. `stats.discord_channel` sits in this schema but discord-service writes it.
- `rank` — `account_state`, `rank_snapshot`, `fetch_log` (every game; `discipline` names it); `account_profile`,
  `career_snapshot`, `play_session`, `character_rate` (Overwatch so far).
- `achievements` — `rule`, `evaluation_result`, `evaluation_run`, `override`.
- `catalog` — `alias_miss` for unresolved Overwatch log names, plus `entity` aliases and rows
  written by each discipline module's sync; app-service owns the public catalog reads and generic admin CRUD.
  No runtime access to the legacy `overwatch` schema remains.
- `subscriptions` — `entitlement`, `check_log` (shared with tournament-service, which owns
  requirements).
- `public.settings` — global key-namespaced settings.
- As a side effect of ingestion: `players.social_account` for battlenet renames and
  `encounter.team_member` snapshots for real workspace members observed as substitutes.
- `public.audit_log` and `public.event_outbox` for transactional evidence and follow-up delivery.
- `stats.mv_entity_global_stats` — refreshed by the worker (see [Public reads](#public-reads)).

Reads: native `encounter.*` encounters, participations and games; `tournament.*` bracket/team/player
data; `public.workspace`, `public.workspace_member`, the division grid and actor identities; for the public reads
also `players.user` and its social accounts, `achievements.*` effective sets (`shared.services.achievement_effective`)
and the MV.
No runtime reads or writes of the retired `matches` or `log_processing` schemas are needed.

No service ships its own migrations — there is one Alembic project at
[`../migrations/`](../migrations/). Entity diagrams for these tables:
[`../../docs/database_erd.md`](../../docs/database_erd.md), sections *stats*, *tournament*,
*ranks*, *achievements*, *catalog* and *subscriptions*.

## Dependencies

- **PostgreSQL** — the shared SQLAlchemy metadata from `backend/shared/`; one database for all
  services.
- **RabbitMQ** — RPC transport, durable job queues, the tournament event exchange, the match-log
  result queue and the DLQs.
- **Redis** — scheduler leader locks, rank-collection dedup/rate-limit/cooldown keys, the cashews
  cache on `/4` (public read caches and their stampede locks, impact baselines, the MV refresh cooldown),
  and the realtime publish channel and cache generations.
- **S3** — new raw logs at `logs/{tournament_id}/{content_hash}` (imported keys remain unchanged)
  and catalog images at `assets/{discipline}/{kind}/{slug}.{ext}`; an image already stored survives sync.
- **OverFast API** (self-hosted on the production host, called directly) — whole player profiles
  (`/players/{id}`), Blizzard's player search and hero rates for collection, and the Overwatch module's hero/map/gamemode catalog; the
  hero sync pulls all 13 Blizzard locales and only ever adds aliases. OverFast exposes no
  `locale` parameter for `/maps` or `/gamemodes`, so their aliases are admin-supplied.
- **Riot API** (called directly, `X-Riot-Token`) — the LoL rank collector: account-v1 on
  `RIOT_ACCOUNT_CLUSTER` (Riot ID ↔ PUUID, region) and league-v4 on the account's platform host.
  PUUIDs are encrypted per Riot project, so a key change re-resolves every account once.
- **Data Dragon** — the League of Legends module's champion and map catalog, using the
  latest published version.
- **deadlock-api** (`https://api.deadlock-api.com`, called directly; `X-API-KEY` when
  `DEADLOCK_API_KEY` is set) — the Deadlock module's catalog (`/v1/assets/heroes`, `/v1/assets/map`),
  rank collector (`/v1/players/rank`) and match fetcher (`/v1/matches/{id}/metadata`).
- **valorant-api.com** (`https://valorant-api.com`, public, no key) — the VALORANT module's catalog
  (`/v1/agents`, `/v1/maps`: bomb-site maps only).
- **RivalsTracker** (`https://api.rivalstracker.com/api`, the API behind its site: no key, no documentation,
  no promises) — Marvel Rivals ranks (`GET /player/{uid}`, `POST /update-player/{uid}`) and the current
  season's number (`season` of `GET /heroes/stats`). Catalog images come from `https://rivalstracker.com/images`.
  rivalsmeta.com serves the same backend, so it is no fallback.
- **Marvel Rivals Wiki** (`https://marvelrivals.fandom.com/api.php`, MediaWiki, CC BY-SA) — the Marvel Rivals
  heroes, by role category; the infobox `id` names the picture on RivalsTracker. Maps are not read from
  anywhere: they are listed in `shared/disciplines/marvel_rivals/catalog_sync.py`. All five catalogs mirror
  images through `shared.catalog_sync`.
- **discord-service** (RabbitMQ RPC `discord_member_roles`) — Boosty entitlement verification; this
  service holds no Discord bot token.
- **Twitch API** — Twitch subscription verification, egressing through the outbound **`proxy`**
  container.

Sync adds missing rows and aliases without overwriting an existing row's name or `attrs`, including
admin-edited classes and map flags. New Overwatch maps start with `attrs.in_competitive = true`.
An existing parent is never replaced: a source parent fills `parent_id` only when it is null.
Images already on the bucket survive, and rows absent from a later source response are not deleted
or deactivated.

Adding a catalog row or alias needs no deploy: sync the whole discipline or use
`/api/v1/admin/catalog/{discipline}/{kind}[/{id}]`. The existing Overwatch pages
`/admin/{heroes,maps,gamemodes}` adapt to that API; `/admin/aliases` attaches `{entity_id, alias}`
to a matching discipline and kind and closes the miss in one request.

## Configuration

`backend/env/stats.env`, layered on `backend/env/common.env` (see
[`stats.env.example`](../env/stats.env.example)); both processes read it. Settings that actually change behaviour:

- **Public read caches** — `USERS_CACHE_TTL` (300 s, the tournament-derived `/users/*` caches),
  `USER_PROFILE_CACHE_TTL` (60 s) and `RECORDS_CACHE_TTL` (24 h, `/statistics/records` and the per-workspace
  achievement rarity: it bounds only what no write announces, such as catalog names and pictures or an operator's
  backfill). The profile TTL is short on purpose: identity-service avatar/name edits have no
  cross-service invalidation hook, so that TTL is the only bound on their staleness.
- **Disciplines** — `STATS_DISCIPLINES` (see above).
- **Ingestion caps** — `MAX_MATCH_LOG_BYTES` (25 MiB); `MAX_MATCH_LOG_LINES` (500k) is read by the Overwatch decoder (`shared/disciplines/overwatch/ingest.py`).
  The worker's 512 MB fit real logs (1.5 MB at most by December 2026), not every accepted one: parsing 25 MiB of small
  objects takes about 750 MB. Such a job kills the worker until the stall reaper gives up on it.
- **Stall reaper** — `LOG_REAPER_ENABLED`, `LOG_REAPER_TICK_SECONDS`,
  `LOG_REAPER_PENDING_AFTER_SECONDS`, `LOG_REAPER_PROCESSING_AFTER_SECONDS`,
  `LOG_REAPER_MAX_ATTEMPTS`, `LOG_REAPER_BATCH_SIZE`.
- **Failed-log retention** — `FAILED_LOG_RETENTION_DAYS` (14).
- **OverFast** — `OVERFAST_BASE_URL`, `OVERFAST_TIMEOUT`, `OVERFAST_MAX_RETRIES`,
  `RANK_FETCH_WORKER_PREFETCH` (kept low to protect the upstream). They belong to the Overwatch
  module's rank collector (`shared/disciplines/overwatch/collector/settings.py`), not to the
  the service's config. The operational collection parameters — interval, scope, per-minute limit,
  backoff base, max consecutive failures — live in `public.settings`, editable at
  runtime, not in the env file.
- **Riot API** — `RIOT_API_KEY` (a development key expires every 24 h), `RIOT_ACCOUNT_CLUSTER`
  (`europe`), `RIOT_TIMEOUT`, `RIOT_MAX_RETRIES`, `LOL_RANK_FETCH_WORKER_PREFETCH`. They belong to the
  LoL module's collector (`shared/disciplines/lol/riot.py`); its runtime parameters live in
  `public.settings` under `lol.rank_collection`.
- **deadlock-api** — `DEADLOCK_API_KEY` (optional; unset means the public per-IP limits). It belongs
  to the Deadlock module (`shared/disciplines/deadlock/client.py`); the collector's runtime
  parameters live in `public.settings` under `deadlock.rank_collection`.
- **Marvel Rivals** — no key. Requests are signed with `PUBLIC_SITE_URL` in `User-Agent`. Optional
  `MARVEL_RIVALS_REQUESTS_PER_MINUTE` defaults to 30. The collector stops at half the shared Redis
  window `marvel_rivals:rl:<minute>` by default (15 requests/min, not 15 players). If you change the
  budget, adjust `rate_limit_per_minute` in `marvel_rivals.rank_collection` too: the migration seeds 15.
  Scheduled and priority requests share the window and `marvel_rivals:cooldown` on HTTP 429
  (`Retry-After`, otherwise 60 s). A successful update request holds the UID's update lock for 30 min;
  a failure releases it. Catalog sync runs outside the worker's window.
- **Outbound proxy** — `PROXY_TYPE`, `PROXY_IP`, `PROXY_PORT`, `PROXY_USERNAME`, `PROXY_PASSWORD`.
- **Subscription verification** — `TWITCH_CLIENT_ID`. Unset means every live Twitch check resolves
  `unknown` and fails open: the sweep runs and proves nothing.
- **Transport and infrastructure** — `RABBITMQ_URL`, `RPC_PREFETCH_COUNT`, `REDIS_URL`,
  `RABBITMQ_MANAGEMENT_URL` / `_USER` / `_PASSWORD` (queue-depth reads for the admin monitor).
- **Observability** — `WORKER_METRICS_PORT`, `LOG_LEVEL`, `JSON_LOGGING`, `SENTRY_DSN`,
  `TRACING_ENABLED`, `OTLP_ENDPOINT`, `OTEL_TRACES_SAMPLER*`.

## Running

Locally, from `backend/stats-service/`:

```
uv run faststream run serve_rpc:app      # RPC handlers only
uv run faststream run serve_worker:app   # consumers and schedules only
```

The MVP-impact backfill is a separate CLI (idempotent, safe to rerun):

```
uv run python backfill_impact.py [--tournament-id N]
```

The backfill enumerates Overwatch matches through their own encounter, bound to a game or not, replaces only the
derived non-character fact codes (kill-feed event counts, decisive kills among them, and every `impact_v3` fact) across all segments, and preserves character/raw facts. Run it after `rpc.stats.impact.recompute_baselines`, which itself needs fitted weights.
Fight metadata is reassigned as complete JSON values. Each match has its own flush/evidence/commit
boundary. Objectiveless resolution adjusts native score facts, not accepted live-game results.

Releasing `impact_v3`: the full backfill is a required step, not an optional one. Right after the rollout recompute the
baselines, run `python backfill_impact.py` in `stats-worker` without a tournament, then re-evaluate the achievements of
each workspace.

- **Why:** the history was never recounted after `impact_v2`. About 7,340 maps created before October 2026 still hold
  points of the first formula, spread about 3.0 against 0.63 on the newer maps. Until the backfill ends, sums and
  comparisons of `impact_points` over several maps mix both scales, and average MVP places mix places given by
  different formulas.
- **What changes:** the MVP of about 37 % of all maps. On maps scored since October it is 10 to 18 %, which is
  `impact_v3` itself; on older ones about 40 %, mostly the overdue `impact_v2`.
- **How long:** about 46 minutes on the home server for 7,859 maps (100 maps in 35 s). Each map commits on its own, so
  an interrupted run is simply started again. It must end with `failed: 0`.

Rolling back past `impactv301` (`impact_v3`): the previous tag's `alembic upgrade head` does not know that revision, so
its deploy stops at the migrations. In this order:

1. On the host, while the new tag is still checked out and running, downgrade with **its** image to the previous tag's
   head. This keeps both decisive kills stats and the `impact_v2` baselines, and the running services go on working:

   ```
   IMAGE_TAG=<new tag> flock -w 900 /run/lock/owt-db.lock \
       docker compose -f docker-compose.production.yml run --rm --no-deps -T app-svc alembic downgrade lobbynum01
   ```

2. Deploy the previous tag as usual. Its `app-svc` retires the two stats when it starts.
3. In its `stats-worker`, run `python backfill_impact.py`: it scores the maps again with the `impact_v2` baselines. Then
   re-evaluate the achievements of each workspace.

On the way back, deploy the new tag as usual: its migration reactivates both stats under their old id and slot before
any service restarts. Then recompute the baselines and run `python backfill_impact.py` in `stats-worker`, because every
map holds `impact_v2` facts by then, and re-evaluate the achievements. A log parked as `awaiting_link` by
either release can be bound by the other.

In compose, `stats-svc` and `stats-worker` are built from `backend/` with `APP_PATH=stats` (image
`owt-stats`) and depend on healthy `redis`, `rabbitmq` and `proxy`. Dev runs
`faststream run serve_rpc:app --reload` / `serve_worker:app --reload` with the service and `shared/`
bind-mounted and polling watchers (`WATCHFILES_FORCE_POLLING`); production runs the plain commands with
`restart: always`. Both declare a healthcheck on `GET :9100/health` (broker connection and consumers),
so an orchestrator restarts a process that is up but not consuming. Run one `stats-worker` per
deployment slice: its schedules are Redis leader-locked, so extra replicas are safe but idle.

## Operational notes

- **Shutdown order.** Stop schedulers in `on_shutdown`, but close HTTP, S3 and Redis clients in
  `after_shutdown`. FastStream drains consumers between those hooks; closing clients before
  that drain makes active rank-fetch jobs fail with `Client not started` and sends them to the DLQ.
- **Channel isolation is load-bearing.** RPC, background jobs, match-log parsing and rank fetching
  each get their own channel/prefetch. Collapsing them means one long parse can close the channel
  every other consumer shares.
- **DLQs.** The worker declares `upload_match_log.dlq`, `stats.ingest.<discipline>.dlq` and
  `stats.ingest.<discipline>.replay.dlq` (selected disciplines), `process_tournament_logs.dlq`, `achievement_evaluate.dlq`,
  `achievement_evaluate.deferred.dlq`, `tournament_encounter_completed.dlq`,
  `tournament_encounter_games_changed.dlq`, `discord_member_changed.dlq` and
  `cache_invalidation_stats_service.dlq`; the Overwatch module
  declares its own (`rank_fetch.dlq`, `rank_fetch_priority.dlq`, `rank_player_refresh.dlq`) from its `start_jobs`
  hook, and so do the LoL, Deadlock and Marvel Rivals modules (`lol_rank_fetch.dlq`, `lol_rank_fetch_priority.dlq`,
  `lol_rank_player_refresh.dlq`; `deadlock_rank_*` and `marvel_rivals_rank_*` likewise). An achievement
  evaluation that raises is rejected without requeue straight into its DLQ. An invalidation lost to
  `cache_invalidation_stats_service.dlq` is only repaired by the next event or by the cache TTL.
- **A stuck "Queued" record is a reaper question, not a queue question.** The row, not the message,
  is the source of truth; check `attempts` and the reaper settings before republishing by hand.
- **Rank fetches are scheduler-retried, not broker-retried.** A transient OverFast failure is
  recorded with backoff and swallowed, so the message is not redelivered; the next tick picks the
  tag up when `next_eligible_at` says so.
- **Baseline cache.** Impact baselines are cashews-cached for 10 minutes under
  `backend:parser:impact_baselines:{discipline}:{FORMULA_VERSION}` (the key keeps its historical prefix). Every reader, including the
  backfill CLI, must call `configure_cache()` before cache operations.
- **Baseline input order.** The loader orders rows by `(match_id ASC, global user_id ASC)`
  before the unchanged pandas reductions. Stable identity ordering prevents query-planner row
  order from changing floating-point accumulation; formulas, rank handling and cache policy are unchanged.
- **Replicas are safe.** All three schedulers are leader-locked in Redis, and rank enqueue plus
  match-log parsing are deduped (Redis keys and content hash respectively), so scaling the worker
  horizontally does not duplicate work.
- **Cache invalidation is broad on purpose.** A `cache.invalidated` event carries no user list, so every
  `/users/*` key misses after any tournament write. Expect a cold-cache burst of heavy
  aggregation queries on stats-svc right after tournament ingestion.
