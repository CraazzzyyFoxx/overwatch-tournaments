# Stream Service (stream-svc)

Live-stream discovery for tournaments: which Twitch channels — the organizer's official
broadcast and the participants' own POV streams — are on air right now, and, once a POV
broadcast is over, which matches its Twitch VOD shows and where. It is a separate
process because that answer comes from polling a third-party API on a clock, over the
outbound proxy, against a rate-limit bucket shared with identity-service's OAuth logins;
folding it into tournament-service would attach a scheduler and an outbound Twitch
dependency to the service that owns the bracket. See
[`../../docs/architecture.md`](../../docs/architecture.md) for how it fits into the wider
platform.

**The service owns one Postgres schema, `stream`.** Live status is Redis-only, with a TTL;
its durable record is `stream.session`, one row per participant POV broadcast the poller
saw live, with its resolved VOD. The `stream.cast_*` tables hold a community's own OBS
broadcast. Where a map in play stands is Redis-only too: the game's log is its record.
Everything it reads from `tournament.*`, `players.*`,
`balancer.*`, `encounter.*`, `stats.*` and `catalog.*` belongs to other services and is
read-only. Outside its schema it writes an audit entry for the admin re-poll, and
`notification` rows with their outbox events when a caster picks the next match.

It ships as one headless FastStream worker on RabbitMQ — no HTTP server, no `main.py`, no
uvicorn port. External traffic arrives as `/api/v1/streams/*` at the Go gateway, which turns
each route into a request/reply RPC call on `rpc.stream.*` under an `x-deadline-ms` budget
and reads back an `{ok, data, error}` envelope.

- **Compose service:** `stream-svc`
- **Entry point:** `serve.py`
- **Run command:** `faststream run serve:app`
- **Transport:** RabbitMQ request/reply (`rpc.stream.*`); no HTTP
- **Metrics:** Prometheus on `WORKER_METRICS_PORT` (dev 9111, prod 9111)

## Responsibilities

- Authority for **live-stream state of a tournament**: which of its channels are on air,
  with the title, viewer count and thumbnail Twitch reported for each.
- Deciding **which channels are pollable at all**. Official broadcasts come from
  `tournament.tournament_link` rows with `kind='stream'`. Participant channels come from
  exactly two consented sources — a self-declared `registration.registration.twitch_nick`
  behind the per-tournament `stream_pov` checkbox, and an OAuth-verified
  `players.social_account` that is globally visible. Verified wins a login collision: it
  carries a `provider_user_id`, which survives a channel rename. A player's
  `players.user.stream_visible = false` veto outranks both opt-ins.
- Deciding **which tournaments are polled**: statuses `check_in`, `draft`, `live` and
  `playoffs`. `registration` is excluded (it can run for weeks against an empty hall);
  `completed` and `archived` are never polled.
- Running the **Twitch live-status poll tick** and announcing the result to spectators.
- Owning the **POV VOD chronology**: recording each live participant POV broadcast (never an
  official cast), resolving it to its Twitch VOD, and serving per-VOD chapters — "0:45:10 —
  Team A vs Team B · Map 2 · King's Row" — shifted by the tournament's `pov_stream_delay_s`.
  A map starts at its log's own time, else at the time in the log's file name (the host PC's
  clock; its UTC offset is the one the server-side events agree with: the end of the round's
  bans in the pre-game room, the map's reported result, the series confirmation, the upload),
  else at the end of its round's bans. An encounter with no map timed gets one series chapter
  from the pre-game room's opening (or the last readiness), else the organizer's start. Consent
  is re-applied on every read, with the same rules the poller polls by.

## Interface

One RPC namespace, `rpc.stream.*`:

| Subject | Route | Access |
|---|---|---|
| `rpc.stream.tournament_streams` | `GET /api/v1/streams/tournament/{tournament_id}` | Public; hidden tournaments answer 404 |
| `rpc.stream.tournament_vods` | `GET /api/v1/streams/tournament/{tournament_id}/vods` | Public; hidden tournaments answer 404. Every alive POV VOD with at least one chapter, newest first |
| `rpc.stream.encounter_vods` | `GET /api/v1/streams/encounter/{encounter_id}/vods` | Public; unknown encounters and hidden tournaments answer 404, a mix encounter answers an empty list. Only that encounter's chapters, ordered by team, player, start |
| `rpc.stream.encounter_live` | `GET /api/v1/streams/encounter/{encounter_id}/live` | Public; unknown encounters and hidden tournaments answer 404, a mix encounter answers no state. Where the map in play stood at least 120 seconds ago, for everybody alike |
| `rpc.stream.repoll` | `POST /api/v1/streams/tournament/{tournament_id}/repoll` | `stream.update` on the owning workspace |
| `rpc.stream.health` | `GET /api/v1/streams/health` | **Global** `stream.read` — the poller is platform-wide, so a workspace-scoped grant is not enough |
| `rpc.stream.ticks` | `GET /api/v1/streams/health/ticks` | **Global** `stream.read`, same as health — the last 200 tick outcomes, newest first |
| `rpc.stream.cast_state` | `GET /api/v1/streams/cast/{workspace_id}` | Public; a hidden tournament reads as none chosen |
| `rpc.stream.cast_obs` | `POST /api/v1/streams/cast/{workspace_id}/obs` | Public; the heartbeat of the scene pages. At most 30 reports per community in 10 seconds count, the rest are dropped |
| `rpc.stream.cast_control` | `GET /api/v1/streams/cast/{workspace_id}/control` | `cast.control` on the workspace |
| `rpc.stream.cast_update` | `PATCH /api/v1/streams/cast/{workspace_id}/control` | `cast.control` on the workspace |
| `rpc.stream.cast_invite` | `GET /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/invite` | A player of either team; whom they invite to the game lobby |
| `rpc.stream.cast_live` | `POST /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/live` | A captain of the match, `log.create` or `cast.control`; what the game's log has just told. At most 30 reports per match in 10 seconds count |
| `rpc.stream.cast_current_style` | `GET /api/v1/streams/cast/{workspace_id}/style` | Public; `null` is the platform's template, `id` 0 a theme as it is. `?tournament_id=` reads the style that tournament renders; a hidden or foreign one answers 404 |
| `rpc.stream.cast_styles`, `cast_style_create`, `cast_style`, `cast_style_update`, `cast_style_delete` | `/api/v1/streams/cast/{workspace_id}/styles[/{style_id}]` | `cast.style` on the workspace |
| `rpc.stream.cast_assets`, `cast_asset_upload`, `cast_asset_delete` | `/api/v1/streams/cast/{workspace_id}/assets[/{asset_id}]` | `cast.style` on the workspace |
| `rpc.stream.cast_tournament_style`, `cast_tournament_style_set` | `/api/v1/streams/cast/{workspace_id}/tournaments/{tournament_id}/style` | `cast.style` on the workspace |

The full method list with request/response schemas is published at `/api/docs`, generated
from `src/openapi_schemas.py` (`OPERATIONS`) and `src/openapi_docs.py` (`DOCS`).

`repoll` does **not** poll inline — a tick walks every active tournament and talks to
Helix over the proxy, which would blow the gateway's RPC deadline. It clears the poll
cursor so the next scheduler heartbeat is due, which is what its 202 describes.

**Broadcast.** A community runs one broadcast (`stream.cast_state`): the tournament, the match on
air, the next one, the scene, the break, who casts and the maps the caster scored. Every write locks
that row and bumps `revision`; a client keeps the state with the highest one. Picking the next match
sends both rosters `encounter.on_air`, once per match. `scene: null` takes the scene off the screen. The
clock of a break runs for `pause_minutes` or until `pause_until`, at most a day ahead. Casters are named
by account, from everybody with `cast.control` in the community, or by name alone; they are stored as they
were named, so a read asks nobody who they are.

**OBS.** The scenes reach OBS as one layer (`/cast/{workspace_id}/live`), a page that draws `scene`
itself with the transition between them, or as a source per scene, which OBS switches. Any of these
pages reports what it sees (`cast_obs`); `live` in the report says that the layer is there, and then the
panel needs no permission of OBS and no scene of ours in it.

**The game's log.** The game writes its log only on the PC of whoever made the lobby, so a browser there
reports it (`cast_live`). A win marks the map, 3 or more kills in a row put a plate over the scenes for
8 seconds. A report counts only when its two sides are the two teams of the match, so a warm-up or a scrim
against strangers changes nothing. A log file is one map: its first report binds it to a position by the
map's name, else by the order. A streak is its log, player and start: told again it is nothing new, grown
it is the same moment. The caster's own mark and plate are never replaced, and no mark counts against an official result.
Kill streaks and the seconds the caster marked are kept in `stream.cast_moment`. `stream.cast_match` logs
what was on air and, as `broadcast_started_at`, since when OBS had been live. A match counts as on air for
6 hours at most, so one nobody took off does not claim the next day's recording.

**The map in play.** The same browser reports where the map stands (`state`), whether or not the match is
on air: score, kills, who has an ultimate, the last kills. It touches neither the broadcast nor a result, and
no event announces it. The match page reads it (`encounter_live`) once it is `max(120, pov_stream_delay_s)`
seconds old: an ultimate known sooner would help the other team. The delay is kept here and holds for
everybody, because a captain or an organizer may be playing. A report that is behind the last one of the same
map is dropped for a minute after that one: it came late or from a second log. After the minute it is the same
map played again. The end of another map is dropped for the same minute.

**Broadcast styles.** A style is one JSON document (at most 256 KB) that draws a community's ten
scenes. A tournament renders its own choice, a style or one of the platform's themes, else that of the
nearest previous tournament of the community that has one, else the platform's template. The themes and
the template live in the frontend (`frontend/src/lib/cast/themes`); here a theme is only a name. A
document may name one as well: a scene it keeps `null` is drawn as that theme draws it, so a style made
from a theme stores only the scenes somebody changed. The document names
uploaded files by id: `asset_id` of a media layer and of the `transition` between the scenes is a
picture or a video, `card_asset_id` and `live_asset_id` of the bracket layer are pictures only, a font
is `asset:{id}`. The layer draws the transition itself; for separate scenes it is a video file OBS plays
from the caster's disk, made by the browser from the style in the panel's "OBS setup"
(`frontend/src/lib/cast/stinger.ts`). A save names the revision it started from and answers 409
`cast_style_changed` when the stored one has moved on; a write that changes what the tournament on air
renders re-announces the broadcast.

**Durable queues consumed:** none. The worker subscribes only to its own RPC
subjects; it consumes no domain events and does not drain the outbox.

**Domain events published:** `NotificationCreatedEvent`, one per `encounter.on_air` row,
written to the shared outbox in the same transaction. Another service's drain relays it.

**Realtime topics published:** `workspace:{id}:cast`, non-durable: `cast.updated` carries the
whole public broadcast state after every change, `cast.obs` the OBS report when something in it
besides the time changed. A switched-off community publishes neither. `tournament:{id}:streams`, one thin `stream.updated`
carrying only `tournament_id` and `live_count`. Published **per tournament, never per
channel** — a five-caster event on a page with hundreds of spectators would otherwise
become five herd refetches — and only when the *set* of live channels actually changed;
a viewer count ticking up wakes nobody. **Never published for a hidden tournament**: the
live set is still stored, but the topic has no viewer to authorize against, so announcing
there would disclose that a preview tournament exists. This topic is **non-durable** too — no
`realtime.workspace_event` row, therefore no replay on reconnect; a reconnecting client
refetches the RPC, which is the authoritative read and the only place the visibility
rules are applied. Spectator-visible under the same "public unless hidden" gateway ACL
(`allowSpectateTournament`) as the bracket.

**Scheduled work:** one APScheduler job, `stream_poll`, on a fixed 30s heartbeat
(`SCHEDULER_TICK_SECONDS`). The heartbeat decides *inside* the tick whether the
admin-configured `interval_seconds` has elapsed, rather than being registered at that
interval — the interval is runtime-editable, and a scheduler pinned to its start-up value
would make the number the admin sees a lie. Every tick that runs ends with the **VOD
sync**, active tournaments or not: broadcasts seen live in the last 24h without a VOD are
looked up via their broadcaster's archives (at most 20 broadcasters a tick, each retried
at most every 10 minutes), and resolved VODs are re-checked once a day in batches of 100
(at most 5 a tick); a VOD Twitch no longer returns is stamped gone and hidden. Its Helix
failures are logged and never change the recorded tick status, which describes the live
poll.

## Data owned

**One Postgres schema, `stream`.** All schema lives in the one shared
SQLAlchemy metadata under `backend/shared/` (`shared/models/stream/`), and the single
Alembic project at `backend/migrations/` owns every migration on the platform.

| Table | Contents |
|---|---|
| `stream.session` | One broadcast per tournament, a participant's POV or (`user_id` NULL) the tournament's own channel, unique on `(tournament_id, stream_id)`: channel, Helix broadcaster and stream ids, `started_at`, `last_seen_at` (the last tick that saw it live), and the VOD id, last check and `vod_gone_at` once Helix answers. Written only through `shared.repository.StreamSessionRepository` |
| `stream.cast_state` | A community's broadcast, one row per workspace, created when the caster's panel is first opened or a style is first saved |
| `stream.cast_match` | The on-air log: which match was shown and when. At most one open row per workspace |
| `stream.cast_moment` | A second of a match worth watching again: a kill streak told by the game's log, or the caster's press |
| `stream.cast_style` | A community's broadcast styles: name, document, revision |
| `stream.cast_tournament_style` | The style or the theme chosen for a tournament, never both. No row inherits, neither of them is the platform's template |
| `stream.cast_asset` | The pictures, loops and fonts styles use, with their S3 keys |

**S3**, prefix `cast/{workspace_id}/`: the public objects behind `stream.cast_asset`, named by the hash of
their content plus a random suffix, and cached for a year. A file takes up to 10 MB and a community up to
500 MB; the type comes from the file's signature (PNG, JPEG, GIF, WebP, WebM, WOFF2, TTF, OTF), never from
the client.

Live state is **Redis-only**, ten keys, all TTL'd:

| Key | Contents |
|---|---|
| `stream:live:{tournament_id}` | The current live set, one hash field per channel, replaced wholesale each tick (TTL 3 × `interval_seconds`) |
| `cast:obs:{workspace_id}` | The last report of a scene page about its OBS; its presence means OBS is connected (60s TTL) |
| `cast:obs:{workspace_id}:{window}` | How many such reports the community sent in this 10-second window (10s TTL) |
| `cast:live:{workspace_id}:{encounter_id}:{window}` | The same count for the reports of the game's log, per match |
| `cast:match:{encounter_id}` | A sorted set of the match's reports of where its map stands, by arrival: the last 16 minutes, the longest stream delay and one more (16m TTL) |
| `cast:broadcast:{workspace_id}` | Since when OBS has been live, kept alive by its reports (60s TTL) |
| `stream:token` | The cached Twitch app access token, shared by every replica |
| `stream:poll:last_run` | The tick's due-date cursor (24h TTL) |
| `stream:poll:last_status` | The last tick's outcome, for `rpc.stream.health` (7d TTL) |
| `stream:poll:history` | The last 200 tick outcomes, newest first, for `rpc.stream.ticks` (7d TTL) |

Postgres writes outside `stream` are `public.audit_log`, via
`shared.services.audit.record_audit`, journalling the admin re-poll, and `public.notification`
with `public.event_outbox`, via `shared.services.notifications`. Read-only tables:
`tournament.tournament` (including `pov_stream_delay_s`), `tournament.tournament_link`,
`tournament.team`, `tournament.player`, `registration.registration`, `players.user`,
`players.social_account`, `players.social_account_visibility`, `public.workspace_member`,
`encounter.encounter`, `encounter.team`, `encounter.game`, `encounter.room_event`,
`encounter.pick_ban_session`, `encounter.readiness`, `stats.match`, `stats.ingest_job`,
`catalog.entity`, and `public.settings` for the `stream.collection`
config. The boundary rule — read freely through `shared`, write only what your service
owns — is in [`../shared/README.md`](../shared/README.md); those tables are documented in
[`../../docs/database_erd.md`](../../docs/database_erd.md) under **stream**, **tournament**,
**encounter**, **stats**, **catalog**, **identity**, **registration** and **tenancy**.

## Dependencies

- **PostgreSQL** — the tables above. One shared database.
- **Redis** — the keys above, the scheduler leader lock, and the realtime topics the gateway
  relays to WebSocket clients.
- **RabbitMQ** — `rpc.stream.*` request/reply transport.
- **S3** — the files of broadcast styles. Optional: without `S3_*` styles that use no files still work,
  and file requests answer 503 `storage_not_configured`.
- **Twitch Helix** — `GET /streams` and `GET /videos` under an **app** access token
  (`grant_type=client_credentials`): the poller asks who is live about channels it does
  not own, which needs no user consent, and later which archive (`GET
  /videos?user_id=…&type=archive`) carries a stream it saw and whether a resolved VOD still
  exists (`GET /videos?id=…`, up to 100 repeated ids; a 404 means none does). Egress goes
  through the outbound **`proxy`** container (`PROXY_*` in `common.env`). The
  800-points/min app bucket is **shared with identity-service**, which uses the same Twitch
  application for OAuth login — hence the `Ratelimit-Remaining` floor of 100, below which
  every Helix loop stops issuing requests and reports itself truncated rather than
  draining the bucket the login flow needs.

## Configuration

`backend/env/stream.env` (template: `stream.env.example`), layered over
`backend/env/common.env` (`POSTGRES_*`, `REDIS_URL`, `RABBITMQ_URL`, `S3_*`, `PROXY_*`).
Settings that genuinely change behaviour:

- `TWITCH_CLIENT_ID` / `TWITCH_CLIENT_SECRET` — the app credentials, the same Twitch
  application identity-service uses for OAuth login. Either one unset is a supported
  state: the Helix client raises `HelixNotConfigured`, the tick no-ops, and no tournament
  shows live streams. The worker still starts.
- `WORKER_METRICS_PORT` — Prometheus metrics only, not an HTTP API.

Operational knobs are **not** env vars. `enabled`, `interval_seconds` (30–3600) and
`batch_size` (1–100, Helix's hard per-request cap) live in `public.settings` under the
`stream.collection` key so they can be changed without a redeploy. `enabled` defaults to
`false`, so a fresh deploy never touches Twitch until an operator turns it on — setting
the credentials alone does not start polling.

## Running

```bash
faststream run serve:app
```

Under Compose, dev adds `--reload --reload-dir /app/stream-service --reload-dir /app/shared`;
production runs the bare command with a healthcheck on `GET :9111/health` (broker connection and
consumers). No profile — the service is in the default set.

## Operational notes

- **Do not scale past one replica for polling's sake.** The tick holds a Redis leader lock
  (`stream_poll:scheduler:leader`, TTL 60s, acquired with a zero timeout) for the whole
  run; a replica that loses the race logs and returns immediately. Extra replicas add
  RPC consumer capacity and nothing else.
- **The tick swallows every Helix failure on purpose** — a Twitch outage must not kill the
  scheduler. That is exactly why `rpc.stream.health` exists: from the outside, a poller
  whose credentials Twitch rejected looks identical to one that simply has nobody live.
  Each failure lands on its own recorded status and metric label: `not_configured`,
  `rate_limited`, `unauthorized`, `unavailable`.
- **Token expiry is self-healing.** The app token is cached in Redis with
  `expires_in − 60s`, so all replicas share one. A 401 drops the cached token, mints a new
  one and retries the batch once; a second 401 is wrong credentials, not a stale token,
  and surfaces as `unauthorized`.
- **Twitch unreachable** (5xx, timeout, transport error) yields `unavailable` and the tick
  writes nothing. That is deliberate: `GET /streams` returns only live channels, so
  absence means offline — writing a partial or empty answer would mark everyone offline
  and flicker every badge on the page. The previous live set stands until its TTL.
- **The poll cursor is set even when the tick fails.** It spaces *attempts*; skipping it
  on failure would turn the 30s heartbeat into a retry storm on the shared bucket.
- **One global Helix batch, deduped across tournaments.** A caster streaming two events in
  one evening is one channel, asked about once.
- `repoll` clears a **global** cursor, so it re-polls every active tournament, not just
  the one named. The rate-limit gate bounds the cost.
