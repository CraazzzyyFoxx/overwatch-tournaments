# Business-logic inventory

Canonical map of **domain rules**, not HTTP plumbing. Architecture and request flow live in [`architecture.md`](./architecture.md); vocabulary in [`glossary.md`](./glossary.md); identity in [`users-identity.md`](./users-identity.md); tables in [`database_erd.md`](./database_erd.md).

Authority is the server. The frontend duplicates a few gates for UX and cites the Python symbol it mirrors.

---

## 0. Where logic lives

One PostgreSQL database, one SQLAlchemy metadata (`backend/shared`). Domain boundaries are Postgres schemas: `auth`, `players`, `public`, `tournament`, `matches`, `overwatch`, `rank`, `balancer`, `achievements`, `analytics`, `log_processing`, `realtime`, `subscriptions`.

| Owner | Decides |
| --- | --- |
| `tournament-svc` | Tournament lifecycle, registration, brackets, results, pick-ban, scrims, outbox sweeper, organizer dashboard and readiness |
| `balancer-svc` | NSGA-II / mix balance, live draft, custom games |
| `identity-svc` | JWT, OAuth, RBAC, hostnames, API keys, player linking |
| `stats-svc` | Match logs, match import by external id, impact/MVP, achievements, native ranks (OverFast, Riot API, deadlock-api, RivalsTracker); public statistics, `/users/*` player statistics and achievement reads |
| `analytics-svc` | OpenSkill / linear / ML shifts |
| `app-svc` | Catalogs, player identity (directory, search, merge), workspaces, notifications, assets |
| `stream-svc` | Twitch live status (Redis), participants' POV broadcasts and their VOD ids (`stream` schema), VOD match timestamps |
| `discord-svc` | Log ingest, subscription resync |
| Gateway | JWT, topic ACL — not domain |

---

## 1. Tenancy and identity

**Workspace** is the tenant root. Nearly every business row carries `workspace_id` directly or through `tournament` / `workspace_member`.

**Host → tenant** (`backend/shared/tenancy/hostnames.py`):

- Subdomain of `PLATFORM_ZONE`. Label 1–63 chars, `[a-z0-9-]`, no leading/trailing hyphen. Reserved: `www`, `api`, `auth`, `admin`, `app`, `assets`, `static`, `cdn`, `mail`, `ws`.
- Custom domain is a **separate** path: multi-label FQDN **not** under the platform zone, UNIQUE, proven by DNS TXT (`custom_domain_verified_at`). The two resolution paths are mutually exclusive.

**Four layers, joined at `workspace_member`:**

1. `auth.user` — login, sessions, RBAC.
2. `players.user` — the game person (BattleTag, history). `auth_user_id` UNIQUE nullable. `NULL` = virtual/shadow player (from a log or CSV; cannot sign in).
3. `public.workspace_member` UNIQUE `(workspace_id, player_id)` — anchor for rosters, registrations, drafts, achievements, ranks. **No** `auth_user_id` and **no** role column: role lives only in `user_roles`.
4. `balancer.member_rank` — rank layers on the member.

**Linking is anti-takeover:**

- `OAuthConnection` UNIQUE `(provider, provider_user_id)` — one external subject binds to one account. One account may hold several subjects of the same provider.
- OAuth callback: (1) proven `provider_user_id` → (2) exactly one unowned player matching the handle → (3) new account. Never overwrites an already-owned player.
- Self-service link requires a Discord, Battle.net, Riot or Steam OAuth connection **and** a handle intersection with `social_account`; otherwise 403; another owner → 409.
- Unlink is blocked while the account holds any workspace role other than `player` (otherwise an orphan `workspace_member` that admin lists cannot see, because those lists require `auth_user_id IS NOT NULL`).

---

## 2. RBAC

Grant-only catalog + workspace system roles + a **deny overlay** that beats every grant, including superuser. Catalog: `backend/shared/rbac/catalog.py`. Evaluation: `AuthUser.has_workspace_permission`.

| Role | Grants |
| --- | --- |
| `owner` | `admin.*` |
| `admin` | Everything except governance (`role` / `permission`) and `workspace.delete` / `workspace_member.delete` |
| `host` | Player reads + full `custom_game` CRUD (this **is** the right to run a mix) |
| `referee` | Player reads + the organizer's reads (`_STAFF_READ_RESOURCES`) + match results and the registration queue |
| `caster` | Player reads + `match.read` + `cast.control` |
| `player` | `*.read` on `_PLAYER_READ_RESOURCES`: nothing that shows organizer-only data |

Allow-by-default capabilities exist only so a deny row can revoke them: `account.avatar`, `account.social`, `registration.self_register`, `workspace.self_create`.

Evaluation order: deny → superuser / global-admin → global permission → workspace-admin bypass (not on governance, not on destructive delete) → workspace grant.

Other rules:

- `assign_default_member_role_if_roleless` fires only when the account has **zero** roles in that workspace; it never downgrades.
- The last owner cannot be removed.
- API-key scopes **are** permission names; they are intersected with the owner's real RBAC and baked into the JWT. There is no second scope-check path: a route that authorizes the account itself (an owner, a captain, "my inbox") refuses keys at the gateway (`RouteSpec.SessionOnly`, 403 `session_required`).
- Host ≠ admin panel: `custom_game` is carved out of admin-panel access.

---

## 3. Tournament lifecycle

Status is **derived** from the flow nodes (`backend/shared/core/flow_state.py`, written by `FlowNodeService.sync_tournament_status` in the transaction of every node move); node lifecycles live on the nodes (`FlowNodeService.transition`). Only `tournament-svc` applies them.

```
ANNOUNCEMENT → LIVE → COMPLETED ⇄ ARCHIVED
```

`announcement` while every lifecycle node is `draft`; `live` once any has left `draft`; `completed` when every sink is done. `ARCHIVED` is the only manual status: `tournament_archive` archives a `completed` tournament (409 `tournament_not_completed` otherwise) and un-archives it back to `completed`; a correction that makes the flow incomplete turns an archived tournament `live`.

`is_finished` is **derived**: true exactly for `COMPLETED` and `ARCHIVED`. “In play” = `LIVE` with a live stage node (a registration filling up is not a ball in play).

**Schedule** (`flow_node_schedule`, set per node by `flow_node_schedule_set`):

- Phases: registration `open`, `check_in`; formation `start`; stage `start`.
- `starts_at` moves the node (`SCHEDULE_TRANSITIONS`: registration `draft → open`, `open → check_in`; formation `draft → forming`; stage `ready → live`). `ends_at` **never** moves a node — it only closes that phase's action window.
- One row per phase; `ends_at > starts_at` when set; a registration's `check_in` starts after its `open`.

**What moves a node — only two things:**

1. An admin via `flow_node_transition`. A manual move does not touch `auto_transitions_enabled`: the tick only moves a node from the exact status its phase starts from, so it never undoes an admin's move.
2. The 30-second tick. Forward only, one due row at a time, tournament row locked before the node, one transaction per node. A refused move (no registration form, an input not final) is skipped and retried.

Side effect of a stage's `ready → live`: its encounters are generated (the group-stage auto-start).

**Visibility.** A hidden tournament 404s as “not found”. Preview allowlist (`tournament_preview_access`) for unpublished hidden events. Exception: a **scrim container** is readable by any workspace member (the opponent must open the link before claiming). Listings still hide the container.

---

## 4. Registration, captain teams, admission

### Windows

Sign-up and check-in are windows of a **registration node** (`backend/shared/services/registration_window.py`):

- Sign-up is open iff the node is `open` and inside its `open` schedule row (a missing row means the status decides), or the node is `check_in` and `allow_late_registration` is on. `allow_late_registration` lifts the row's `ends_at` without erasing the intended close time.
- A sign-up is *late* (written as a reserve) when the node is `check_in` or past the `open` row's `ends_at`.
- Check-in is open iff the node is `check_in` and inside its `check_in` row (a missing row means open).
- Several registration nodes run independent windows in one tournament.

### Form, intake settings and statuses

The form holds the questions and the profile-level rules (open profile, rank visibility). Who may take part in an intake and when lives in the registration node's config: auto-approve, capacity, bench size, late sign-up, team rank rules, Discord-guild requirement, subscription toggle/stage/scope.

A new sign-up opens with the answers of the player's newest entry in another tournament of the same game, in any community: roles, accounts, stream POV and the player's own on-call answer, cut to what the new form's validator accepts. Notes, the organizer's own questions and ranks never carry over (`services/registration/previous_answers.py`).

Registration statuses are a per-workspace catalog. `ready` / `incomplete` **cannot be written by hand** — they are derived from roles + ranks.

One registration per player per tournament (partial unique). Withdrawal is **final** — an invite cannot revive a withdrawn/rejected row.

**Reason of a status.** An `insufficient_data` or `rejected` entry may carry the organizer's reason, private to the registrant and the organizers. A change of status drops it. `registration.rejected` and `registration.incomplete` carry it to the player; the latter goes out when the entry becomes incomplete and again when its reason is set or changed.

**In reserve.** When the last formation fed by a registration node completes, `tournament.reserve` goes once per person and node to every approved entry (checked in, when the node holds a check-in) whose player is on no team of the tournament. Never for a hidden tournament, team sign-up or a tournament with individual rounds.

### Flex / playable role

`backend/shared/domain/roster.py`:

```
playable  ⇔  is_active  AND  a rank number was found (> 0)
```

Form flex mode: `optional` | `all_roles` | `forced`. Unreadable form → `optional`.

A game with one rated role (Deadlock, VALORANT) is normalized like `forced` on every write path: the role set is always that role,
primary; a write naming no role keeps the stored row (and its rank); a new registration without a `roles` answer gets
it; a public sign-up's absent `roles` answer is that role (`_common.only_role_answer`) — its form shows no role step.

`RolesParams.max_roles` (optional, ≥ 1) caps how many roles one `roles` answer may name: more is refused (`roles.too_many_roles`, counted on the normalised answer, after the `all_roles` / `forced` backfill). An Individual Swiss tournament sets it to 1; do not combine it with `all_roles` / `forced`.

Rank resolution (`pick_rank`, first non-null layer wins):

- Tournament: `registration → workspace → ow`
- Mix: `author → workspace → ow`

Absence of a row is inheritance. A stored `0` would break fall-through, so writes delete rather than zero.

### Admission

Two requirements, fixed order (`backend/tournament-service/src/services/admission/registry.py`):

1. **Open profile** — always `check_in`. There is no stage column (YAGNI until an organizer asks). A tag blocks when its profile is closed or not found; an open profile without a competitive rank (collection status `private`, career visible) is open.
2. **Subscription** — stage from the form; garbage/NULL defaults to `check_in` (a typo must not start refusing sign-ups).

`registration` implies `check_in`. After check-in, blockers become `overridden` (the gate is behind); `ready` stays a separate completeness flag.

Subscription:

- The **rule** lives on the workspace, not the tournament.
- A toggle with no rule does not enforce.
- `mode=any` keeps a reason per failed provider.
- At sign-up a refusal is **softened** if a challenge code could still satisfy a provider.
- Scope `team`: a current team stamp covers the player and skips live resolve.
- Missing Discord/Twitch credentials → `unknown` → **fail open**.

### Captain-formed teams (pre-formation)

Distinct from `tournament.team` (the post-balancer/draft materialized roster).

Pending invites **reserve** offerable slots but **do not** block accept (accept looks at open, not unoffered).

Invite:

- Not a placeholder registration (must not inflate the public participant count).
- Two addresses: `target_auth_user_id` and/or a shareable token (only sha256 stored).
- Consume is one `UPDATE … WHERE pending AND not expired RETURNING`. Double-redeem is impossible.
- An existing solo registration is **attached** to the team; the submitted form body is ignored.
- Accept rate-limit fails open (token entropy is the real defence).

Occupancy (`RosterOccupancy`): `is_complete` is starter slots only; substitutes are a separate `max_substitutes` budget.

Eligibility (starters only): min/max rank and max spread (unrated fails min/max, not spread); unique identity keys vs the rest of the tournament; Discord guild membership.

Export into `tournament.team` skips waitlisted / incomplete / empty and records `skipped` with a code — never silent drop.

---

## 5. Roster shape

`backend/shared/domain/roster_shape.py`

Overwatch codes: `tank | damage | support | flex`. Built-in 5v5: `{tank: 1, damage: 2, support: 2}`.
Marvel Rivals offers 6v6 role queue (`role_queue_6v6`, exactly 2 Vanguards, 2 Duelists and 2 Strategists)
and open 6v6 (`open_6v6`, no role quotas). Both use the same per-player rank for all three roles.

A game without open slots (`DisciplineSpec.flex = False`: Deadlock, VALORANT) gives every open starter to its single rated role — Deadlock 6v6 is `{agent: 6}`, VALORANT 5v5 `{agent: 5}`; with several rated roles such a format is refused (`team_format_open_slots_without_flex`).

Team size **2–12**. A one-slot roster is forbidden (nothing to draft or balance). `draft_rounds = team_size - 1`.

Resolve: tournament override → workspace default → game preset. The client receives the already-resolved shape; it does not recompute `team_size` / `draft_rounds` except as a preview of an unconfirmed editor total.

Locks: cannot change the workspace default while an inheriting tournament uses it and a draft/formation is in flight. Cannot change the shape while a draft session is active. A draft formation node's `mode` and `draft_format` are locked by an unfinished draft session of that node (409 `draft_session_active` from `apply_changes`).

---

## 6. Team formation

How teams form is the flow's: a formation node's `config.mode` is `balancer | draft | registered | manual`, a registration node's `config.intake` is `solo | team`. A draft node's format rule lives in `config.draft_format`. The tournament row carries neither (`flowP7_01_drop_team_formation`). Captain-registered teams are a separate export path into `tournament.team`.

### Balancer

Shared prep (`backend/balancer-service/src/domain/balancer/runtime.py`):

- Drop unplayable players.
- Every mask role needs ≥ 1 capable player.
- `num_teams = floor(pool / team_size)`, then the backend cap.
- Overflow: `must_play` always kept (error if they exceed slots); optional players trimmed by `rotation_priority`, then input (uuid) order — skipping a player the remaining seats' roles cannot take, so a pool that can fill the teams is never refused for whoever sorts last (`mix_lobby_split.seated_set`, shared with the lobby split and the mix draft).
- Captains pinned; roles assigned by backtracking that never evicts a captain.

**Tournament balancer** (Rust NSGA-II, N teams): MMR gap (tax-bracket rates 1/3/8/18/40), per-role line gap (1/3/8/20) and line std weighted by `role_settings` (default: tank only), role `impact` in the effective team total, intra-std, discomfort, sub-role collisions (weight 24/pair), low-rank pairs (250/pair), role-line, pain. Hard `time_limit_ms` (default 600s). Discomfort: 0 flex, `pref×100`, 1000 playable-unpreferred, 5000 unplayable. Per-role weights are declared once in `AlgorithmConfig.role_settings`; the engine receives them per role and knows no role names.

**Mix balancer** (Rust exhaustive search, exactly 2 teams): comfort/fairness tilt, per-role `mix_weight` from the host's preferences; optional `balance_limit` (unset by the service); each unordered seating enumerated once.

Captains: top N by `(-max_rating, uuid)`.

### Live draft

Session: `setup → ready → live ⇄ paused → completed | cancelled`.

A session is created, seeded and started only for a formation node whose `config.mode` is `draft` (409 `tournament_not_draft_formation`; a superuser's start does not bypass it). Its format comes from the node's `config.draft_format` at creation. Its settings (pick time, overtime, autopick strategy, override flag) change only in `setup | ready`; once the draft starts a patch is 409 `draft_settings_locked`.

Formats: `snake | linear | custom`. Custom round rules: linear / reverse / weakest / strongest / `team_avg_asc` / `team_avg_desc`. Captain order: manual / weakest / strongest / random (Mulberry32, seed in settings).

Clock is **server-authoritative** (Redis lock, 10s TTL). Manual pick vs autopick is one conditional `UPDATE (on_clock AND version)`; the loser gets 409.

Autopick only from feasibility-safe `(player, role)`:

- Bipartite matching of remaining slots.
- A hypothetical pick is tested **before** apply so it cannot starve another team's slot.
- No safe choice → pause `role_shortage`, never force-pick.
- `team_avg_*` re-seats on round start and pauses with `order_recalculated`.

Strategies: `best_fit` (default), `best_available`, `role_need`. Fit is deliberately simpler than the balancer. Fit's role impact is per team: each role's weight is scaled by `1 − 0.5 × filled share` of that role's seats (own + flex), so a support-captain team prefers tank/damage over a somewhat higher-ranked support (`rules.team_fit_config`).

### Mix / custom game

`MixStatus`: draft / balanced / completed / cancelled. Participation: `must_play` / `pool` / `benched`.

**Lobbies.** A mix runs `lobby_count` lobbies (1..6, CHECK). Every per-match fact lives on
`mix.lobby` keyed `(custom_game_id, lobby_index)` (0..5): `balance_result_json`,
`balance_result_version`, `selected_variant_index`, `next_map_id`, `balanced_at`, `lobby_code`. The mix itself
carries none of them. Team names stay in `CustomGameTeamName` at the global index
`lobby_index * 2 + team` (A: 0-1, B: 2-3, …, F: 10-11). `lobby_code` is the in-game lobby's join code a host sets
(`PUT …/lobby-code`, trimmed, ≤ 64 chars, blank = none): public like the rest of the lobby, kept across matches (a
clone starts blank) and writable while the match is live (no `match_live`).

Lobby membership is **not stored**: a player's `current_lobby` is derived from the selected variant
of each lobby, `null` = waiting. Only the host's tie is stored — `custom_game_player.lobby_pin`
(422 unless `lobby_pin < lobby_count`). `set_lobby_count(n)` opens the lobbies missing below `n`
and, going down, drops every lobby row with `lobby_index >= n` together with the pins that named
them; pins to surviving lobbies and recorded matches stay.

`balance` takes `{scope: "lobby", lobby_index} | {scope: "all"}`. Scope `lobby` excludes players
seated in another lobby and players pinned to one, then runs the unchanged `run_mix_balance` path.
Scope `all` needs `lobby_count >= 2` (422 `single_lobby`), splits the pool into `lobby_count`
equally strong parts with `domain/mix_lobby_split.py` (422 `not_enough_players` / `too_many_pinned`
/ `too_many_must_play` — more `must_play` than all lobbies have seats — / `roles_infeasible`) and
solves each lobby. Whoever a balance leaves without a seat keeps their participation and waits, in a one-lobby mix
too: the next balance seats whoever has sat out longest first (`rotation_priority`). `set_variant_index` refuses a
variant that would seat somebody another lobby already seated: 409 `seat_conflict`.

A lobby's match has a lifecycle (spec §5): **Start match** (`start_match`) opens an encounter of the lobby's shown lineup
(captains in `encounter.team_member.is_captain`, both participations marked ready, one `awaiting_result` game on its
`next_map_id`) and sets `mix.lobby.live_encounter_id` (409 `match_live` when one is already live). With the mix's
`hero_ban_preset` set (spec §8) it seats the ban opener in slot 1 (`domain/mix_opener.ban_opener`: the loser of the
lobby's last round when the same two teams meet again, else the lower average rating; `flip_opener` swaps it), freezes
the preset into `mix.lobby.live_ban_preset` and, through the outbox, asks tournament-service to open the hero room on it
(`PickBanRoomOpenRequestedEvent`). **Record** (`record_outcome`, 409 `no_live_match` without a live match) completes it
with `apply_result(source=host)`, stamps `mix.round.lobby_index`, writes a `mix.round_member` row per seat of the
encounter's roster and a busy one per member seated in another lobby's selected variant or away (a seat wins over busy),
then clears the pointer, the frozen preset and the next map; **Cancel** (`cancel_match`) deletes the encounter and
clears the pointer and the frozen preset. Close and cancelling a mix cancel every live match. Host writes of one mix run
one at a time:
`_writable` locks the mix row (`SELECT … FOR UPDATE`) and the lobbies are re-read after the lock. While live, swap /
variant / next map / captain / balance of that lobby (or `scope="all"` while any lobby is live) and dropping the lobby
answer 409 `match_live`; balance refuses before it reads the pool (never `empty_lineup`), and `set_next_map` checks the
map first (404 for one the game does not have). The lobby state (`idle` / `ready` / `pregame` / `live`) is derived
(`lobby_state`), never stored: `pregame` while `live_ban_preset` is set and the encounter's hero room is missing or
neither completed nor cancelled.

Rounds read in recording order (`encounter.confirmed_at`, then id): the history, undo, rotation, the ranker replay and
the leaderboard form. `encounter.created_at` is the start: the stats' `played_at`, the leaderboard's period window and
the list's `last_match_at`. `undo_match` rolls back the newest match **of that match's lobby** (`newest_id_for_lobby`),
not of the mix; a live match is no round, so undo ignores it.

Captains live in the lineup (`teams[t].captain_member_id`, `domain/mix_lobbies.with_captains`): the strongest seat by
the solver's rating, lower member id on a tie; kept while seated; re-derived for both teams when a swap involves a
captain; a fresh balance starts over. The detail read and Start captain a lineup stored without them, on a copy.
`set_captain` reassigns in the lobby's shown option (404 when it does not seat the player). `mix.player.away` removes a
player from every seated set (balance, split, rotation queue, rotation-hint application) without touching their
must-play mark, and records them busy in every round meanwhile. The player sets it through `self_away` (the role-edit
gate minus `self_role_edit`: `can_set_away` / `away_blocker`), a host through the player patch; it never clears itself.

Rank movement on `record_outcome` follows the **host's** `user_config.rating_mode`: `points` moves
both teams by `points_per_win` (decided matches only, frozen in `points_per_win_applied`); `ranker`
moves each seat by the mix ranker (draws included, never against the result, frozen per seat in
`mix.round_member.rank_delta_applied`) and the host's mixes balance on the effective rating. Either way
the workspace's hidden ratings (`member_hidden_rating`) advance. `undo_match` gives back what was
frozen, then rebuilds the hidden ratings from the remaining history. The hidden book is derived data:
saving a new `rating_min`/`rating_max`/`rating_avg`/`sigma_init` or the admin's rebuild replays it.

Rotation (`mix_rotation.py`): longest sit-out streak → shortest played streak → fewest games → input
order. `must_play` always seated. No history, or the whole pool fits → all `NEUTRAL` (do not invent
fairness). **A round in which the member is `busy` is skipped entirely** — they were playing in another lobby, or away,
which is neither "played" nor "sat out". An empty busy set reproduces the one-lobby behaviour exactly, so no backfill
was needed.

Self-signup (`custom_game.self_signup` = `closed` | `pool` | `benched`, `self_role_edit`): one policy,
`mix_self_service.mix_self_policy`, gates Discord and the board alike. Check order is the reason order —
`mix_closed` → `discord_not_linked` → `<provider>_not_linked` → `player_not_linked` → `self_join_denied` →
`already_joined`/`not_on_roster` → `signup_closed` → `roster_full` → `role_edit_off`. `account_links.required_link_providers`
requires Discord plus the game's identity provider only if it supports OAuth (Battle.net for Overwatch, Riot for LoL
and VALORANT, Steam for Deadlock). **Marvel Rivals requires Discord only**: a self-declared UID is not an OAuth link.
`missing_account_links` checks those links; capability `custom_game.self_join` is
allow-by-default, an admin cuts one account with a deny. `already_joined` is not an error: `self_join` is
idempotent and a host's bench decision survives a second press. `can_leave` ignores every link. A signup is an
ordinary `custom_game_player` row — no separate application table. A player writes `roles` and `is_flex` only;
ranks stay the host's book, participation the host's decision, and an edit applies from the next balance
(`balance_result_json` is a snapshot).
`is_flex = true` in a game without Full flex (`DisciplineSpec.flex = False`: Deadlock, VALORANT) is a 422 `full_flex_unsupported`
from the host and the player alike; `false` is accepted.

Caps: 6 lobbies (`MAX_LOBBIES`), 8 teams, 16 co-hosts, 100 roster rows for a self-signup (`roster_full`). Host role required (`custom_game.*`).

---

## 7. Stages, brackets, standings

`StageType`: `round_robin` | `single_elimination` | `double_elimination` | `swiss` | `individual_swiss`.

Stage lifecycle: `DRAFT` (no encounters) → `PREVIEW` (encounters exist, not published) → `LIVE` (published/active) → `DONE`.

Generation (`backend/shared/domain/bracket/engine.py`):

- Round-robin: circle method, BYE skipped, **no** advancement edges.
- SE/DE: skeleton + `EncounterLink` (the team in position *k* of the source encounter fills a numbered slot of the target). The bracket **is** those edges, not an implied tree.
- DE: optional lower-bracket seeds (group runners-up). Grand Final Reset is **lazy**: only if the LB champion wins the GF.
- Swiss: Monrad, sort `(points, buchholz)`. Rematch-free first; rematch only if the alternative is idle teams. Bye not to a team that already had one. Unpairable field → error.
- Swiss thresholds (`swiss_qualify_wins` / `swiss_eliminate_losses`, `SwissThresholds`): a team with that many wins (byes count) / losses is decided and paired no more; fewer than two undecided → no round, scope complete before `max_rounds`; a threshold disables the full-circle round-robin shortcut. A match that can decide a team takes `best_of_swiss_qualify` / `best_of_swiss_eliminate` (the larger when both) over the round's best-of; the best-of backfill replays each round's records to agree.
- Individual Swiss: see [Individual Swiss](#individual-swiss) below.

**Advancement** (`advance_after_result`): reads the final positions the result writer materialised on the participations and fills only empty seats; a position two teams share (a draw) blocks and nobody advances out of it until an admin breaks the tie. A changed result is reopen → `reset_downstream` (retires the seats it filled and cancels the games they had not played, recursively) → write the new result → advance.

**Standings** count only **closed** rounds (no playable encounter in that scope still open — otherwise FORM runs ahead of W·D·L):

Scoring: the stage's `win_points` / `draw_points` / `loss_points`; a `NULL` member is the default 1 / 0.5 / 0. Swiss bye uses `swiss_bye_points` (default = win).

Computed: W/D/L, points, score differential, Buchholz + median Buchholz, head-to-head inside a points bucket, `tie_group`, manual positions.

Elimination positions are counted from the bottom: the losers of a closed round share the best place below every team still alive (a beaten semi-finalist is 3rd while the final is unplayed, quarter-final losers 5th), and a team still alive has position 0 until it is eliminated or the final settles 1st/2nd. A third-place match -- an upper-round encounter every `encounter_link` into which carries a losing place, e.g. Challonge's "hold third place match" -- is never the final even when it shares the final's round: once completed its winner is 3rd and its loser 4th. Pins apply on top: an unpinned eliminated team keeps that place unless a pin displaces it.

Jobs: `tournament_bracket_jobs` / `tournament_standings_jobs`, prefetch 4, isolated from the RPC channel.

### Individual Swiss

`individual_swiss` ranks **players**, not teams, and re-deals them into new teams every round, then qualifies a few per role for a captain draft and a playoff on an ordinary stage type. Flow: registration (one role each) → check-in → organizer trims the pool by hand (the existing `balancer_status` exclusion) → LIVE: this stage → qualification lock (LIVE → DRAFT) → captain draft (the formation node's format) → LIVE: playoff (`single_elimination` / `double_elimination` / `round_robin`, seeded by `seed_teams` mode `captain_rank`) → finished. Code: `tournament-service/src/domain/individual_swiss/` (pure rules) and `src/services/individual_swiss/` (`rounds`, `standings`, `reads`, `pins`, `qualification`).

Stage config: `max_rounds` (default 5), best-of (any), `pairing_mode` `score` | `balance` (default `score`), `playoff_team_count` `K` (default 4, ≥ 1). The two new fields exist only on this type: create/update fills the defaults for it and forces them `NULL` on every other type; an explicit `null` on an update restores the defaults. Points are the stage's `win_points` / `draw_points` / `loss_points` for the series (preset `wins`).

**Start** (`IndividualSwissRoundsService.start`, reached by the stage node's `ready → live` move; a stage that already has encounters is 409). The pool is the tournament's roster still in the balancer pool; the roster shape is the tournament's (`tournament_slot_shape`; first target Overwatch 1 tank / 2 damage / 2 support). Nothing is written until all of these hold; the system never trims the pool itself. Each refusal is 409 `{code, message}`:

- `member_required` — a registration has no workspace member;
- `one_role_required` — a player does not have exactly one playable (ranked) role (no flex);
- `member_registered_twice` — one workspace member is registered twice;
- `role_outside_shape` / `role_count_mismatch` — a role is not in the shape, or a role's head-count is not `T × shape[role]`;
- `odd_team_count` / `too_few_players` — `T`, the teams per round, is odd or zero (a single team is odd);
- `playoff_too_large` — `K` is greater than `T`.

Start then replaces the stage's `PlayerStanding` rows with the **frozen pool** (display name, role and rank as of now; pins survive), runs the first standings recalculation (positions, cut line and captains exist before any result) and generates round 1.

**Pairing** (`domain/individual_swiss/pairing.py`; `n_role = 2 × shape[role]`):

- `score`: every role is ordered by the personal table separately; lobby *i* takes that role's players at places `(i−1)·n_role + 1 … i·n_role`, so a lobby holds players of equal standing from every role, and `split_two` divides it into two teams. Round 1 has no points, so the order falls back to rank.
- `balance`: balancer-service forms the round's `T` teams (`rpc.balancer.round_teams`, internal: the tournament engine with the `HIGH_QUALITY` preset, 30 s solver stop), `teams_from_ids` checks they cover the whole pool in the team shape, and `pair_closest` sorts them by rank total and pairs neighbours. An unanswered or failed call refuses the round (`balancer_unavailable` / `balancer_failed` / `balancer_invalid_result`). A later round's job retries an unanswered call up to 3 times; after that, or on a refusal, the job is `failed` and the next standings recalculation queues a new one.
- `split_two` takes the split of a lobby with the smallest rank-sum gap, ties picked by the rng; it enumerates combinations per role, so it is exponential in one role's lobby size (fine for the first-target shape).
- The rng is `random.Random(f"{stage_id}:{round}")` (`score` only): a given stage and round always reproduce the same teams. The balancer seeds itself from its input, so `balance` is reproducible too.
- Repeat teammates and opponents are allowed; there is no history penalty (known gap).

**Rounds** are generated by a job of their own, queued by the standings job in the commit of the table they are made from (`standings` kind, operation `generate_individual_swiss_round`, one active per stage), so the table never waits for the solver. Round `r + 1` is due when every encounter of round `r` is `COMPLETED` and `r < max_rounds`. The job reads the pool, asks the solver with no transaction open, then locks the tournament and the stage and reads the same inputs again: unchanged, it writes the round (published at once, like the team Swiss); changed by a correction, it starts over; no longer due, it writes nothing. A correction that arrives during the write waits for it. While a committed correction still waits for its recalculation the job ends as `superseded`, and that recalculation queues the round again. A round is **never re-paired**: correcting a result recomputes the table and leaves the existing rounds as they are. The stage is complete when the round `max_rounds` is closed.

**Round teams** are rosterless seats: `encounter.team.team_id = NULL`; roster, role and captain are in the `encounter.team_member` snapshot (role in `team_member_role`); the seat is named "Команда <captain>"; the **round captain** is the highest-ranked member (ties by member id). Encounters are written through the same repositories as the bracket skeleton, with a `bracket_encounter` each; the hub's `swiss` tab covers the type.

**Personal table** (`tournament.player_standing`; `compute_totals`, `order_role`). Built from the stage's `COMPLETED` encounters, over the active seats and active snapshot members that are in the frozen pool (an outside substitute is ignored; mid-round substitutions are not modelled):

- *Points*: the series win / draw / loss points. A draw is a shared first place; a seat with no placement is ranked by score.
- *Map differential*: maps won − maps lost (the seat scores of the series).
- *Buchholz*: for each match the player played, the mean of the **final** points (whole-stage totals, a second pass) of the opponent seat's players; summed over the player's matches. A seat with no members adds nothing.
- Order **inside each role**, never across roles: points ↓ → map differential ↓ → Buchholz ↓ → rank ↓ → member id. `position` is 1-based in the role.
- **Pins** (`tournament.player_standing_pin`, one per stage and member, `position ≥ 1`) override the order: a pinned member takes its position in the role; a clash (duplicate, or past the end) takes the next free slot after it, else the last free slot before it. Set by `PUT /api/v1/admin/tournaments/{tournament_id}/stages/{stage_id}/player-standing-pins` (replaces all pins; permission `standing.update`; 422 `not_individual_swiss`, `no_player_table`, `pin_duplicate_player`, `pin_unknown_player`, `pin_position_out_of_range` — past the role's size —, `pin_duplicate_position` per role; 409 `qualification_locked` once the tournament is `DRAFT` or later), which schedules a standings recalculation. A recalculation rewrites only the changed attributes; a retroactive result change flows through it.

**Qualification** (`qualify`, `pick_captains`): the cut is per role — the first `K × shape[role]` places of each role are `is_qualified`, so the qualifiers are exactly `K` teams' worth by role. The **captains** are the `K` qualifiers with the highest `rank` across all roles (ties by member id), flagged `is_captain`. The cut line and captains exist from the start and follow every recalculation and pin.

**Qualification lock** (`POST /api/v1/admin/tournaments/{tournament_id}/stages/{stage_id}/lock-qualification`, `qualification_service.lock`; permissions `stage.update` **and** `tournament.update`; audit `stage.lock_qualification`). Refused with 409: `not_individual_swiss`, `qualification_not_live` (the stage's flow node is not `live`, or the stage is already locked — also what a second lock after a success gets), `stage_not_completed`, `no_qualifiers`. Otherwise, with the tournament row locked `FOR UPDATE` (two organizers locking at once serialize), the personal table is recalculated, `qualification_locked_at` is stamped and the stage node moves `live → completed` (`flow_node_service.transition`), in **one commit**; the tournament status follows the nodes and the balancer pool is untouched — who plays on is the downstream filter's business. The Swiss pool itself is the stage node's input (`roster_engine.for_node_input`). The answer lists the qualifiers (role order, position) and the captains (rank ↓). After the lock the qualifier list is frozen, which is why pins are refused (node `completed` or the marker set). The draft is the ordinary live draft (§6) in the formation node's `draft_format` (snake, linear or custom): a player's role is fixed to their one role (the existing `illegal_role` check, `resolve_pick_slot`; a captain fills a slot of their own role) and the organizer sets the captain order (`weakest` lets the weakest captain pick first). The playoff stage is seeded by `seed_teams` mode `captain_rank` (the captain's own rank, highest first, no rank last, ties by team id; the mode belongs to `seed_teams` only and is not a `Stage.seed_ranking` value).

**Reads.** `GET /api/v1/tournaments/{id}/player-standings` (public; ordered by stage, role in roster-shape order, position; `map_diff` derived) and `GET /api/v1/tournaments/{id}/stages/{stage_id}/individual-rounds` (public; lobbies, rosters with roles, captains, score; 404 for another stage type or tournament). Both are `@versioned` by the tournament's standings generation; the gateway response cache is not enabled for them.

**Isolation from ratings.** The stage writes no player rank and no hidden rating (`member_hidden_rating` moves only in a mix with `rating_mode = ranker`).

**Known gaps.** No teammate / opponent history penalty in pairing; round teams get no direct messages (`lifecycle_notifier.on_encounters_changed` skips seats with `team_id IS NULL`); the lock is two commits, not one transaction; `max_roles = 1` is not guarded against the `all_roles` / `forced` flex modes.

### Podium predictions

`tournament-service/src/services/prediction.py`. Any signed-in account names the top `min(3, teams)` teams.

- **Teams**: the output of the formation completed last (its own teams plus the tournament-wide ones); every team when there is no formation. A pick of a team that is no longer one of them counts nowhere.
- **State**: `unavailable` (fewer than two teams, a scrim container, a formation not completed, a final table of players, archived with no predictions) → `open` → `closed` once a match of these teams has started → `finished` when the tournament is finished and has final places.
- **Started**: a pick-ban session with `started_at`, every seat ready (one captain is not enough), `encounter.started_at`, `COMPLETED`, or any `result_audit` row (it outlives a cancelled result). `scheduled_at` is not read.
- **Save**: an advisory lock per account and tournament, then the account row (the order an account merge uses), then one check and the write in the same transaction. No match, tournament or node row is locked: a save never holds up a result. 409 `predictions_closed`, 422 `invalid_prediction`.
- **Second prediction** (`prediction.round` = 2): separate from the first and open between the group and the playoff, on the playoff's teams. The playoff is the elimination stage or stages a Swiss or a round robin feeds, directly or through filters, splits and the like (`_first_playoff`); a later elimination stage is not part of it. `expected` (the first is closed, the playoff has not started) → `open` once its teams are known → `closed` at the first started match of these stages → `finished`. The teams are known when the nodes wired to the playoff are final (the group is over, no tie at the cut), even while the stage is a `draft`: they are the results wired to it, and its seats from `ready` on, as many as its bracket has first seats (as the wires send, before it is generated). A changed rule or seat changes the choices; a pick whose team left counts nowhere and the person may save again. With nothing wired to it, the playoff is the first elimination stage after the group in the stages' order: open once the group is over, the stage has left `draft` and as many teams are seated as its generated bracket has first seats; not at all when a seated team did not play in the group. Wired or not, there is no second prediction, before or after the first match, while a group team waits in another elimination stage after the group (a play-in, or a second bracket seated by hand). `_playoff` is the one answer to all of it: the choices, the shares, both tables and the settled points read the same teams. It is null while the first is open, without a group before the playoff, and once it is over with nobody's.
- **Points**: 5 / 3 / 2 for the exact place, 1 for a top-three team on another place; in the second prediction 2 / 1 / 1 and 0. A person's points are the sum of both, a champion named in both counts once. From `min(participant_result.placement)` of the team; a shared place is both teams'. Counted on read, so a correction moves the tables. Equal points share a rank.
- **Shown**: shares only after one's own prediction while `open`; other people's picks once `closed`. Each prediction by its own state. The community table sums finished tournaments that are not hidden.
- **Notifications**: `predictions.opened` (channel post, at most one per tournament) when the last formation completes, and once more (`playoff`, its own key) when the second prediction opens: checked in the transaction of every standings job, completed or seated stage, saved flow graph, seat and generated bracket, and never failing it; `predictions.settled` (bell only) when the final places are written, its numbers as of that moment. `tournament.finished` (channel post, one per tournament) goes out at the same write: the champion, the final's score, the series that turned the title odds when one did, and the MVP when at least 80% of the completed series have a log; silent for a hidden or muted tournament, one that ended more than 14 days ago, and one with more than one first place. While a standings recalculation is due, the post waits for that job.

---

## 8. Encounters, reports, pick-ban

Encounter status: `OPEN | PENDING | COMPLETED`. An encounter (`encounter.encounter`) seats `slot_count` participations (`encounter.team`, append-only; a replaced occupant is `active = false`). The official result is `result_status` (`none | pending_confirmation | confirmed | disputed`) with `result_source` `games | series_claim | admin | import`, and every change of it bumps `result_version` and writes one `encounter.result_audit` row. The result of one position is the **encounter game** (`encounter.game`, with one `game_team` row per participation): `state` `planned | awaiting_result | disputed | confirmed | cancelled`, `result_source` `captain_agreement | admin | admin_log`. The series score is wins over confirmed, non-cancelled games (the `wins` scoring preset). A `Match` is the parsed-log record of a played map and carries statistics, not the result.

**Who is a seat's captain.** `resolve_participant` (and `is_participant_captain` for FFA lobbies) answers from two sources. A seat with a source team — a team-backed tournament seat — is found through the team's live `Team.captain_id` only, so its member is always the captain. A seat with `team_id IS NULL` — a mix round or an Individual Swiss round team — is found through the roster snapshot (`encounter.team_member` → workspace member → player) and carries the snapshot's `is_captain`; for a tournament encounter a snapshot miss falls through to the `Team.captain_id` path, for a mix it does not. The same snapshot captain files the game claims and the series report, reads the chat, takes part in map veto and hero pick-ban, and is paged on a per-game dispute (mix behaviour unchanged); a series-level dispute pages staff only, as before. Disputes are resolved by an admin.

**In play** (`is_live`, the `live` filter and counts; `encounter/live.py`): not `COMPLETED`, and one of: `started_at` without `ended_at`; `PENDING` with a reported game position; `PENDING` past `scheduled_at` without `ended_at`; or a pre-game room that began (every seat ready, or the first pick-ban session) at most 3 hours ago, without `ended_at`. A live encounter always carries its `games`.

Two report layers, plus log evidence:

1. **Per-game** (`encounter.game_claim` + `game_claim_result`) — one participation's claim about one game, at most one claim per `(game, participation)`. Two matching claims confirm the game with `result_source=captain_agreement` and drive the next ban opener; conflicting claims → `disputed`: the captains are notified at once, the organizers by the reminders tick if it is still disputed two minutes later (`dispute_review.page_organizers`; a wrong re-claim does not move the deadline). A claim against a confirmed game is rejected (`result_locked`); changing it is the admin correction command, which requires a reason. A correction that changes who takes the steps of the next pick-ban round (its opener, or a step of the previous map's winner or loser) rebuilds that round, and is refused with 409 `dependent_round_started` once the round is in use.
2. **Series** (`encounter.team_report` + `team_report_result`) — after the series. A participation may re-file until the result is confirmed; once every live participation has reported and the reports agree the result becomes `series_claim` and advancement runs, reports that differ give `disputed`, and the organizers are notified after the same two minutes. After `confirmed` (by the games — a pick-ban series confirms on its last map —, an agreement or an admin) a report is still accepted as evidence: it must state the confirmed score (else 409 `result_locked`), is not checked against the games, never re-derives the result, opens no game position, and only re-averages the encounter's `closeness`. Only an admin changes a confirmed result. Disabled form fields are dropped, not 422.
3. **Ingest evidence** (`match.ingested`, `tournament-service/src/services/encounter/log_evidence.py`) — stats observes, the match layer decides, one durable `match_ingested` room-journal receipt per decision (source `stats-service`; `outcome` ∈ `accepted | logs_disabled | owner_policy_refused | result_locked | stale_basis | result_incomplete | applied_roster_only`). Only a tournament with `logs_official = true` (default false, set by `tournament.update`, never by a Challonge import) may take it, and only for an unaccepted, uncancelled game of an undecided encounter whose `result_version` still equals the evidence basis: the canonical placements become an `admin_log` game result (`GameResultIn(score=None, placement=…)`) through `record_result`, then the same recalculation/pick-ban signals as an admin correction. Admin, captain, import and confirmed results are never overwritten (`result_locked`), and a later or lower revision never replaces the first accepted one (changing it stays the organizer's reopen/correct action). Missing placements or mandatory organizer columns journal `result_incomplete`; stats stays done. Extra participants the roster lacks join their team as encounter substitutes (existing member/team mappings are idempotent, a registered substitute of the team counts as its player whatever other team they are also on, a member rostered on other teams only or a removed/foreign member refuses the evidence; no rank or replaced player is guessed). Mix rounds (host/co-host authority) and scrim containers (specified policy: claims of both sides, result optional) never accept log-driven results or additions. Duplicate/out-of-order delivery is decided from the full scoped journal (JSON `game_id`/`evidence_id`), not the UI history window, and writes nothing.
   The game's map and mode, where both sides know one, must also still equal the observation's (checked under the game lock, else `stale_basis` with reason `game_map_changed`); a game with no map or mode yet takes the observation's with the accepted result.
   The one exception is an operator's bind with `replaced_map_id`, accepted only for a confirmed game: the event then names the map and mode the game had (`replaced_map_id`, `replaced_mode_id`), and a game that still names them takes the observation's. Such an event never decides a result, even in a game reopened since the bind (`result_locked`, reason `map_replacement`). Its scores, result source and `result_version` stay; the receipt keeps `replaced_map_id` and `map_id`. A game given another map meanwhile is left alone.

A preview bracket rejects gameplay writes (409), including readiness, map choices and results. Organizers with `match.update` may swap team slots before publication; swaps still require open, unsettled encounters in the same stage.

Parsed-match reads use `stats.match` bound to an encounter game. Overwatch match cards use that game's historical participant slots 1/2 (including retired participations), integer observed `score` facts, and the game's real `position` as `map_index`; official game results are never substituted. Match `source` and `code` no longer exist in public/admin responses or search/sort. Admin match updates accept only observed scores, duration and the already-bound map: removed/unknown fields return 422, and a different map returns 409 `stats_match_map_binding_conflict`. A different game/team binding requires the ingestion binding workflow.

**Match mode.** A match's mode is its own (`stats.match.mode_entity_id`, `encounter.game.mode_id`), never read from the map's catalog parent: one map can host several modes (Deadlock's Midtown). A document without `mode` takes the map's parent; a given mode must equal it when the map has one (422 `mode_map_mismatch`). Opening a game with a map, the pick-ban sync, a map selection and a mix round set the game's mode to the map's parent when that parent is a mode; a parentless map keeps the game's mode only while the map is unchanged. A hinted document may bind to a game with no map yet; an unhinted one needs an equal map. When the same teams met twice on one map, only time evidence picks the game (`stats-service/src/domain/log_timing.py`), and only if most of each team in the log is that game's own; else the log waits for an administrator. Without an encounter or game hint, a game whose result no UTC offset can put after the log's end and within 48 hours of it is refused too, even the only fitting one. Statistics, map filters, map-coverage achievements and Push/Clash detection read the match's mode.

Admin match duration, display filename and source-team pointers can be null. `log_record: null` / `unlinked_only` mean no raw log is available; an internal object key is not reconstructed from the display filename. Player-stat counts exclude team-score facts, and kill/timeline arrays retain event multiplicity and chronological order. Score/duration edits and tournament/encounter/stage cascades stage narrow native-state evidence before their existing commit and retain the existing cache/outbox behavior.

A **scrim** uses per-map reports to run the series engine; standings are not recalculated.

### Pick-ban

Kinds: `map` | `hero`. Config cascade: tournament → stage → round. An empty pool is a rules **template**: it opens no session, and the cascade passes it for a wider row with a pool. A row with no phases and no pool is **closed**: nothing is picked there on purpose, the cascade stops at it, the room reads `not_configured` and logs are not restricted (`shared/domain/pick_ban_config.py`: `closes`, `ends_cascade`, `pick_config`).

Modes: `pool` | `slots` (each slot ≥ 2 candidates before its room opens) | `progressive` (map kind only, one shared pool played a map at a time).

The organizer's page saves a tournament's whole rule set at once (`PUT /api/v1/admin/tournaments/{id}/pick-ban-rules`): rows not in the body are deleted, an unfinished pool is accepted, a `revision` that is no longer current is a 409 `pick_ban_rules_changed`. An open session keeps the rules and the pool it was opened with. The map and the hero session open separately, so a hero session opened after a save takes the new rules. The exception is hero rules that limit a map of this series (`Phase.playable`): that session is created with the map session, without a round, so a save during the map veto does not change them.

Whether a round's room would open, and whether its series can run out of maps, is decided by playing the rules in memory (`pick_ban_trial.plan_problems`). The page's preview and the readiness checklist (`pregame_configured`, `pregame_rounds_blocked`) share it; the checklist looks only at generated duel rounds with an unfinished match.

A map pool of a game that declares the `mode` kind may also name catalog modes, in the shared pool only (never slots or reserves): an ingested match of another mode is refused (`mode_not_in_pool`), maps are checked against the map items alone, and the room vetoes the map items only. A decided encounter (confirmed, or a series claim/admin/import/host result) skips the pool check on ingest: a log there only adds statistics.

Steps: `ban|pick|protect` × `first|second` plus `decider`. The `bracket` generator builds a flat map veto from the series length and the pool size (`build_sequence_for_best_of`); hero rules always list their steps. Presets marked `mix_only` are refused in a tournament.

A session opens only when both sides are ready, the encounter is live, and (for hero round N) map N is settled. Progressive rounds: round 2 cannot ban before map 1 is played.

Cross-round memory is a rules condition, not a ledger table: a phase's `pool_filter` and a step's `eligible` read `banned_by` / `picked_by` leaves over `series`, `round` or `previous_round`. `group_banned_by` / `group_picked_by` ask the same about the item's group: a hero's class, a map's mode. The legacy `no_repeat_scope` (`none` / `encounter` / `encounter_same_side`) compiles to a `banned_by` filter.

A hero phase may name `playable`, the only heroes its maps are played with; without steps nobody bans on those maps. It is shown in the room before readiness, during the map veto and until the map is played, and stays on the map's record. The organizer's form sets it for map 1, for every series or from a series length up; an own order sets it for any map. Where the captains do ban on such a map, they choose among the heroes both lists name, or among all of `playable` when the pool names none of them. Logs are not checked against it.

Role uniqueness for heroes (the legacy `unique_attribute_per_side_per_round = "role"`) compiles to a `max_per_group` constraint.

First pick: `higher_seed`. First-ban rotation includes `result_loser_choice` (previous map winner).

Undo requires both captains. Admins can override.

**Hero-ban targets of a rosterless seat.** A hero ban's `target_player_id` is a `tournament.player` id for a team-backed seat. A seat with `team_id IS NULL` (an Individual Swiss round team) has no such row, so the room's targets are built from its `encounter.team_member` snapshot (`RosterlessTarget`: name, rank, substitute flag, role) and `target_player_id` is the snapshot row's `encounter.team_member.id`. An encounter never mixes the two kinds of seat; the outcomes read echoes the ids as stored.


The pre-game room's organizer controls and history are hidden on entry. Authorized organizers
can show or hide them on the readiness, pick-ban, map-report and closing screens. While hidden,
the pool does not accept organizer-only selections; captain actions are unchanged. Visibility is
local to the open room, survives phase changes, and resets on reload or when opening another encounter.

---

## 9. Scrims

A hidden per-workspace container tournament. A room = one stage + two rosterless teams + one encounter, published immediately.

Creator takes slot 1. Slot 2 is claimed by token (the URL, not an invite). Cap of open rooms per user. Closing frees the slot; the room stays readable to participants.

The API returns the room as `teams[]` with slot numbers and `team_names`; the viewer's slot (`viewer_slot`) is server-authoritative (`Team.captain_id`).

---

## 10. Ranks and division grid

`member_rank` layers:

- `author_user_id IS NULL` = workspace canon (everyone sees it).
- Non-null = that account's private book, used only for **their** mixes. The two dictionaries are never merged.

Native snapshots (`rank.rank_snapshot`: Overwatch from OverFast, LoL Solo/Duo from the Riot API, Deadlock from deadlock-api, Marvel Rivals from RivalsTracker) are normalised onto the owner's grid of the same discipline. For Marvel Rivals the API `level` sets the tier; the score is clamped to its band (Eternity 5100–5599, One Above All 5600+). A profile with only last season's rank, unfinished placement matches or a hidden overview has no current rank; hiding the profile also retires the rank collected before.

Grids are versioned. Cosmetic tier edits apply in place; structural edits spawn a version and auto-map from used sources of the same discipline. Activation requires complete mappings and an enabled discipline. A tournament may pin `division_grid_version_id` only from its own discipline and workspace (or a system grid). Otherwise the owner resolves its discipline's workspace default, then its discipline's system default.

Workspace defaults are independently persisted per `(workspace_id, discipline)`: activating Overwatch cannot replace the LoL default. Public workspace reads expose `default_division_grid_versions` (explicit selections only) and `effective_division_grid_versions` (resolved public version/tier payloads, including same-discipline persisted system fallback); the workspace list's rows carry only the former, and the frontend reads the current workspace's grids from its own single-workspace read. Missing persisted versions are omitted; native ladders remain module-owned. These replace the former singular ID/payload wire fields; grid activation, not workspace create/update, changes assignments.

Overwatch (45 tiers), LoL (31 league-v4 tiers), Deadlock (66 tiers: 11 × 6 subranks), VALORANT (25 tiers: Iron 1 … Immortal 3, Radiant) and Marvel Rivals (23 tiers: Bronze III … One Above All) declare native ladders: a new grid of any of them is seeded with its ladder, and a tournament or mix (including a clone) without a grid of its own falls back to its own game's ladder, never another game's. VALORANT has no native rank reader: its ranks are entered by organizers. A game without a native ladder needs a tiered grid of its own; missing or empty runtime grids return 422 `division_grid_required`.

Legacy public player/hero statistics and workspace-wide achievements still query Overwatch data, so their grid and normalization target remain explicitly Overwatch even in a LoL-first workspace. Generic workspace rank entrypoints continue to use the first enabled discipline. Tournament player sheets, autofill previews, and pick/ban crests carry the owner's resolved grid through nested controls; the player sheet exposes no rank controls until that owner scope is available. Grid administration renders native ladder bars, native-rank columns, and native crest fallbacks only for Overwatch, never for a LoL grid with or without an activated version. Activation and version-mapping explanations apply to the selected game.

The player editor resolves an explicit tournament grid pin before opening, even without a workspace default for that game. It reuses the overview's embedded version, or the existing version read/cache key when only the pin ID is available; pending or failed pins never fall through to another grid. History previews retain their workspace-normalized target and original source-tournament labels/crests. Applying history converts the normalized rank through that workspace scale, then resolves the edited division in the owner's grid. Numeric entry keeps open-ended tiers unbounded on blur; wholly finite grids retain their real maximum.

A missing `rank_max` in an embedded tournament response means the same open-ended bound as explicit `null`. Rank saves retain the registration's rated role dimension instead of reconstructing every preference as an Overwatch `player_role`.

Portable exports use `division-grid/v2` with `discipline`. User-held `division-grid/v1` files still import as Overwatch, translating `ow_rank_min/max` to `native_rank_min/max`; malformed shapes and conflicting old/new bounds are rejected. Marketplace and portable imports require the target workspace to enable the grid's discipline.

---

## 11. Logs, impact, achievements

Ingest (upload / gateway base64 / Discord): strict UTF-8, no path traversal, S3 **before** the DB row.

Dedup: `(tournament_id, filename, content_hash)` — identical bytes skipped. Same filename pending/failed → reuse, `attempts=0`.

Mix logs: the upload takes `custom_game_id` + exactly one of `encounter_id` / `lobby_index` instead of `tournament_id` (lobby → its live match, else its newest recorded one; neither → 422 `no_mix_match`). Gate: mix host / co-host / superuser **or** workspace `log.create`; the mix's status is not checked. Job `hint_tournament_id = NULL`, S3 `logs/mix/{custom_game_id}/{hash}`. A re-upload of the same bytes to the same mix re-points a job left without a `stats.match` (DONE after a mix Undo/Cancel cascaded the match away, FAILED, AWAITING_LINK) and re-parses it; the same bytes under another mix (or across tournament ↔ mix) → 409 `stats_upload_scope_conflict`. Mix stats are read only inside the mix (public `GET /matches/{id}`, history row `stats_match_id`/`log_state`); every other stats reader — profile, compare, encounter history, achievements, hero/map stats, `mv_entity_global_stats` (`mixstatsmv01`) — requires `encounter.tournament_id IS NOT NULL`.

Impact `impact_v3` (pure, `shared/disciplines/overwatch/impact.py`; design `docs/superpowers/specs/2026-10-31-mvp-impact-v2-design.md`):

- A fight starts on round change or a gap > 15s; FirstPick / FirstDeath from fight boundaries, counted on the killer's (victim's) hero.
- `FightSwing` (decisive kills): each kill gives the killer, and costs the victim, 0.305 / 0.15 / 0.036 / 0.009 at a lead of 0 / 1 / 2 / 3+ kills in that fight; behind mirrors ahead (−1 = 0.305, … −4 and below = 0.009). A self-kill or a death without a killer only costs the victim and still moves the lead.
- Scored per hero stint: winsorized z vs the hero's baseline (≥ 30 stints) else the role's, × per-role fitted weights, standardised per role.
- Quality = time-weighted stint mean, × `M/(M+3 min)` shrinkage × time share = `ImpactPoints`; `ImpactRank` = competition rank, scored players only (< 60 s or no hero class: no impact facts).
- `OverperformanceScore` = quality vs the expectation for the dominant role's rank quintile within the tournament/mix; the `overperformance_badge` fact marks the map's top one past the baseline p95.
- Per-feature `contrib_*` facts (map only) explain `ImpactPoints`; baselines are frozen per formula version (last 365 days, ≤ 5000 maps); recompute refuses unfitted weights.

Achievements: JSON condition tree (AND ∩, OR ∪, NOT complements the eligible universe at the inferred leaf grain). ~22 leaf types: stats, standings, bracket path (UB/LB, min LB wins, lost-in-round), MVP, newcomer, captain, revenge, streaks, OTP, teammate recurrence, …

Overwatch conditions read workspace-scoped native `stats` facts, match/game context and events. Stat and event comparisons use catalog codes; observed map winners come from participant score facts, while comeback order follows game position. Event actor/target members are converted explicitly to global player evaluation keys; identical events retain their multiplicity. Upload counts use actual ingest-job uploader, tournament hint and lifecycle state. Rule edits, imports and seeding derive native `depends_on` arrays from the tree (`stats.fact`, `stats.match`, `stats.event`, `stats.ingest_job`), never client arrays; `stats.fact` there is the name of a match's numeric observations, whichever tables hold them. Rule dependencies and evaluation/override match references are captured with transaction-bound evidence; mutations and cascades use bounded owner batches.

Time-weighted rate rankings reduce the observed rate × playtime products and playtime denominator in immutable `(match_id, workspace_member_id)` order. Workspace-wide and tournament-scoped queries therefore use the same arithmetic order rather than whichever join plan PostgreSQL chooses.

Effective set = evaluation ∪ grants − revokes (global / tournament / match precedence). Anchored on `workspace_member_id`.

Runner: `parse_complete` inline; `manual` / `rule_version_bump` on an unverified workspace is deferred. Each rule in a savepoint, and each rule's diff committed before the next rule is evaluated (the rule-row lock its write takes never outlives that rule); a lost DB connection aborts the rest of the run and marks it failed, keeping the rules already committed. Empty/disabled tree wipes results. Incomplete division-grid mapping → 409.

Automatic runs follow `Workspace.achievement_eval_mode` (Settings → General): `live` (default) every data change; `stage_end` a stage node `completed` or the tournament finished (every enabled rule over the tournament), and any change after the finish; `manual` only an admin's run, rule edits included.

---

## 12. Analytics

At most one pending/running job per workspace (partial unique → 409).

- **OpenSkill** Plackett-Luce: replay every encounter in time order, seeded from prior rating. Note: `get_matches_for_tournaments` historically returns **encounters**.
- **Points / Linear**: stable vs trend vs hybrid, confidence, log coverage. Persist only the target tournament's rows.
- **ML v2**: GBM residual, time-series split (validation = latest tournament), workspace hyperparameters. `train_ml` is superuser; `compute` is organizer.

Shift (`actual div − predicted`) feeds achievement `div_change` / `div_level`.

Match quality scores an encounter (competitiveness, predictability, skill balance) from series scores + the teams' strength before the tournament.

### Predicted place and title odds

Two different numbers, both built on a team's strength before the tournament (ranks and an Elo of past series).

- **Predicted place** (`analytics.standings_distribution`): a virtual double round robin, so it is about the team, not its draw. Rewritten until the first series is finished, then frozen. Until then `get_analytics` returns no `predicted_place` and `standings` no rows, except to who may update the tournament's analytics.
- **Title odds** (`analytics.tournament_odds`): the real bracket from its current state, 1000 times, after every confirmed series. Computed by `analytics-worker`; a series in progress counts as not played, a tie at the cut is a coin toss, and a team that left is still playing unless technical losses, a pinned last place or a new seat say otherwise.
- **Steps** (`analytics.tournament_odds_step`): the chances after every change of the confirmed results, written in the transaction of the odds row and only when that row was written and is `ready`, so an older or outdated run keeps none. A step holds the results it counts first (teams, scores, winner); results that landed before one run are one step. Chances that moved without a new result (a pin, a seat, a setting) get a step without results, so that no series is credited with them; the next such change replaces it, and a generation that moved nothing leaves nothing. A change that lands in the same run as a result, or before one while the odds are not `ready`, cannot be told apart from it. Once a counted result is corrected or taken back, the steps from the one that counted it first are deleted and one new step covers everything since; the steps in between do not come back (`shared/domain/title_odds.py`). The chances from before the start are the odds row's `start`, not a step.
- **Turning point** (`tournament-service/src/domain/odds.py`): among the steps with exactly one series, the one that raised its winner's chance the most; none when no winner's chance rose. Before and after are the series' own: a change of the bracket before the next series belongs to neither. The response and the `tournament.finished` post use the same read, and a post goes out without the sentence when that read fails.
- **Formats without odds**: FFA lobbies, aggregates, rankings of people, an individual Swiss while it is played (`unsupported`: no block). `waiting` until the next stage is wired or seated and every manual filter has its choice, and while a match holds a team its unplayed feeder has yet to send. `failed` when a simulated run does not give every team of a bracket one place and one team the title.
- **Shown** (`tournament-service/src/services/odds.py`): `hidden`, with no number, while either podium prediction is open, for everybody; `finished` with the final places and the chances from before the start, and no block with neither those nor a line of two points (odds that waited for the playoff teams until after the first result have only steps). The steps follow the same rule. The read compares them with the results of now and hides those a correction made wrong, also after the finish, when the worker no longer runs. A finished line is closed with the only champion at 1 and everybody else at 0; series no step counts belong to that last point. A tournament without a stored step has no line. Neither the gateway nor the browser keeps a copy, and the server render does not read them.
- **Known limits**: whoever looked just before the second prediction opened has seen odds one series old, and a page that is already open keeps them on screen until its next read answers: normally well under a second, longer on a slow connection, and for as long as a tab is offline. The frozen predicted place stays public through that window, and also while a new formation's teams are predicted after a played qualifier: the qualifier's first finished series has released it.

Feature extraction reads players' whole-match totals (`stats.match_line`, `entity_id IS NULL`) joined to `tournament.player` — a tournament-scoped roster, not `workspace_member`.

---

## 13. Streams, Discord, notifications

**Streams.** One Helix batch for all active tournaments. A partially rate-limited tournament is left untouched (TTL = 3× poll interval). Realtime fires only when the **set** of live channels changes, not viewer count. Hidden tournaments store state but emit nothing. Non-durable.

**Discord.** Only `.txt` / `.log` / `.json`. Already `done` → skip. Reactions ✅/⚠️/❌. Subscription resync from OAuth + workspace.

**Notifications.** Append-only, no FKs (must outlive the business rows). Audience `user | workspace | global` with CHECKs. `published_at` is distinct from `created_at` (scheduled announcements). Superuser does **not** bypass `user:{id}:notifications`. Platform-wide banners are superuser-only, not a workspace grant. With a `dedupe_key` a row is written once per kind, key and recipient (unique index), and only a written row is delivered. A bell-only kind (`registration.opened`, `recap.ready`, `predictions.settled`) gets no delivery event, only the realtime signal.

**Opened registration** (a registration node enters `open` and its window is really open; nothing about a hidden tournament). The community's channel gets one post per node. Personal rows, none for a hidden community:

- `registration.invite` (DM group `invites`, on by default, with a switch per community in `invite_workspaces`): accounts whose player in the last 365 days played in a visible tournament of this community that has started (a roster seat, or a place in an individual Swiss table) or in a recorded mix round of it; and, if this community is `verified` or `trusted`, every account that switched on `tournament_news` (off by default, one switch for all games and communities, needs no player). There, the community's own people who never played in it but switched it on get this instead of the bell-only row; in an unverified community they keep the bell-only row. `asked` in the payload marks an invitation to somebody who did not play there: its text does not say they did and its DM has no per-community mute button. Once per tournament, and not for a node whose bell-only row the account already has. Switching `tournament_news` on also switches the `invites` DMs on; switching it off stops the `asked` DMs still waiting.
- `registration.opened` (bell only), once per node: the community's members (not removed, not `observed_only`), whoever played a visible tournament or a mix of the same game in any community in the last 365 days (only if this community is `verified` or `trusted`), and the already invited when another node opens. Closing and reopening a node is news to nobody. Rows written before this were one per community (audience `workspace`) and still render.
- Neither goes to an inactive account, to somebody with a registration in this tournament, whatever its status, or to somebody denied `registration.self_register` globally or in this community.
- A community's staff sees who was invited, but not who got the bell or an `asked` invitation: those rows also name people of other communities.

**New community.** `workspace.created` (bell and DM group `platform`) goes to every active superuser except the creator. A community's staff does not see these rows.

**Duplicate profile.** `profile.duplicate` (bell and DM group `tournament`) goes to whoever just proved a BattleTag, by a Battle.net sign-in or link, once per other profile. It asks about a player that carries the tag unverified, has a started tournament anybody may see (a roster seat, or a place in an individual Swiss table) and never shared a tournament, hidden ones included, with the asker's own player. The answer "yes" re-checks all of that. It proves control of the asker's account only, and a merge moves sign-ins and roles, so a player with an account of its own gets `profile.merge_confirm` (same groups, once per pair and asking account) and has to say yes through the same endpoint; that needs the row, written for the account that still holds the asking player, and the same conditions, still true for it. Then, or at once for a player without an account, `profile.merge_requested` (bell and DM group `platform`) goes to every active superuser, once per pair and the accounts that agreed; `confirmed_by_both` says which case it is. The payload keeps those accounts, and the link names the notification (`request`), which proves nothing by itself: the merge preview and execute (`request_id`) take only the operator's own request, still in their inbox, about these two players and the accounts that hold them at that moment. A claimed, unlinked or re-linked profile needs a new approval. "No" only marks the row read. Nothing is merged automatically: a superuser opens the merge from the row and confirms it by hand.

**Reminders** (tick, every minute). `tournament.tomorrow` from 19:00 community time on the evening before the start date (a UTC calendar day), until midnight, to approved registrations. `check_in.closing` 30 minutes before the check-in ends, or half of the window if that is less, to whoever has not checked in. `encounter.soon` 15 minutes before the match to both rosters, without whoever signed up and is withdrawn, rejected or banned since; a team still in its previous match of the tournament (counted for at most 3 hours) hears right after it; dead 3 hours after the match's time; skipped for whoever got `encounter.scheduled` for the same match less than 30 minutes before it.

**Missing match logs** (same tick, DM group `matches`). `encounter.logs_missing` goes to both captains 10 minutes after the last confirmation of a duel whose played maps lack a `stats.match`, once per match and only in a game whose module decodes `upload`. The confirmed games are named; a series score entered as a whole adds a number (`games_played` of the captains' reports as they stood when the result was confirmed, agreed or adopted, draws included; else the wins), unless the current result is a technical loss or a score that does not end the series. Games and statistics of a line-up replaced since then do not count. Silent for a hidden tournament or community, a preview bracket, a scrim, a captain who left, a match that ended (first confirmed) over 3 hours ago or outside the tournament's dates, a match created together with its result (an import), and while a `pending`, `processing` or `awaiting_link` log may be of this match: hinted to it, or unhinted, uploaded since 3 hours before the end and not by a player of another team.

**Favourites** (same tick, bell always, Discord only after opting in). `favorite.registered` (approved, gathered for 10 minutes), `favorite.playing` (first match of a community day, by the match's own time), `favorite.live` (POV stream with current consent), `favorite.placed` (top three); the last three gathered for 2 minutes. One message per fan, tournament and kind. Never about a hidden tournament or community, the fan's own player, anything before the star or older than an hour, and no `favorite.registered` where the participants list is hidden; all re-checked right before sending. A community's staff does not see these rows.

---

## 14. Cross-cutting policies

**Realtime scopes** (`backend/shared/services/realtime/scope.py`): tournament / workspace / user / encounter. Encounter carries data only (map-veto, hero pick-ban) — no invalidation topic. Hidden tournaments use spectate ACL. User inbox is self-only.

**Outbox.** The domain event is written in the same transaction as the mutation. The only sweeper is `tournament-svc` (one global table: while that worker is down, every service's events queue, they are not lost). At-least-once; consumers must be idempotent.

**Idempotency points:** invite consume, `advance_winner`, log content-hash, achievement differ, draft version CAS.

**Fail-open vs fail-closed:**

- Open: missing subscription credentials, accept rate-limit, unknown subscription stage → `check_in`.
- Closed: hidden tournament 404, elimination draw, empty roster shape, unpairable Swiss, draft with no safe pick → pause.

**Audit.** Admin writes → `record_admin_audit`. Encounter results: one audit row per transition, including cascade reset. Invite revoke distinguishes captain vs organizer.

---

## 15. Client (not authoritative)

Duplicates only what the UI needs instantly; comments cite the server symbol:

| Module | Rule |
| --- | --- |
| `frontend/src/lib/draft/logic.ts` | Event reducer; confirm only from server `safe` options + `pick_version` |
| `frontend/src/lib/tournament/pre-game-rules.ts` | Ready-made formats ↔ rulesets; a ruleset no format reproduces stays an own order, untouched |
| `frontend/src/lib/tournament/pre-game-plan.ts` | Cascade / template / closed row, saved rows ↔ the page's plan, `MIN_CELL_MAPS=2` |
| `…/roster-shape-editor.model.ts` | Only 2–12 to preempt a 422; `inherit` sends `null` |
| `frontend/src/hooks/usePermissions.ts` | RBAC mirror including deny and host ≠ admin panel |
| `…/tournament-checklist.ts` | Challonge slug skips registration-form checklist items; `null` readiness fields mean no-access, not zero. `pregame_*` are also `null` on the dashboard's cards, which then leave the item out |
| `frontend/src/proxy.ts` | Tenant host; client-supplied workspace headers are always stripped |

---

## 16. Rule → file

| Rule | Home |
| --- | --- |
| Tournament phases | `backend/shared/core/tournament_state.py` |
| Registration window | `backend/shared/services/registration_window.py` |
| Admission | `backend/tournament-service/src/services/admission/` |
| Roster shape / occupancy | `backend/shared/domain/roster_shape.py`, `team_roster.py` |
| Playable role | `backend/shared/domain/roster.py` |
| Rank layers | `backend/shared/domain/member_rank.py` |
| Team eligibility | `backend/shared/domain/team_eligibility.py` |
| Bracket gen / advance | `backend/shared/domain/bracket/` / `tournament-service/src/services/bracket/` |
| Individual Swiss rules / services | `tournament-service/src/domain/individual_swiss/`, `tournament-service/src/services/individual_swiss/` |
| Result writer, scoring | `backend/shared/services/encounter/result.py`, `backend/shared/domain/encounter_scoring.py` |
| Log evidence acceptance | `tournament-service/src/services/encounter/log_evidence.py`, `…/log_evidence_events.py` |
| Pick-ban engine | `backend/shared/domain/pick_ban_engine.py`, `backend/shared/domain/pick_ban_rules/`, `tournament-service/src/services/encounter/pick_ban_*` |
| Pick-ban config cascade | `backend/shared/domain/pick_ban_config.py` |
| Pre-game check and trial match | `tournament-service/src/services/encounter/pick_ban_trial.py` |
| Draft rules / clock | `balancer-service/src/domain/draft/`, `…/services/draft/clock.py` |
| Balancer objectives | `balancer-service/native/balancer_native/src/moo/objectives.rs`, mix: `…/src/mix.rs` |
| Mix rotation | `balancer-service/src/domain/mix_rotation.py` |
| RBAC | `backend/shared/rbac/catalog.py`, `backend/shared/models/identity/auth_user.py` |
| Visibility | `backend/shared/services/tournament/visibility.py` |
| Impact | `stats-service/src/domain/match_logs/impact.py` |
| Achievements | `stats-service/src/services/achievement/engine/`, `backend/shared/services/achievement_effective.py` |
| Standings | `backend/shared/domain/stage_ranking.py` (ranking), `tournament-service/src/services/standings/service.py` |
| Match row | `backend/shared/models/matches/match.py` |

---

## 17. End-to-end tournament

Announcement → registration window (solo or captain + invites + eligibility + subscription) → check-in (profile + sub) → balancer **or** draft → materialize `tournament.team` → generate bracket → LIVE encounters → pick-ban → map reports → finalize → advance → standings job → parse logs → impact → achievements → analytics shift.

Scrim and mix cut that pipeline: no standings materialize, same pre-game engine.
