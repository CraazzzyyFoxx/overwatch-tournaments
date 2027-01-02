# Balancer Service (`balancer-svc`)

Builds teams, two ways. A multi-objective genetic solver takes a whole roster and returns ranked
team variants; a live snake draft lets captains pick under a server-authoritative clock. Both need
the same workspace-scoped material — the member roster and its rank layers — and the same engine
also powers workspace custom games ("mixes"). The work lives in its own process because a solve is
minutes of pinned CPU inside a native extension: it cannot run inside a request handler, and it
would starve anything colocated with it.

The service is a headless FastStream worker on RabbitMQ. It serves no HTTP and listens on no API
port. The Go gateway owns every `/api/balancer/*` route and translates it into request/reply RPC on
`rpc.balancer.<group>.<method>` with an `x-deadline-ms` budget; this worker answers with the
`{ok, data, error}` envelope. Tournament balancing is not answered inline — the RPC returns a job id
and the solve is consumed asynchronously off the durable `balancer_jobs` queue by this same process.

- **Compose service:** `balancer-svc` (default profile)
- **Entry point:** `serve.py`
- **Run command:** `faststream run serve:app`
- **Transport:** RabbitMQ request/reply (`rpc.balancer.*`); no HTTP
- **Metrics:** Prometheus on `WORKER_METRICS_PORT` (dev 9100, prod 9100)

See [`../../docs/architecture.md`](../../docs/architecture.md) for the platform overview and
[`../ARCHITECTURE.md`](../ARCHITECTURE.md) for the `rpc → services → domain → repository → models`
layering this service follows.

## Responsibilities

- **Genetic team balancing.** Owns the balancing run end to end: input validation and limits, the
  effective roster shape, the native solve, the ranked variants, and the saved balance that becomes
  tournament truth once exported.
- **Balancer configuration.** Runtime defaults, allowed limits and presets, plus the two persisted
  override scopes (workspace default, tournament override).
- **The live draft.** Session lifecycle (create, seed, start, pause, resume, rollback, cancel,
  export), pick legality, autopick, feasibility and suggestions, and the server-authoritative clock
  that decides when a pick expires.
- **Custom games (mixes).** Workspace pickup games: lineup, per-player role constraints, team shape,
  balance, seat swaps, recorded outcomes and rotation fairness.
- **Workspace roster and ranks.** The workspace member list the balancer reads from, and the two
  rank layers behind it (see [Data owned](#data-owned)).

The heavy solve itself is the native crate's; everything above is this service's.

### Native solver

Both backends live in one in-house Rust crate, `native/balancer_native` (PyO3 + maturin, `rayon`
for parallelism), imported as the plain module `balancer_native`. They share one calling
convention, `run_<engine>(request_json, progress_callback=None) -> response_json`: the request is
`{players, num_teams, seed, roles}` plus an engine-specific `config`, the response
`variants[].teams[{id, roster}]` plus engine-specific `variants[].metrics`. Roster validation, how
a player rates a role (discomfort for the GA, preference points for the mix engine) and progress
events are shared too (`src/common.rs`). Python builds and reads that envelope in
`src/domain/balancer/native.py` and calls it through `asyncio.to_thread`, so the GIL-releasing solve
never blocks the event loop.

The crate hard-codes no role: `roles` carries each seat the roster fields (`{name, slots, flex}`)
together with the weights that role is judged by, so a role's whole meaning to an engine travels
with the request. Those weights are declared once, in `AlgorithmConfig.role_settings`
(`src/services/balancer/config/defaults.py`), keyed by roster slot code — `impact`,
`line_gap_weight` and `line_std_weight` for the GA, `mix_weight` for the mix engine. The operator
drawer edits the first three per tournament (a partial override merges field by field onto the
defaults); a mix host sets only `mix_weight`, in their own preferences.

`tournament_balancer` (`src/moo/`, `run_moo_optimizer`) is the default backend.

*Multi-objective* here means literally two objectives, NSGA-II style: **balance** (how close the
teams are in strength) and **comfort** (how well players sit on roles they want). The crate returns
a Pareto front rather than one answer — no variant on it is better than another on both axes — and
`rank_comfort_tilt` weighs the normalized objectives into the `composite_score` that orders the
front and picks the primary variant. Every returned variant is a legitimate trade-off, which is why
the API surfaces variants and not a single team set.

`mix_balancer` (`src/mix.rs`, `run_mix_balancer`) is the second backend, pinned to the two-team
pickup-mix flow: a Rust port of the mixtura-dev/mixtura-balancer C++ engine (MIT). It enumerates
every player/role split, each unordered split once, so it returns the true optimum instead of a GA
approximation, but only for exactly two equal teams. Its parity tests compare it with output of the
C++ engine captured before that was removed (`tests/fixtures/mix`). Without the extension both
backends fail (`RuntimeError: Native balancer engines require balancer_native to be installed`).

**Mix rules.** The mix engine also takes soft rules (`config.mix_rules`, `src/mix/rules.rs`): each
adds a non-negative penalty in rating units to a candidate's total, after the four C++ terms and
under the same pruning, so a rule moves the split itself, not just the seating after it. No rules,
no change: the parity tests run without any. The one rule today is `lane_matchup`: a format preset
declares its lanes (`TeamFormatPreset.lanes`, Deadlock 6v6 = three duo lanes), and each team's
seats are split into lanes so that lane `i` faces lane `i` of the other team. `weight` prices the
rating gap between opponents (each lane compared strongest to strongest), `cohesion_weight` the gap
inside one lane (strong lane with strong); dropping cohesion pairs the strongest with the weakest.
The host's knobs are `mix_rules.lane_matchup` in their mix preferences (on, 0.5, 0.25 by default;
on random 12-player lobbies these cut the opponent gap per seat by ~11% against lanes assigned after
the split, for ~4 rating points of team-total gap). `src/domain/balancer/mix_rules.py` resolves them
against the format, matched by `preset_code` (an edited format whose size no longer fits gets no
lanes). Each option stores `annotations.lane_matchup = {rule, teams}` with the spec it was scored
with, plus `statistics.mix_balancer_rules`. A host's seat swap re-scores that frozen spec through
`balancer_native.evaluate_mix_rules`, which seats the lanes afresh by rating. Swapping two teammates
of different lanes instead trades their lanes and adds `manual: true` to the annotation: from then
on the call passes the stored lanes as `groups`, the engine scores them as given, and a swap between
teams trades the two places in the lanes. If the engine cannot score hand-set lanes, the swap is
refused (422) instead of dropping them. A new balance replaces the document, the mark with it.
A new rule is a `RuleSpec` variant, a `MixRules` field and a branch in `resolve_mix_rules`.

### Role ontology and team-format checks

Saved `balancer.team_slot` rows reference `(role_id, dimension_id)` in the owner's discipline.
An open slot has no role (`NULL`); `flex` remains only the solver document's open-slot key.
Team-member API roles are `{dimension, role, parent?}` or `null`, never a role enum.

Queued tournament/upload jobs freeze their owner's format and ontology alongside the player snapshot;
mix runs use the mix's format. Every result team includes `format_violations` and `format_advisories`.
All export paths check each starter's complete assignments, including registered non-rated roles,
and reject hard violations with HTTP 409 `team_format_violation`. Benches do not count as starters.

Only active sub-role rules with `recommended_max <= 1` enable the tournament solver's
`AlgorithmConfig.sub_role_collision_weight` term. Other recommendations are post-solve advisories
and break equal-objective ties only. The mix engine has no collision term, so all its recommendations
use that post-solve path; neither engine gains a new Rust objective.

Mix creation accepts `discipline` and optional `team_format_preset`. The effective discipline must
be enabled in the workspace, including on clones. Format selection is explicit preset, else the
clone's format, else the workspace default, else the module preset; the mix freezes its own copy.
Host mix preferences no longer edit `role_mask` / `roster_shape`, and `role_settings.flex` is now
`open_slot_settings`. Workspace defaults use
`GET|PUT /api/v1/workspaces/{workspace_id}/team-formats/{discipline}`; tournament copies use
`GET|PUT /api/v1/admin/tournaments/{tournament_id}/team-format`.
See the [P2 release guide](../../docs/multi-game-p2-roles-release.md) for the complete wire cutover.


## Interface

The worker subscribes to `rpc.balancer.*` and consumes one durable job queue. Method groups:

| Namespace | Covers |
|---|---|
| `rpc.balancer.config` | Public read: runtime defaults, allowed limits, presets that drive the client's balancer form |
| `rpc.balancer.admin.*` | Tournament and workspace balancer config, the saved balance (read/save/export), rank export, tournament summary |
| `rpc.balancer.teams.*` / `admin.teams_import` | Team roster import from an uploaded file, and export of a tournament's registered teams |
| `rpc.balancer.jobs.*` | Async balancing: `create` (uploaded roster), `create_for_tournament` (the tournament's own pool, nothing uploaded), `status`, `result` |
| `rpc.balancer.draft.*` | Board and session reads, feasibility/suggestions/pick options, admin lifecycle, pick actions, export |
| `rpc.balancer.custom.*` | Mix lifecycle, lineup, host/co-host grants, role mask, balance, seat swaps, outcomes, rotation, Discord posts (`post_signup`, `post_discord`, `delete_discord_post`), the bot's render input (`discord_view`, internal), the player's own seat (`self_*`, including `self_current` — the open mix the player is in, else the workspace's newest, for the bot's `/mix seat`, and `open_active` — every open mix, for its list), the game source's bot lobby (`create_bot_lobby`, `ingest_status`, `bot_lobby_callback`; see **Bot lobby** below) |
| `rpc.balancer.players.*` | Workspace roster page, rank writes per layer, ranking-author list |
| `rpc.balancer.ranks.list` | Read-only admin overview: every rank value of every workspace member, one flat row per value |

The full method list with request/response schemas is published at `/api/docs`, generated from
`src/openapi_schemas.py` (`OPERATIONS`) and `src/openapi_docs.py` (`DOCS`); a subject the gateway does not route
(`custom.discord_view`, `custom.open_active`, `custom.hosted_active`) stays out of it. Every mix answer is a model of
`src/schemas/custom_game_read.py`, and `tests/test_custom_payloads.py` holds them to the bytes on the wire.

**Queues consumed.** `balancer_jobs` (durable, `x-message-ttl` 15 min, dead-lettered to `dlx` →
`balancer_jobs.dlq`, declared on startup), on its own channel with `prefetch_count=2` so a
multi-minute solve cannot stall the RPC channel. The bot reports nothing back here — every Discord
message this service sends is a `discord_message` row claimed in the transaction that decides to
send it, and discord-service writes the outcome (the ids, or Discord's refusal) onto that same row.

**Discord messages.** This service never renders a card, calls Discord or holds a bot token; it
claims rows and answers what discord-service asks. A mix's messages are filed under subject
`mix:<id>`: the signup card in slot `signup` (kind `mix.signup`), one row per posted lineup in slot
`lineup:<lobby>:<match>` (kind `mix.lineup`). The single-mix read returns them as `discord_posts`
(id, slot, kind, status, jump url, error, created_at) — a `pending` older than the
`discord_commands` TTL reads `lost`, and `deleted` rows are left out. `post_signup` claims the new
card and marks the mix's previous live one for deletion in the same transaction, so the channel
never holds two cards counting two rosters. `post_discord` claims the lineup row for the lobby's
next match. `delete_discord_post` is the host's undo for one message; `hard_delete` deletes every
message of the mix; `close` and `cancel` delete nothing — the signup card refreshes into its
finished state and the lineups stay as history.

**`rpc.balancer.custom.discord_view`** (internal: no gateway route, no identity; discord-service is
the only caller) is the render input. Request `{custom_game_id, lineups: [{lobby_index,
match_number}]}`; reply: the mix's id, workspace, status and board url; `signup` (mix name, host,
signup mode, status, lobby count, `updated_at`, and the roster as `{name, role, benched, rank}` at
the ranks the balancer balances with); and one entry per requested lineup — the lobby's shown
option (`variant`, `players`, `team_names`), next map and its art, the lobby code, points per win, lobby letter,
the seated players' Discord ids (`mention_user_ids`) and the voice-button target. A lineup is
`current: false` once its match is recorded, when its lobby or shown option is gone, or when the
mix is finished — the bot then leaves that card as it is. Unknown mix → `not_found`.

Rendering (the cards, the lineup picture, its fonts and art) and the projection that keeps live
cards in step with the board live in discord-service: it consumes the `pickup_mix_changed` facts
this service emits and re-renders from `discord_view`.

**Bot lobby.** For a discipline with a `lobby_bot` hook (Deadlock) the host has the game source's bot open the
in-game party of a lobby's live match (`create_bot_lobby`: 409 `no_live_match`, 422 `unsupported_lobby_bot` /
`invalid_region`, 429 `lobby_bot_rate_limited:<s>` with `Retry-After`, 503 `lobby_bot_failed`). The party code becomes
`mix.lobby.lobby_code`, the host's region is remembered in `balancer.user_config.bot_lobby_regions`, and the
row in `mix.bot_lobby` (token stored as SHA-256) is dropped with its encounter. The match id arrives by the source's
callback (`bot_lobby_callback`, public, 204 for every token; the gateway relays the raw body and `X-Callback-Secret`)
or by `bot_lobby_poll`, a 60 s tick under the Redis lease `balancer:bot_lobby:poll:leader` that asks the source for
parties younger than 20 min; stats-service files that id as the round's import. `ingest_status` answers per seated
player whether their own client uploads matches (`null` = unknown), cached 15 min per account in Redis. The mix read
carries `bot_lobby` per lobby and the viewer's `bot_lobby_region`; `match_history` rows also carry
`match_search_error` while a search is `searching` (`no_match_yet`, `source_unavailable`) and
`match_search_next_attempt_at`.

**Events published to the broker.** `BalancerJobEvent` onto `balancer_jobs`, which this same
worker consumes — job creation and job execution are one process, split by a queue rather than by a
service. Everything else leaves through the outbox (`event_outbox`, drained every second by this
worker's own `drain_outbox` tick), written in the mutation's own transaction, so a rolled-back write
announces nothing:

- `PickupMixChangedEvent` onto `pickup_mix_changed`, from `emit_pickup_mix_changed` — every mix
  mutation emits it (`custom.*`, the `self_*` seat actions, and `players.upsert`/`players.set_ranks`
  with no mix id, because a renamed player or a corrected rank shows on every mix of the workspace).
  tournament-service emits the same fact (`change: "pick_ban"`) when a mix match's hero room
  crosses Pre-game ↔ Live; the emitter lives in `shared/services/pickup_mix_realtime.py`.
  It carries no state, only where to look; discord-service consumes it.
- `DiscordCommandEvent` (`send` / `delete`, naming the row by `message_ref`, no card) onto
  `discord_commands`: `custom.post_signup` (the delete of the previous card, then the new one),
  `custom.post_discord` (the new lineup), `custom.delete_discord_post` and `custom.hard_delete`
  (deletes).
- `PickBanRoomOpenRequestedEvent` (`event_id` `pick_ban_room_open:<encounter>`) onto tournament-service's
  `tournament_pick_ban_room_open`: `custom.start_match` on a mix with a hero ban preset, which it
  freezes on the lobby (`live_ban_preset`) for the room to open on.
- `PlayerRefreshRequestedEvent` (`source: mix_signup`) onto `player.events` / `player.refresh_requested`:
  `custom.self_join` when it seats a new roster row (never on a repeat click or a host's roster edit); the game's rank
  collector priority-fetches the player's accounts and identity refreshes their Steam names. Reference-only: the
  mix's ranks are not touched.

**Realtime topics** (published to Redis, relayed to clients by the gateway):

| Topic | Events | Durability |
|---|---|---|
| `draft:{session_id}:board` | `draft.pick_started`, `draft.autopicked`, `draft.blocked`, `draft.completed`, … | Durable. Published inside the mutation transaction, so the persisted event id orders with the pick and a reconnecting client replays from its cursor. One topic per draft session, a tournament's or a mix lobby's alike; a mix draft's lifecycle moves also signal `workspace:{id}:pickup_mix` |
| `tournament:{id}:balancer` | `balancer_job.{queued,running,succeeded,failed}` | Durable, awaited so transitions keep their order |
| `tournament:{id}:balancer` | `balancer_job.progress` | Ephemeral (`event_id=0`, Redis only) — high-frequency ticks that would pollute the replay cursor |
| `tournament:{id}:balancer` | `balancer.balance_saved`, `balancer.teams_changed`, `balancer.config_changed` | Durable, but fire-and-forget: the mutation response does not wait on the publish |
| `workspace:{id}:pickup_mix` | `pickup_mix.updated` | Non-durable, carries no row data — only which `change` it was; on `hard_delete` the mix page re-reads the scoreboard |

Job realtime is skipped entirely for jobs created without a `tournament_id` (API-key and public
jobs): there is no page to broadcast to.

**Periodic work.** The draft clock supervisor, started with the app and running for the process
lifetime. It polls for `LIVE` sessions every 2 s (10 s while none are live, cut short by a
`draft:clock:supervisor` nudge on start/resume) and spawns one lock-guarded clock loop per session.

### Async balancing jobs

`jobs.create` / `jobs.create_for_tournament` validate the input, resolve the tournament's roster
shape, write the job to Redis and publish to `balancer_jobs`, then return `{job_id, status:
"queued"}` immediately. Nothing about the job lives in Postgres: metadata, the input payload, the
event log and the result are four Redis keys under `balancer:job:{job_id}:*`, all expiring together
after `BALANCER_JOB_TTL_SECONDS`. A caller polls `jobs.status` for `queued | running | succeeded |
failed` plus the current stage and progress, then reads `jobs.result` once the status is terminal —
or watches the realtime topic above and skips most of the polling.

### Draft clock

Pick deadlines are the server's, not the client's. Each `LIVE` session gets a clock loop that holds
a Redis lock (`draft:{id}:clock_owner`, 10 s TTL renewed every 3 s), sleeps until the current pick's
`clock_expires_at`, and fires an autopick when the deadline passes. Manual picks and pauses publish
a nudge on `draft:{id}:control` so the loop re-reads state instead of waking on a stale deadline. An
autopick that fails is logged with its session and pick and tried again after 1 s, or at once on a nudge.

Every finalizing write is an optimistic compare-and-set: the update is conditional on both
`status = 'on_clock'` and the caller's `expected_version`, so exactly one writer's `rowcount` is 1
and everyone else gets a 409 (`pick_already_resolved`). This is what makes the clock safe to race
against a human — an expired autopick that loses to a manual pick landing in the same instant is a
no-op, not a double pick. A lifecycle move (pause, resume, rollback, cancel) locks the session's picks before it
reads the board, so it waits out a pick in flight. A rollback with `expected_pick_id` and
`expected_player_id` answers 409 (`rollback_not_last_pick`) when the last pick is no longer that one.

A reconnecting client re-reads the board snapshot and replays durable draft events from its cursor;
nothing about the clock is client state, so a client that was offline across a deadline sees the
autopick as an ordinary event.

### Custom games: two id spaces

A mix's **host and co-hosts are `auth.user` ids**; its **lineup is `workspace_member` ids**. Hosting
is an act performed by an account, playing is a property of a workspace membership, and the two do
not share a key. The consequences are load-bearing:

- A workspace member who has never signed in has no `auth_user_id` and therefore cannot be made host
  or co-host — the roster payload exposes `auth_user_id` precisely so the picker can exclude them.
- Write access is not the workspace `custom_game` permission. Only `create` is gated that way (a new
  mix has no per-game grant to check); every other mutation re-loads the game and re-checks
  host-or-co-host itself, so a co-host holding only the plain `player` role can still write. A
  superuser (token flag, never an API key) writes every mix.
- An API key needs both: its owner runs the mix, and the key carries the action's `custom_game.*` scope
  (`custom_game.delete` to cancel, `custom_game.update` for every other write and for the mix's draft).
  Keys can only hold scopes their owner has, so a co-host without the workspace `host` role cannot
  delegate theirs to a key.
- Reads stop at workspace membership. Watching a mix requires no grant.

### Rank layers

A member's rank exists in two layers that are **never merged**: the **workspace canon** everyone
inherits, and each **ranking author's own book**, which overrides canon for that author alone. The
nullable `author_user_id` is the discriminator; there is deliberately no `scope` column that could
disagree with it. `players.set_ranks` picks the layer from the request's `scope`, and the author
layer is always the caller's own — a foreign book is readable by every workspace member and writable
by nobody else. An API key writes its owner's book only with `custom_game.update`. Deleting a role from a layer is how inheritance is restored. Reads return both
dictionaries side by side so a client can tell an inherited number from an overridden one.

Both stored layers and `member_hidden_rating` use catalog `role_id` of the discipline's rated
dimension, with composite `(role_id, dimension_id)` foreign keys. Domain dictionaries still use
role codes within that discipline; OW and LoL `support` never share a row. Workspace roster/rank
RPCs accept `discipline`; omission selects the workspace's first enabled discipline. Known mix
and tournament consumers pass the owner's discipline.

Resolution uses the caller's registration/author override, then workspace canon, then
`discipline(code).native_ranks`; the effective source is `native`, not `ow`. Overwatch's reader
reduces its latest account snapshots by role and normalizes onto the owner's grid. LoL's reader
is its module's (`native_ranks`, Solo/Duo); a LoL mix no longer requires an organiser grid — it
falls back to LoL's own ladder. No other game's default can satisfy it. Workspace grid defaults
are independent per discipline; tournament pins are preserved and do not require workspace
activation.

For a game with a native layer (Overwatch, LoL, Deadlock), a member's rank value can exist in nine places —
the two stored layers, the mix ranker's hidden rating, the native snapshot, the two effective values
the resolver computes, and the three historical records (registration, tournament roster seat,
recorded mix seat).
`ranks.list` (`src/services/rank_overview.py`) puts these on one screen as a long-format table,
scoped to the discipline: one row per rank value, no grouping, a single `UNION ALL` so the
filters, the sort, the exact total and the page all run in Postgres. The two effective layers are
computed in SQL rather than read from a table, which is why `tests/test_rank_overview.py` pins them
against `MemberRankService.resolve` for both orders on the same fixture. The hidden layer shows the
ranker's projection of `(mu, sigma)` onto the open scale (`Ranker.projection`, workspace knobs), not
the raw `mu`. It is read-only and needs `team.update` — the same grant writing the canon needs,
because it shows every author's book at once.

### Mix ranker

How a recorded mix round moves ranks is the **host's** choice (`user_config.rating_mode`): `points`
adds/subtracts the flat `points_per_win`; `ranker` moves every seat by its own amount and the host's
mixes balance on the **effective rating**. The idea and its specification are
[mixtura-ranker](https://github.com/mixtura-dev/mixtura-ranker) by Dmitriy
([@dmelackov](https://github.com/dmelackov)) — `docs/MathDescription.md` at commit `32f3f039`;
`src/domain/mix_ranker.py` is an independent implementation of it, not a port of its code.

- **Two ratings per member and catalog role.** The open one is the rank in the host's book (the
  expert's number, as before). The hidden one is an OpenSkill Thurstone-Mosteller `(mu, sigma)` in
  `balancer.member_hidden_rating`, unique per `(workspace_member_id, role_id)` of the discipline's
  rated dimension — never per platform player. It advances on every recorded match in both modes
  for role-bearing seats. An open (`flex`) seat contributes to results but stores no hidden rating
  and moves no host book.
- **Effective rating** = open rating + gate × (hidden projected onto the open scale − open). In ranker
  mode the solver gets it, `encounter.team_member.rank` freezes it, and the lineup document keeps the open
  rank beside it as `players[uuid].open_ratings`.
- **After a match** the open rating moves by the match's impulse on the hidden projection plus a pull
  towards the hidden rating, never against the result. The applied amount is frozen per seat in
  `mix.round_member.rank_delta_applied`; undo gives back exactly that.
- **No ceiling.** Below `rating_avg` the open scale is the specification's sigmoid onto
  `[rating_min, rating_max]`; above it the sigmoid carries on as its tangent, so a player who keeps
  winning keeps climbing past `rating_max`. `rating_max` is the scale's steepness (shown as *Rating
  scale*), not a cap; only `rating_min` bounds the open rating.
- **The hidden book is derived** — a fold over the workspace's recorded mix rounds by role ID.
  Undo, a change of `rating_min`/`rating_max`/`rating_avg`/`sigma_init`, and the admin's *Recalculate
  hidden ratings* (`admin.workspace_ranker_rebuild`, beside *Ranker settings*) replay it from scratch;
  a workspace starts empty until the first rebuild or recorded match.
- **Knobs** live in `workspace_config.ranker_json` (`admin.workspace_ranker_get/upsert`); `variant`
  picks `corrected` (default: gate and pull scaled by the hidden rating's own uncertainty) or
  `reference` (the specification's whole-range scaling). Deviations from the specification and the
  synthetic replay behind the default are listed in the module docstring.

## Data owned

One PostgreSQL database, one SQLAlchemy metadata in `backend/shared/`; this service ships no
migrations of its own — there is a single Alembic project at `backend/migrations/`.

Writes, in the `balancer`, `mix` and `draft` schemas unless noted:

- `balancer.balance`, `balance_variant`, `team`, `team_slot` — the saved balancing run and its normalized
  result. `exported_team_id` is the boundary where balancer output becomes tournament truth.
- `draft.session`, `team`, `player`, `pick`, `audit_event` — the live draft.
- `balancer.workspace_config`, `tournament_config`, `user_config` — the three balancer config scopes: the
  workspace's (including the mix ranker's knobs), one tournament's, and one account's own mix
  settings (solver knobs, points per win, rating mode); roster rules belong to each mix's frozen format.
- `mix.custom_game`, `co_host`, `lobby`, `player`, `player_role`, `team_name` — mixes. A lobby's
  `live_encounter_id` points at its started, unrecorded match.
- `mix.bot_lobby` — the game bot's party for a live match (code, callback token hash and secret, reported match id).
- `balancer.member_rank` — both rank layers.
- `balancer.member_hidden_rating` — the mix ranker's hidden ratings (derived; rebuildable from the recorded rounds).
- `mix.round`, `round_member` — what only the balancer reads about a recorded round: its lobby,
  the points-per-win applied, and per member the frozen `rank_delta_applied` or "busy" (in another lobby, or away).
- `encounter.encounter`, `encounter.team` (two participations), `encounter.team_member` (+
  `team_member_role (team_member_id, dimension_id, role_id)` for leaf assignments, `is_captain` from the lineup),
  `encounter.game` (one game), `encounter.game_team`, `encounter.readiness` (both seats, at Start), and one
  `encounter.result_audit` journal row, written through the shared result writer (`apply_result`) — all owned by the
  mix (`custom_game_id`, result source `host`). `start_match` opens the encounter, its rosters and its awaiting game
  through `start_mix_match`, seating the ban opener in slot 1 when the mix has a hero ban preset;
  `record_outcome` scores and completes it and writes `mix.round*` through `record_mix_result`;
  `cancel_match` (and closing the mix) deletes it. Recorded, they are the only durable trace of a played mix game.
- `roster.team_format`, `team_format_dimension`, `format_role_rule` — the mix-owned format copy.

Reads only: the `registration` schema (tournament-service owns those writes — a draft pool entry *is*
a registration, which is why roles, ranks and top heroes are never copied into draft-local tables),
the `tournament` schema, `public.workspace` / `public.workspace_member`, and `auth.user`.

Entity diagrams: [`../../docs/database_erd.md`](../../docs/database_erd.md) —
[`balancer`](../../docs/database_erd.md#balancer--balancer),
[`draft`](../../docs/database_erd.md#draft--draft),
[`mix`](../../docs/database_erd.md#mix--mix),
[`member_rank`](../../docs/database_erd.md#member_rank--balancer),
[`encounter`](../../docs/database_erd.md#encounter--encounter).

## Dependencies

- **PostgreSQL** — everything durable listed above.
- **RabbitMQ** — the `rpc.balancer.*` request/reply surface and the `balancer_jobs` work queue;
  `pickup_mix_changed` and `discord_commands` are published (outbox), never consumed here.
- **Redis** — four distinct roles: job store (metadata, payload, event log, result), draft clock
  locks and control pub/sub, realtime event fan-out, and the shared quota gate's counters and
  lease sets (`backend/shared/quota/`, its own client off the same `REDIS_URL`).
- **Identity** — not called. The gateway injects the resolved identity into the RPC message and the
  worker rehydrates an `AuthUser` from it; permission checks are local.
- **discord-service** — over RPC only (`shared.services.discord_client.DiscordClient`): the guild's
  channels when a workspace admin sets the mix channels / voice category / general voices, the
  category's voices for a mix's voice picker, and voice moves.

The only external API is the game source behind the bot lobby (deadlock-api, called directly with
`X-API-KEY` when `DEADLOCK_API_KEY` is set); no S3, no outbound `proxy` egress.

## Configuration

`backend/env/balancer.env`, layered on `backend/env/common.env`. What actually changes behaviour:

- `BALANCER_JOB_TTL_SECONDS` (default 86400, clamped to 900…604800) — lifetime of every
  `balancer:job:*` key. It is also the TTL of the quota lease a job holds (`quota.lease(...,
  ttl_seconds=...)` in `services/balancer/jobs.py`), so it must stay well above the longest
  possible job: a lease that expires early hands the concurrency slot to someone else while the
  job is still solving.
- `RPC_PREFETCH_COUNT` (default 16) — how many gateway RPC handlers run at once in the process (a
  permit pool, `shared.rpc.deadline.configure_rpc_concurrency`), and each RPC consumer's AMQP prefetch
  (QoS is per consumer, not per channel). The job consumer's prefetch is fixed at 2.
- `WORKER_METRICS_PORT` — Prometheus scrape port.
- `REDIS_URL`, `RABBITMQ_URL`, `POSTGRES_*` — inherited from `common.env`.
- `PUBLIC_SITE_URL` — the public origin of the site. The bot lobby's callback URL is built from it and omitted for
  a localhost value (the poll then finds the match id); also the Discord card's board link.
- `DEADLOCK_API_KEY` (optional, recommended) — raises deadlock-api's per-IP limits for lobby creation, the poll and
  ingest status.

Balancer algorithm parameters are *not* environment configuration. Defaults, limits and presets live
in `src/domain/balancer/config/` and are served by `rpc.balancer.config`; persisted overrides live
in `balancer.tournament_config` (tournaments) and `balancer.user_config` (a host's mixes). How the
solver uses each of them: [`../../docs/balancer-algorithm.md`](../../docs/balancer-algorithm.md).

## Running

```bash
# from backend/balancer-service
faststream run serve:app
```

Under Compose the service is `balancer-svc` in the default profile, built from `./backend` with
`APP_PATH=balancer`. Dev adds `--reload --reload-dir /app/balancer-service --reload-dir /app/shared`
with forced polling; production runs the bare command with a healthcheck on `GET :9100/health` (broker
connection and consumers). It waits on healthy `redis` and
`rabbitmq` only; Postgres is external. Resource limits are 2 CPU / 512 MB in dev and 4 CPU / 768 MB
in production, sized for the solver rather than for request handling.

The native extension is built during the image build (maturin, into a wheel of its own). Locally,
on any OS: `maturin develop --release --features extension-module` from
`native/balancer_native`; `cargo test --release` there runs the Rust suites (on Windows, put the
venv's base Python on `PATH` so the test binary finds `python3XX.dll`). Without the module the
tests that need it skip.

## Operational notes

- **Two solver deadlines.** The native optimizer honours its own `time_limit_ms` (max 600 s);
  `_SOLVER_WATCHDOG_SECONDS` (660 s) is a coarse outer `asyncio.wait_for` that fails the job rather
  than waiting forever should the solver ignore its budget. `BALANCER_JOB_TTL_SECONDS` must exceed
  both — its floor of 900 s exists for exactly this reason: it is the quota lease's TTL, and an
  expired lease releases a slot the job is still using.
- **Quotas are not this service's.** Jobs, exports and imports call the shared gate
  (`backend/shared/quota/`) — a `lease` around a solve, a `charge` on the admin export and binary
  import paths — and it owns every number: the workspace and key/session budgets, the per-operation
  cost, the upload and player-count caps, the 429 and its `Retry-After`. A dead worker's lease is
  pruned by the next reservation rather than held until a set expires. The published client
  contract, including the seeded limits, is
  [`../../docs/api-rate-limits.md`](../../docs/api-rate-limits.md).
- **Job redelivery is safe.** `execute_balance_job` returns immediately if the payload is gone or the
  job already reached a terminal status, so a redelivered message is a no-op rather than a second
  solve. A genuinely failed job re-raises, so the message is not acked and RabbitMQ applies the
  queue's dead-letter policy.
- **Late RPC calls are dropped.** The shared broker installs a deadline middleware: a request whose
  `x-deadline-ms` budget has already elapsed is discarded before the handler runs.
- **The clock is replica-safe but single-owner.** Per-session Redis locks mean multiple replicas can
  run the supervisor without double-firing autopicks, but only one owner drives a given session; if
  it dies, the 10 s lock TTL bounds the gap before another instance takes over.
- **Custom-game balancing is synchronous.** `custom.balance` calls the engine inside the RPC
  deadline, unlike tournament balancing. It stays tractable because `mix_balancer` declares
  `max_teams = 2`, so the runtime caps a mix at two teams and benches the surplus rather than
  growing the search. A lineup that genuinely needs more than two teams must go
  through `tournament_balancer` and the job queue.
- **Large payloads bypass the event loop.** Uploads reach ~25 MB and results tens of MB, so both
  JSON serializations run in `asyncio.to_thread` before touching Redis.
