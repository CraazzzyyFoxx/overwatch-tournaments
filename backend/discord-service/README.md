# Discord Service (discord-worker)

The Discord side of the platform: a [discord.py](https://discordpy.readthedocs.io/) bot that sends
every Discord message the platform sends, answers the buttons on them, watches tournament channels for
match-log attachments, and answers the guild/member lookups other services need. **Every Discord
interaction except the OAuth login goes through this process**: no other service holds
`DISCORD_TOKEN`, calls Discord's REST API or renders a Discord card. It exists as its own process
because a Discord gateway session is stateful and single-tenant — one persistent WebSocket per bot
token, carrying the message-content and members intents — and that connection cannot be shared with
or restarted alongside a stateless RPC worker.

It runs no HTTP server. It is reached by Discord itself over the gateway WebSocket, and by the rest of
the platform over RabbitMQ only: its own `rpc.discord.*` namespace (which the Go gateway routes the
admin Discord screens to), named queues (`discord_commands`, `discord_member_roles`,
`discord_guild_*`, `discord_voice_move`, `pickup_mix_changed`, `upload_match_log`,
`match_log_result`, `discord_member_changed`) and the `tournament.events` exchange. See
[`../../docs/architecture.md`](../../docs/architecture.md) for how it sits in the wider platform.

- **Compose service:** `discord-worker` — dev profile `workers`, unconditional in production
- **Entry point:** `main.py` (`LogCollectorBot` in `src/bot.py`)
- **Run command:** `python main.py`
- **Transport:** Discord gateway WebSocket inbound; RabbitMQ — `rpc.discord.*` request/reply, named
  queues, plus one per-replica queue on the `tournament.events` topic exchange; no HTTP
- **Metrics:** Prometheus on `WORKER_METRICS_PORT` (dev 9100, prod 9100) — the shared worker metrics
  plus `discord_gateway_ready` and `discord_gateway_latency_seconds`

## Responsibilities

- **Every message the platform sends.** Notification DMs, workspace broadcasts, mix signup and lineup
  posts: a publisher claims a `discord_message` row and queues a cardless `send`; the bot renders the
  card from that row (`src/render/`) and posts it. Live mix cards are re-rendered by the bot itself
  whenever their mix changes (`pickup_mix.changed`, `src/services/mix_projector.py`).
- **Card buttons, `/mix` and `/session`.** Answers as the caller's linked account (see *User-facing surface*).
- **Match-log intake from Discord.** Turns qualifying attachments in watched tournament channels
  into upload requests. It downloads the actual bytes; stats-service owns workspace/content-hash
  deduplication, so a reused filename never hides changed content.
- **Upload feedback.** Marks the hand-off on the message at once, then adds each file's verdict
  (`done`, `failed` or `awaiting_link`, with its error text) when stats-service's result names that
  message. It never queries a latest-by-filename record to invent a verdict.
- **Tournament channel bindings.** Which Discord channel a tournament collects logs from
  (`rpc.discord.channel.*`), validated against the workspace's own guild, and only for a game whose
  module decodes log files from Discord (`"discord" in spec.ingestors`: Overwatch today).
- **Discord directory.** The only process holding a live guild cache, so it answers guild info, guild
  roles, guild channels, and per-member role sets on behalf of every other service — and the
  workspace Discord screens through `rpc.discord.workspace_*`.
- **Member changes as events.** A member joining, leaving, or having roles changed is published as
  `DiscordMemberChangedEvent`; stats-service re-resolves that user's Boosty subscription instead of
  waiting for its scheduled sweep.

## Interface

### `rpc.discord.*`

Request/reply subjects in `src/rpc_api.py`, routed by the Go gateway (`gateway/internal/discord`,
identity injected there) and described in `/api/docs` (`src/openapi_schemas.py`, `src/openapi_docs.py`).
Each one authorises with the caller's identity in the workspace the object belongs to.

| Subject | HTTP path | Permission | Answer |
| --- | --- | --- | --- |
| `rpc.discord.workspace_roles` | `GET /api/v1/workspaces/{workspace_id}/discord/roles` | `workspace.update` | `{guild_id, roles}` |
| `rpc.discord.workspace_channels` | `GET /api/v1/workspaces/{workspace_id}/discord/channels` | `workspace.update` | `{guild_id, channels}` |
| `rpc.discord.workspace_guild` | `GET /api/v1/workspaces/{workspace_id}/discord/guild` | `workspace.update` | `{guild_id, connected, name, icon_url, member_count, owner_*}` |
| `rpc.discord.channel.get` / `upsert` / `backfill` / `delete` | `/api/v1/admin/tournaments/{id}/discord-channel[...]` | `discord_channel.read` / `update` / `update` / `delete` | the tournament's binding (`DiscordChannelRead`) |

A workspace with no linked guild answers `guild_id: null` and empty lists (`connected: false`); a
Discord failure answers the body with a stable `error` code (`guild_not_found`, `discord_error`,
`invalid`) instead of a 500 — the exception text is logged, never returned. `channel.upsert` accepts
only a text channel of the tournament workspace's guild: 409 `discord_guild_not_linked`, 422
`discord_channel_not_in_guild`, 503 `discord_unavailable` when the channel lookup itself fails. A
write reloads the watched-channel map in-process; `backfill` starts an in-process rescan of the last
500 messages and answers at once (404 without an active binding). Both `upsert` and `backfill` answer
422 `discord_logs_unsupported` for a tournament whose game reads no logs from Discord. A binding made
before that check is not watched; `get` and `delete` still serve it, because a Discord channel is bound
to one tournament and the organizer has to be able to free it.

The other outbound RPCs are the ones a card button makes (see *User-facing surface*) and
`rpc.balancer.custom.discord_view`, the mix view the bot renders mix cards from.

### RabbitMQ

| Queue / exchange | Direction | Purpose |
| --- | --- | --- |
| `discord_commands` | consumes | `DiscordCommandEvent` — `{action: send \| delete, message_ref}` and nothing else. `message_ref` is the `discord_message` row a publisher claimed (`shared/services/discord_messages.py`); the row says where the message goes (`channel` + `target`) and what it is about (`kind`, `subject`, `slot`, `payload_json`). `send` renders the row (`src/render/`) and posts it to the channel or DMs the user; `delete` removes the posted message. The bot writes back what Discord answered, so no publisher ever handles a Discord message id or a card, and one delete path serves DMs and channel posts alike. Edits are never commands: see `pickup_mix_changed`. |
| `pickup_mix_changed` | consumes | `PickupMixChangedEvent` from balancer-service's and tournament-service's outboxes: re-render the live cards of that mix (or of every mix of the workspace) — `src/services/mix_projector.py`. |
| `rpc.balancer.custom.discord_view` | requests | The view a mix card is rendered from: signup state and roster, and each requested lineup with its seats, map, lobby code, team names, Discord ids to ping and whether it is still `current` (5 s timeout; `not_found` = the mix is gone). |
| `rpc.identity.discord_identity` | requests | The linked account's identity payload for a clicking Discord user (`not_found` = not linked). A successful answer is cached for 30 s (see *Operational notes*). |
| action subjects | requests | `rpc.tournament.regteam_accept` / `regteam_decline` / `reg_pub_check_in` / `reg_pub_get_me`, `rpc.app.notification_preferences_update`, `rpc.balancer.custom.self_*` — each called with that identity, exactly as the gateway would for the same person on the site. |
| `discord_member_roles` | consumes, replies | Role ids held by a set of users in a guild. Called by the shared Discord-role subscription strategy (`shared/services/subscriptions/strategies.py`, 5 s timeout). |
| `discord_guild_roles` | consumes, replies | The guild's role list. |
| `discord_guild_channels` | consumes, replies | The guild's text channels. |
| `discord_guild_info` | consumes, replies | Guild name, icon, member count, connectivity. |
| `discord_voice_move` | consumes, replies | Move a lobby's players between voice channels (the lineup card's voice buttons, through balancer-service). |
| `upload_match_log` | publishes | `UploadMatchLogEvent` carrying the log bytes base64-encoded plus the `channel_id`/`message_id` it came from, consumed by stats-service. |
| `match_log_result` | consumes | `MatchLogProcessedEvent`, the parse verdict for one uploaded file, naming the message to put it on. |
| `discord_member_changed` | publishes | `DiscordMemberChangedEvent` (guild, user, `role_update` / `member_join` / `member_remove`), straight from the gateway event — there is no transaction for an outbox row to join. Consumed by stats-service. |
| `tournament.events` (topic exchange) | consumes | `tournament.state.changed`, on a server-named, exclusive, auto-deleted queue per replica: each replica reloads its own watched-channel map. A binding changed through `rpc.discord.channel.*` reloads it in-process. |
| `tournament.events` (topic exchange) | consumes | `flow.node.state.changed` (`FlowNodeStateChangedEvent`), on a second server-named, exclusive, auto-deleted queue per replica: each replica reloads its own watched-channel map, and a stage going `live` or `completed` requests a voice sync of its tournament. |
| `discord_voice_sync` | consumes | `TournamentVoiceSyncRequestedEvent` (`tournament.voice.sync_requested` on `tournament.events`): the organizer saved the voice settings or pressed "sync". See *Tournament voice channels*. |
| `cache_invalidation_discord_voice` | consumes | `CacheInvalidatedEvent` of scope `tournament` (`cache.invalidated.tournament.#` on `cache.invalidation`): stage, round, roster and result writes — each wakes one debounced voice sync of that tournament. |
| `rpc.tournament.voice_plan` | requests | The tournament's whole desired voice layout (`shared/schemas/voice.py`, 15 s timeout; `not_found` = the tournament is gone). |

The durable queues it consumes (`discord_commands`, the five `discord_*` request/reply queues,
`match_log_result`, `pickup_mix_changed`, `discord_voice_sync` and `cache_invalidation_discord_voice`) dead-letter to `dlx` with a `<name>.dlq` routing key —
the bot declares all ten DLQs before it starts consuming — and most carry a message TTL (60 s for
the directory lookups, 5 min for `discord_commands` and `match_log_result`) — a lookup no live bot
answers expires rather than piling up. `discord_commands` and `pickup_mix_changed` each consume on
their own channel with `prefetch_count=4`: a send renders a card (an RPC, maybe a picture drawn)
before Discord answers, and a burst queues at the broker instead of starting a task per delivery.
Every Discord-facing handler awaits `bot.wait_until_ready()` first, so a request arriving during
startup blocks until the gateway session is up instead of answering from an empty cache. Directory
lookups fall back to a REST call when the gateway cache has not yet seen the guild.

### Match-log upload and its verdict

`AttachmentProcessor` downloads the attachment through the egress proxy and publishes the base64
bytes to `upload_match_log` as `UploadMatchLogEvent`, naming the message it came from
(`channel_id`, `message_id`). Nothing waits: once a message's files are out its reactions are
reconciled to `ok` (all went out), `ok` + `warn` (some did) or `error` (none did; the reason is
logged).

stats-service echoes the two ids onto `MatchLogProcessedEvent`, which carries the persisted
`ingest_job_id`, status and error text; only upload failure before job creation has a null job id.
`awaiting_link` means the bytes were accepted but no unique eligible live game was found: the
uploader is told to ask an administrator to select the encounter/game and retry. Results land on the
one durable `match_log_result` work queue; any replica can consume one, because the event says which
message it answers. The handler fetches that message (a message deleted or hidden since is acked and
logged) and **adds** the verdict: `ok` for a processed file; `ok` + `warn` and a reply naming the
file and its error for anything else, or what a processed or parked log lacks (`missing_events`; not on a
message older than a day, so a newly watched channel's history gets no advice) — `ok` stays, since the upload itself went through. It never
removes a reaction, so on a message with several logs a later success cannot take back an earlier
file's `warn`, and adding a reaction the bot already has is a no-op.

### Discord gateway events

`LogIngestionCog` — `on_ready` (load channels, catch up on missed history, start the fallback reload loop),
`on_message` and `on_message_edit` in monitored channels. `MembershipEventsCog` —
`on_guild_join`/`on_guild_remove` (logging only) and `on_member_join`/`on_member_remove`/`on_member_update`
(publish `DiscordMemberChangedEvent`; with `RABBITMQ_URL` unset the change is logged and dropped).
`VoiceChannelsCog` — `on_ready` (sync every tournament with enabled voice settings or rows),
`on_voice_state_update` (the hub), `on_guild_channel_delete` / `on_guild_channel_update` (drift of a
tracked channel), and the 30 s deletion sweep.

### Tournament voice channels

Creates the voice channels of a tournament (a hub, one per team, a reused pool of Swiss round
lobbies), sends participants to theirs and deletes everything when it is over. The design and the
plan contract are in [`../../docs/tournament-voice-channels.md`](../../docs/tournament-voice-channels.md);
tournament-service decides WHAT should exist, this service makes Discord equal to it.

- **Reconciler** (`src/services/voice_sync.py`, pure decisions in `src/services/voice_diff.py`). A sync
  fetches the plan over `rpc.tournament.voice_plan`, diffs it against `tournament.voice_channel` and what
  the guild cache shows, applies the difference and writes `voice_settings.last_synced_at` and
  `sync_issues` (`guild_not_found`, `missing_permission:<name>`, `category_not_found`,
  `category_overflow`, `role_not_found`, `member_overwrite_failed`, `discord_error`). It repairs a lost
  event, a 429 or a channel deleted by hand on the next run.
- **Triggers.** `discord_voice_sync`, `cache_invalidation_discord_voice` and `tournament.state.changed`.
  Tournaments with neither enabled settings nor rows are ignored (an in-memory set, filled at startup and
  by an explicit request). Requests of one tournament are debounced for 3 s, and a tournament never runs
  two syncs at once: a request arriving mid-sync becomes one follow-up. A failed sync retries after 30 s,
  60 s, ... up to five times; a rename Discord would refuse is retried when its 10-minute window opens.
- **Layout.** The organizer's category or the bot's own `category:1` named after the tournament; a
  category holds 50 channels counting foreign ones, past that the bot adds `<category> · 2`, `· 3` right
  after it. Its own empty categories are deleted; the organizer's is never (no row is kept for it:
  `voice_channel.discord_channel_id` is unique and two tournaments may share one category).
- **Permissions.** Public channels follow the category. Private: the category's overwrites, deny
  View/Connect for `@everyone`, allow View/Connect/Speak for staff roles and members (as
  `discord.Object(type=Member)`, so members who are not cached work), the bot's own allow; written in
  one edit, only when they differ. If Discord rejects a member who is not in the guild, the edit is
  repeated without those members and `member_overwrite_failed` is reported.
- **Names and order.** Renamed only when the plan's name differs, at most twice per channel per 10 minutes
  (the rest waits). Channels are kept in plan order inside their category.
- **Deletion.** A dropped channel is marked `deleting`; the sweep deletes it once empty or 10 minutes
  after the drop, then the row. A category goes when nothing is left in it.
- **Hub and moves.** Joining a hub moves the member to `routes[member]` (no route: stay). After each sync,
  members whose route changed and who sit in one of the tournament's channels move to the new one in plan
  order. After a restart nobody is moved (no earlier routes to compare).
- **Queue** (`src/services/guild_queue.py`). Every voice call of a guild runs through one sequential
  queue: hub moves and mix moves (`VoiceMover`), then round moves, then creates and edits, then deletes;
  first in first out inside a priority. discord.py waits out 429s.
- **Drift.** A tracked channel deleted or edited by hand (name, category, overwrites) triggers a sync.
  The bot's own edits are ignored during a sync and for 5 s after it.

Needs **Manage Channels**, **Manage Roles** (permission overwrites), **Move Members**, **View Channel** and
**Connect**, in the guild and in the organizer's category. Process memory (debounce, routes, the id map,
the rename ledger) makes this a **single-replica** feature, like the mix projector; a restart rebuilds it
with the startup sync. If the bot dies between creating a channel and recording it, the channel is left
behind and the next sync makes another.

### User-facing surface

**Look.** One palette and one emoji set for every surface, defined once in `src/ui.py`. The
renderers (`src/render/`) write an emoji as a shortcode (`:owt_host:`) in card text and by name
(`emoji="host"`) on a button; `src/interactions/emoji.py` swaps them for the
**application emoji** uploaded as `owt_<name>` (Developer Portal → the app → Emojis; they work in
every guild and in DMs), loaded once in `setup_hook`. An emoji not uploaded shows its Unicode
fallback, a role the word its shortcode carries (`:owt_ow_tank|Танк:`), and a rank badge (`div_*`)
simply disappears. The dev and prod
bots are different applications with different emoji ids, which is why no id ever leaves this
service — see *Operator tools* for the uploader.

**Games.** The bot never compares a game's code. Every surface asks a `DisciplineLook`
(`src/discipline_look.py`), read off the game's module in `shared.disciplines`: the names of its roles
(`RoleSpec.name`, `RoleSpec.names["ru"]`), their icons and colours (`attrs`), the badges of its own
ladder, the account a player links, whether there is a role to choose at all (one role is no role:
nothing names, counts or marks it) and whether its logs come through Discord. A role with an icon is
shown by its emoji, one without by its name. A new game reaches every card without a line here; it
brings its module and:

- `assets/emoji/game_<code>.png`, the game's own icon;
- every role icon the module names as a file under `frontend/public`, with a PNG next to it when it is an
  SVG (`tank.svg` → `tank.png`): Discord and Pillow read no SVG. The icon is a shape, filled with
  `attrs.color` or a neutral grey;
- a `short_name` no other game has: it is the prefix of the game's emoji names;
- its roles in the site's `common.roles` messages, under the same names.

`tests/test_every_discipline.py` takes every registered game, and a made-up one with no icons, no
ladder, look-alike role codes and an account provider nobody has heard of, through the cards, the form and
the picture that name a role; together with `tests/test_emoji_sync.py` it fails on anything of the above
that is missing.

**Cards.** Every card the bot sends on the platform's behalf is a `DiscordCard`
(`src/render/card.py`) rendered from its `discord_message` row by `src.render.render` and laid out
as Components V2 by `src/interactions/cards.py`: a notification from the payload its publisher
stored on the row (`src/render/notifications.py`, ru/en by the workspace's notification locale,
branded with the workspace name and the tournament logo or workspace icon as they are when the card
is rendered; a roster slot is said in the tournament's game's words, and a workspace that runs more
than one game has the game named on the first line, «GNC · League of Legends»; a match, a tournament
reminder and a favourites card show the site's own OpenGraph picture of it), a mix card from the
view balancer-service answers (`src/render/mix.py`). A
notification never pings; a lineup pings its seated players and nobody else.

**Card buttons.** Cards carry link buttons and action buttons. An action button's `custom_id` is
`owt:<action>:<target>` —
what and on which object, never on whose behalf. `InteractionsCog.on_interaction` answers every such
click — and every submit of a form the bot opened — by `custom_id` (no per-message views, so cards
keep working across restarts), and `ActionDispatcher` runs it:

1. acknowledge within Discord's 3 s (a deferred message update — nothing flashes in the channel);
   `mix.setup` is the exception: it answers with its form, which Discord accepts only as the very
   first response, so nothing is looked up before it;
2. `rpc.identity.discord_identity` for `interaction.user.id` — not linked → the clicker is told how to
   link, and **no platform call is made**; deactivated → refused;
3. the action's own RPC with that identity (`src/interactions/actions.py` is the whole, fixed
   list — see the table below);
4. an ephemeral reply in the clicker's Discord language, iconed and coloured by outcome (ok green;
   a rule refusal or an outage amber; an error red), with refusals worded by the service's machine
   code (`invite_expired`, `check_in_closed`, …);
5. in a DM only, the spent buttons come off the card and a status line takes their place. A button
   on an ephemeral reply is answered by replacing that reply rather than stacking another under it.

The DM card carries a small «Notifications» button (`notifications.menu`, answered by the bot
alone): it opens, for the reader alone, a prompt with «turn all off» (`notifications.mute:all` —
every DM group false; in-app notifications stay) and a notification-settings link. Discord allows
ephemeral messages only as an answer to a click, hence the trigger rather than a separate DM.

| Action | RPC | Where the component lives |
|---|---|---|
| `invite.accept` / `invite.decline` | `rpc.tournament.regteam_accept` / `…regteam_decline` | team-invite DM card |
| `check_in` | `rpc.tournament.reg_pub_check_in` | tournament DM card |
| `registration.view` | `rpc.tournament.reg_pub_get_me` | tournament DM card |
| `notifications.menu` | — (the bot alone) | every DM card |
| `notifications.mute` | `rpc.app.notification_preferences_update` | the prompt `notifications.menu` opens |
| `mix.join` | `rpc.balancer.custom.self_join` | mix signup post, seat panel |
| `mix.leave` | `rpc.balancer.custom.self_leave` | mix signup post, seat panel |
| `mix.roles` | `rpc.balancer.custom.self_get` | mix signup post («My seat») |
| `mix.setup` | — (the bot alone: opens the seat form) | seat panel |
| `mix.seat_set` | `rpc.balancer.custom.self_update` | the seat form's submit |
| `mix.away` / `mix.back` | `rpc.balancer.custom.self_away` (`away: true` / `false`) | mix signup post |
| `voice.move` / `voice.return` | — (the bot alone: a confirm prompt) | the lobby's newest lineup card |
| `voice.move_confirm` / `voice.return_confirm` | `rpc.balancer.custom.voice_move` / `…voice_return` | that prompt |

**Mix self-signup.** A host opens signup for a pickup mix; balancer-service claims a
`mix.signup` row (`subject='mix:<id>'`, `slot='signup'`, no payload) and queues `send`, and the bot
renders one **live** card into the channel the workspace gave the mix's game (its own, else the common
one) from `rpc.balancer.custom.discord_view`: who
hosts, how many lobbies, where a new player lands, each lobby's stage (`signup.lobbies`, with a running
match's or live draft's clock), the roster by first role in the mix's own game (by emoji where the role
has an icon, else by name, none in a one-role game; a rank
badge from the game's own ladder), away players marked and out of the role counters, a footer asking for
Discord and the game's provider only if it supports OAuth (Discord alone for Marvel Rivals), and
«Join» / «My seat» / «Leave» / «Away» / «Back». Any mutation that changes what the card shows — a click here, an edit
on the site, a host closing signup — emits `pickup_mix.changed`, and the bot's projector re-renders
the mix's newest live signup card and every live lineup card of it (an event naming no mix — a
renamed player — re-renders every mix's signup card in the workspace). Re-renders of one message
within 2 s collapse into a single Discord edit of the render made at that moment; a render equal to
the row's `card_json` edits nothing. The post locks with a disabled «Join» when signup closes and
loses its buttons when the mix ends. A host removing a post (or the whole mix) queues `delete` for
its row, which is how the card leaves the channel.

Every `mix.*` action answers with the same self-state, rendered into the **seat panel**, an
ephemeral card: participation and lobby, the role order with rank (and the division badge of the
game's own ladder), the roles not played, flex, an «away» line, and notes (unranked roles, role edits locked by
the host). The self state names the game (`discipline`), whose module names the roles; a one-role game
shows its rank alone. Its «Edit roles» (`mix.setup`, never offered for a one-role game such as
Deadlock) opens a form — `min(3, role count)` radio groups over the mix game's rated roles («1st/2nd/3rd
role», the first also offering «any ranked role»; for a game with more roles, LoL's five positions,
the first says the full order is set on the site) and a flex checkbox when the game has Full flex —
prefilled from the button's own target (`<game>-<discipline>-<order>-<flex>`, up to 64 characters, e.g. `42-overwatch-02-1`,
`42-lol-204-0`; a digit per role, its place in the module's order; `a` = any ranked role,
`x` = none), so the bot keeps no state. A game of more than nine roles gets no form: a Discord radio
group holds ten options. The submit (`owt:mix.seat_set:<game>-<discipline>`, fields
`role1`.., `flex`) becomes one `self_update` whose order is the form's picks, so a LoL order of five
comes back as three; a value the bot never minted is refused before any platform call, and the panel is
replaced in place. Refusals are worded from the mix's own blocker codes (`signup_closed`,
`roster_full`, `role_edit_off`, …); the link blockers add a profile link: `discord_not_linked`,
`<provider>_not_linked` for the account the mix's game asks for (one sentence for all, with the
provider's name from `shared.core.social.PROVIDERS`) and the provider-neutral `player_not_linked`.

A lobby captain's DMs (`mix.ban_room_opened`, `mix.draft_started`) are ordinary notifications
rendered by `src/render/notifications.py`, with a «Lobby room» link to
`/balancer/mix/<game>/lobby/<letter>`.

**`/mix seat`** (guild-only) shows the same seat panel without the signup post to click it from, in the
workspace bound to that guild (`workspace.discord_guild_id`): for the open mix the player is on the
roster of, else the newest open one (`rpc.balancer.custom.self_current`), or for the one they pick from
its list of every open mix (`rpc.balancer.custom.open_active`, then `self_get`). `/mix move` and
`/mix return` are the lineup card's voice buttons, over the open mixes the caller may run
(`rpc.balancer.custom.hosted_active`). Both lists say the game when there are several: «LoL · Friday
mix». Slash command descriptions are Russian with English translations, installed by the sync step below.

**`/session [day] [share]`** shows the caller's Overwatch gaming day in a guild or DM. The answer is
private unless the caller chooses to share that particular day. Day autocomplete lists observed days,
newest first; omit the day for the latest one. `rpc.stats.rank.play_days` receives the linked caller's
identity, no player id, and the guild workspace's timezone (no timezone override in DMs). For today
or the latest day, `rpc.stats.rank.play_refresh` requests a new read; if queued, the bot waits for
a newer account timestamp, polling at two-second intervals up to five times. A failed refresh
does not discard the original read.

The card links to the site's sessions tab and includes the date and score in text. Its 1200 px-wide
JPEG shows wins, losses, draws, match time, queue results, highlights and the most-played heroes.
Hero scores are individual, not a breakdown of the total. The picture labels multi-day batches;
a rank-only day shows the rank moves without a score. If no day was observed, the bot sends the
last profile read in text instead of drawing a zero score.

**Lineup post.** balancer-service claims a `mix.lineup` row (`slot='lineup:<lobby>:<match>'`); the
bot renders one card from the view's lineup — mix · lobby · game, the map and the points a win
moves, the lobby's in-game join code as inline code (when the host set one; a backtick in it reads as `'`),
the matchup as a 1200×630 JPEG it draws itself (`src/render/mix_lineup_image.py`, fonts in
`assets/lineup`; map art, the game's role icons and rank badges fetched over HTTP; a role with no icon,
or whose icon did not load, is written by name, and a one-role game keeps no role column), and a line mentioning
every seated player with a linked Discord — the one post that pings. Only a lobby's newest live
lineup card carries the voice buttons: posting a new one re-renders the lobby's older ones without
them. A lineup whose match is recorded (or whose mix is over) is history and stays as it was posted.

A clicker's identity is looked up once and reused for 30 s, so a chain of clicks (open the panel,
edit roles, submit, leave) costs one identity RPC instead of four; an unlink or a deactivation
therefore bites within half a minute rather than on the very next click. Only a *successful* answer
is kept — "not linked" and "deactivated" are re-asked every time, so linking an account takes effect
at once. Every click logs one line with `action`, `target`, `status` and `code`.

**Match logs.** Passive: post a `.txt`, `.log`, or `.json` file in a monitored channel and the bot
reacts `owt_ok` / `owt_warn` / `owt_error`. Failures include the correlated error text, and
awaiting-link includes an actionable administrator-link-and-retry reply, and a log without kills or
ultimates says what to switch on in the lobby, even for a single attachment, in the guild's preferred locale (ru/en). Reactions are reconciled so a reprocessed
message reflects its current result.

### Operator tools

Run from `backend/discord-service` with the service env (REST only, safe beside the live bot):

- `python -m src.tools.emoji_sync [--dry-run] [--dir PATH]` — uploads every missing
  `owt_<name>` application emoji: the bot's own set in `assets/emoji/<name>.png|gif|webp` (rendered by
  `node frontend/scripts/gen-discord-emoji.mjs`: Flex, the lobby letters and lucide icons in the
  `--aqt-*` palette; the games' own icons, `game_<code>.png`, are put there by hand), plus what every
  game's module brings (`DisciplineLook.pictures`), read from the
  checkout's `frontend/public`: its role icons filled with the role's colour, `<short name>_<role>`
  (`ow_tank`, `mr_vanguard`), and its ladder's emblems, `div_<short name>_<file>` (`div_ow_gold_3`;
  Deadlock's Mystic 1..6 are all `div_deadlock_mystic`); ≤ 256 KiB. Names are short on purpose: Discord
  counts them in a card's 4000 characters. One past the 28 it allows is cut and gets a hash of the
  whole, so two long names never share a picture. Signup rows,
  the seat panel and the lineup picture badge a rank with its game's own ladder (`ladder_grid`),
  never with a workspace's own grid, whose tiers are bare numbers. The five ladders need **100 badges**:
  45 Overwatch, 10 LoL, 11 Deadlock, 25 VALORANT and 9 Marvel Rivals (its 23 ranks share one picture
  per tier); Overwatch and Marvel Rivals bring three role icons each. An existing name is never replaced
  — delete it in the portal first, which blanks it in messages already posted. Once per
  application. Exits non-zero when Discord refused an upload; the Discord calls go through the
  egress proxy, like the bot's.
  **Normally it runs as the one-shot `discord-emoji` compose service** (profile `tools`, so `up`
  never starts it): `ops/deploy/remote-deploy.sh` runs it on every release right after the
  migrations — non-fatal, a missing emoji only falls back to Unicode — and `make prod-discord-emoji`
  / `make discord-emoji` run it by hand. It mounts the checkout's `frontend/public`, which the bot
  image does not carry.
- After deploying, run `python -m src.tools.sync_commands` to publish `/mix` and `/session` with their English translations;
  `--guild` for an instant dev sync.
- `python -m src.tools.preview --channel ID card.json ...` — posts `DiscordCard` JSON files through
  the real layout, to judge a design with the uploaded emoji.

### Scheduled work

- The watched `channel_id -> tournament_id` map reloads on every `tournament.state.changed` (see
  *RabbitMQ*) and in-process after every `rpc.discord.channel.*` write; reloads run one at a time, a
  burst queueing behind the one in flight. `channel_monitor` (`discord.ext.tasks.loop`, every 60
  minutes) is only the fallback: no event announces a finished tournament leaving its 24-hour grace
  (kept so a late upload still lands), and it also repairs an event that was lost.
- Application emoji are re-read from Discord every 10 minutes (and once in `setup_hook`), so an
  upload by the `discord-emoji` job shows up without a restart.
- On `on_ready`, every monitored channel catches up on what it missed: the messages after its rescan
  cursor (`stats.discord_channel.last_scanned_message_id`, at most 500, oldest first), or the last
  500 when it has none. Qualifying attachments are uploaded; stats-service deduplicates their bytes.
- Re-renders of live mix cards wait out a 2 s coalescing window per message (see *Operational
  notes*).
- Tournament voice: a 30 s sweep deletes the channels of `deleting` rows (`VoiceChannelsCog`), and a
  debounced sync of each tournament with voice runs on its events (see *Tournament voice channels*).
- Tournament invitations leave one per 3 s (see *Operational notes*), and the outbox is drained every second.
- `GatewayWatchdog` (`discord.ext.tasks.loop`, every 30 s) proves the gateway session is alive — see
  *Operational notes*.

### Redis realtime

Every `discord_message` status change the bot writes stages the realtime signal of the row's subject
(see *Data owned*); a re-render that only changes `card_json` stages nothing. The bot consumes no
realtime topic.

### Domain events

`DiscordMemberChangedEvent` onto `discord_member_changed`, published straight from the gateway event:
there is no transaction for an outbox row to join, and a lost one is caught up by stats-service's
scheduled subscription sweep.

The transactional outbox carries one thing from this service: the next attempt at a message Discord put
off, a `DiscordCommandEvent` onto its own `discord_commands`, published when the wait is over. The bot
drains the outbox every second like every service that writes to it.

## Data owned

It owns no schema of its own. Everything it touches belongs to another service's domain, and there
are no migrations here — the single Alembic project lives at `backend/migrations/`.

Reads and writes `stats.discord_channel` — the tournament ↔ channel binding behind the watched-channel
map (`rpc.discord.channel.*`) and each channel's rescan cursor — through `DiscordChannelRepository`.
Match-log jobs and failure details are not read by the bot: upload outcomes arrive on the result
event that names their message. See [`../../docs/database_erd.md`](../../docs/database_erd.md).

Reads elsewhere: `workspace.discord_guild_id` (the guild a workspace posts into — the send guard,
`/mix`, `rpc.discord.*`), `workspace.name` / `icon_url` and `tournament.logo_url` (a notification
card's branding), `tournament.discipline`, `custom_game.discipline` and `workspace.disciplines_enabled`
(which game a card is about, and whether to say so), `notification_workspace_config.locale` (the
language of a notification card) and `discord_message` (below).

Reads `tournament.voice_settings` (and writes its `last_synced_at` and `sync_issues`) and owns
`tournament.voice_channel`: what the bot made in Discord, one row per channel and per own category.

Writes `discord_message` — the one state of every message the platform sends on its own behalf
(notification DMs, workspace broadcasts, mix signup and lineup posts). Ownership is split on purpose
and neither half is this service's: **publishers insert** the row in the transaction that decides to
send (`shared/services/discord_messages.py`), with `payload_json` holding what the bot cannot re-read
from a table (a notification's payload; `None` for a mix card, which balancer answers for), and set
`deleting` when they want it gone; **this service updates** it, because it is the only process that
renders the card and hears Discord answer. It writes `status`, `discord_channel_id`, `message_id`,
`error` and `card_json` (its last render, `DiscordCard.model_dump(mode="json")`, which the next
render is compared against; on an unsent invitation, `{"refusals": n}`), and nothing else on the row — never `subject`, never `payload_json`,
never `dedupe_key`, never a new row. The transitions it performs are exactly `pending → posted` (with
the ids, the DM channel for a DM; conditional on the row still being `pending`), `pending → failed`
(with the reason a refusal gives), `pending → pending` (Discord put the message off: `error` says why and
`updated_at` when it is due again), `pending → deleted` (a delete reached the row before its own send
did, so the message is deleted by never being sent) and `deleting → deleted` (the message is gone
from Discord, was already, or had just been sent when the delete landed and was taken straight back
out). Every one of them stages the realtime signal of the row's subject on the same transaction, so
the page showing a mix refetches when its post lands, fails or disappears.

## Dependencies

- **Discord** — gateway WebSocket plus REST, through the `proxy` egress container.
- **RabbitMQ** — every inbound request and the log-upload/result path. Optional: with `RABBITMQ_URL`
  unset the bot still starts and still watches channels, but uploads fail with "RabbitMQ unavailable",
  no card is sent and no directory lookup is served.
- **PostgreSQL** — the tables above; every write through `shared.repository`, a few reads as plain
  `sa.select` (branding, the workspace guild).
- **Redis** — the realtime signal of every `discord_message` change.
- **stats-service** — over the broker only. It is never called over HTTP.
- **identity-service** — over the broker for `rpc.identity.discord_identity` when a card button is pressed.
- **balancer-service** — `rpc.balancer.custom.discord_view` for every mix card the bot renders, plus
  the mix card actions and `/mix`.
- **tournament-service, app-service** — over the broker only, for the card actions.
- **The site and its media** — the lineup picture's map art, role icons and rank badges, fetched over HTTP
  (`PUBLIC_SITE_URL`, the map image URLs the database stores).

## Configuration

`backend/env/discord.env`, layered over `backend/env/common.env` (see the `.example` files). What
actually changes behaviour:

- `DISCORD_TOKEN` — bot token.
- `RABBITMQ_URL` — optional. Unset disables every broker subscriber, the upload path and the
  member-change events.
- `REDIS_URL` — required. Without it, a `discord_message` change never reaches the page showing it.
- `PROXY_TYPE` / `PROXY_IP` / `PROXY_PORT` / `PROXY_USERNAME` / `PROXY_PASSWORD` — egress proxy for all
  Discord traffic, both the gateway connection and attachment downloads.
- `PUBLIC_SITE_URL` — from `common.env`; the base of every link a card or a button reply carries
  (mix board, tournament pages, notification settings, link Discord) and of the role icons and rank
  badges a lineup picture draws.
- `GATEWAY_HEARTBEAT_PATH` — where the watchdog records a live gateway session and where the
  healthcheck reads it back (default `/tmp/discord-worker.alive`). Both ends read this one variable;
  override it only if `/tmp` is not writable.
- `GATEWAY_UNREADY_TIMEOUT_SECONDS` — how long the gateway session may stay down before the process
  exits so Docker restarts it (default `300`).
- `WORKER_METRICS_PORT`, `LOG_LEVEL`, `JSON_LOGGING`, `TRACING_ENABLED`, `OTLP_ENDPOINT` — observability.

### Service authentication

This service holds no service credential: nothing in it calls another service over HTTP, so there is no
service token to mint (identity-service's `SERVICE_CLIENTS` has no discord entry). Acting *for* a user
is the narrow path: the card actions above, for linked accounts only, with that user's own identity
payload. `rpc.discord.*` callers are authorised from the identity the gateway injects.

## Running

```bash
# Local
python main.py

# Dev stack: the workers profile is required.
make dev-up-full                                  # core stack + workers
docker compose --profile workers up -d discord-worker
```

`make dev-up` deliberately does **not** start this service — it sits behind `profiles: ["workers"]` in
`docker-compose.yml`, so the core dev stack comes up without a live Discord connection. Dev runs the
process under `watchfiles` with forced polling; production runs `python main.py` bare with
`restart: always`. Both compose files run the same healthcheck, `python -m src.tools.healthcheck`,
every 30 s: it reads the heartbeat file the watchdog touches *only* while the gateway session is
actually up, so an unhealthy container means the bot has gone deaf — not merely that the interpreter
still runs, which is all the old `python -c "import sys; sys.exit(0)"` ever proved. The probe imports
nothing outside the standard library, so it cannot report a configuration problem as a dead session.

## Operational notes

- **Liveness is self-reported.** A Discord gateway session can die while the process stays up:
  discord.py reconnects on its own, and when that loop stops making progress nothing exits, so
  `restart: always` never fires and every card, DM and `/mix` answer silently stops. `GatewayWatchdog`
  (`src/watchdog.py`) ticks every 30 s and, while the bot is ready *and* its latency is a real number
  (it is `NaN` until the first heartbeat round-trip), touches `GATEWAY_HEARTBEAT_PATH` and sets the
  gauges `discord_gateway_ready` (0/1) and `discord_gateway_latency_seconds` on the metrics port.
  Once the session has been down longer than `GATEWAY_UNREADY_TIMEOUT_SECONDS` it logs an error and
  calls `os._exit(1)` — not `sys.exit` or `bot.close()`, because both unwind through the very
  connection that is already broken and an exception inside a `tasks.loop` is caught and logged by
  discord.py rather than ending the process. The counter restarts from the last live tick, so a
  session that recovers is never killed by the outage before it. Docker's probe only reads the file,
  so a watchdog that never ran looks exactly like a bot that never connected: unhealthy.
- **Identity is cached for 30 s.** A successful `rpc.identity.discord_identity` answer is kept per
  Discord user id (`cachetools.TTLCache`, 2048 entries, process memory). The consequence is the
  trade: an unlink or a deactivation bites within 30 s instead of on the next click. Refusals are
  never cached, so a freshly linked account works immediately, and every action RPC still authorises
  on its own — the cache shortens *who you are*, never *what you may do*.
- **Single replica.** Every replica opens its own Discord gateway session under the same token and
  therefore receives the *same* `on_message` events, so N replicas do N uploads of the same
  attachment; the `_processing_messages` guard is per-process, not a cross-replica lock. The
  projector's coalescing windows are process memory too. The broker side is replica-ready —
  request/reply queues, `discord_commands` and `match_log_result` round-robin (a command and a verdict
  name their row and message), and each replica's own channel-registry queue hears every tournament
  change — but the gateway side is not. Do not scale this service; it is absent from the default
  `PROD_SCALE` set for that reason.
- **Failure handling on `discord_commands`.** A malformed payload (an action other than `send` /
  `delete` included), a command naming a `discord_message` row that no longer exists, a missing
  channel, a channel outside the workspace's guild, a permissions error or a payload Discord refuses
  is `reject`ed straight to `discord_commands.dlq`; an unexpected exception — balancer-service not
  answering the mix view included — is `nack`ed and requeued with the row still `pending`. A row
  with nothing to render (its mix is gone, its lineup's match is already played, its payload fills
  no card) and a DM the recipient cannot receive (DMs closed, no mutual guild, unknown user) are
  `ack`ed instead: no retry changes the outcome, and a notification already exists in the in-app
  inbox. Every refusal that settles the message also writes `failed` and its reason on the row
  first, so the page that asked for it stops waiting. A `delete` Discord refuses is `ack`ed with the
  row left `deleting`: requeueing it would hammer the same refusal. Retries of an unexpected
  exception are RabbitMQ's, with no backoff. A database failure *after* a successful send is logged and `ack`ed,
  never requeued — a second send would post the card twice, while a row stuck at `pending` merely
  reads `lost` once the queue's 5-minute TTL passes.
- **"Not now" is not a refusal.** HTTP 429 that outlasts discord.py's own waiting, error 40003 (opening
  DMs too fast), error 20026 (the bot flagged by the anti-spam system) and a DM that takes over 10 s to
  open (discord.py is sleeping out a limit inside the call) leave the row `pending` and queue the command
  again through the outbox, after the time Discord named or after 60 s, doubled each time. The consumer is
  free meanwhile and a restart loses nothing. The fifth such answer fails the row and rejects the command.
  The queued command carries the moment it is due (`due`), which is also the row's `updated_at`; a command
  that names another moment is a redelivery from before the postponement and is `ack`ed as `stale`. A
  postponed personal DM is checked once more before it goes, like an invitation.
- **Invitations are paced.** A `registration.invite` DM goes to a whole community at once, and a bot that
  opens many DMs quickly gets blocked from opening any. app-service only claims the rows; the bot sends the
  oldest one every 3 s, all communities together, and none while another DM is `pending` or Discord has
  told the bot to wait (some row's `updated_at` is still to come, so a restart keeps to it). Right before sending it asks again whether the invitation still makes sense
  (`shared/services/notification_dms.py`: sign-up closed, tournament or community hidden, archived, already
  registered, muted, Discord account unlinked or changed) and otherwise fails the row with `not sent: <why>`. The table is the queue, so a
  restart goes on where it stopped. Watch a run by the log lines `📩 send discord_message … (registration.invite)`,
  `⏭️ … is not sent`, `⏳ Discord put off …`, or by
  `SELECT status, error, count(*) FROM discord_message WHERE kind = 'registration.invite' GROUP BY 1, 2`.
- **A channel post goes to the workspace's own guild only.** Before rendering a `discord_channel`
  row the bot checks that the channel's guild is the `workspace.discord_guild_id` of the row's
  workspace; a workspace with no guild linked, or a channel id from another guild (the bot sits in
  every workspace's guild), fails the row with "channel is not in the workspace's Discord guild".
  DMs carry no guild and are not checked.
- **Nothing de-duplicates `discord_commands`; the row and the nonce do.** The old 60 s debounce is
  gone — it compared target and body in process memory, which cannot tell a redelivery from a
  deliberate second post. Each case it covered is now guarded where the fact lives: a **redelivered
  command** finds its `discord_message` row past `pending` and is `ack`ed without sending anything
  (the row is the only thing that knows a message was already sent); a **crash between Discord's
  answer and `mark_posted`** leaves the row `pending`, and the redelivered send carries the same
  `nonce` (the row id, with `enforce_nonce`), so Discord answers it with the message the first send
  created instead of a second one; **one event claimed twice** never produces a second command at
  all, because `DiscordMessageRepository.claim` inserts `ON CONFLICT DO NOTHING` on the unique
  `(channel, target, dedupe_key)` in the publisher's own transaction and returns nothing the second
  time; **two notification rows for one event** are prevented a step earlier still, by
  `notify(dedupe_key=…)` returning the existing row instead of writing a second one, which the unique
  `uq_notification_dedupe` holds even between racing writers. A deliberate repeat — a host pressing "post" again — carries no `dedupe_key`, so it
  is a new row and it posts, which the debounce used to swallow.
- **Order between commands for one message is the row's doing, not the broker's.** The command
  subscriber runs up to four deliveries at once (`prefetch_count=4`, each in its own task), so two
  commands naming the same row can be in flight together. What orders them is the state each handler
  reads and writes. A `delete` that finds no `message_id` yet leaves the row `deleting` and deletes
  nothing; the send handler reads that status and closes the row *instead of* sending, so the
  message is deleted by never existing. The last interleaving — a delete reading the row while the
  send is mid-flight — is closed in the database: `mark_posted` is an
  `UPDATE … WHERE id = :id AND status = 'pending'` and reports whether it applied, so a row the
  delete already moved to `deleting` never becomes `posted`. The bot, holding the message it has
  just created, deletes it on the spot and marks the row `deleted`.
- **Edit coalescing lives in the projector.** A `pickup_mix.changed` event schedules a re-render
  per affected row; the first one opens a 2 s window, and when it closes the bot locks the row
  (`get_for_update`), renders the mix as it is *then*, and edits the message only when the render
  differs from the row's `card_json` — then records it. Events cannot land out of order, and A → B →
  A ends on A. One arriving while a flush writes schedules the next window. A row still `pending`
  (its send is on its way) is waited out for up to `EDIT_PENDING_ATTEMPTS` windows (~10 s), then
  the re-render is dropped — the next change renders the whole card anyway; a row past `posted` is
  left alone, and a message found gone closes its row. A picture is only drawn and uploaded when its
  file name (a hash of everything drawn) differs from the one the message shows. A failed render or
  edit is logged and costs that edit only; the windows are process memory, which the
  single-replica rule above makes enough.
- **A verdict has five minutes to land.** `match_log_result` carries a 5-minute TTL; a result that
  expires dead-letters to `match_log_result.dlq` and the message keeps its hand-off reaction only. A
  verdict whose message was deleted (or the bot can no longer see) is acked and logged, never retried.
- **Idempotency belongs to stats-service.** Identical bytes deduplicate within their workspace;
  different bytes under the same filename create different jobs. Reuploading identical bytes
  preserves the existing job's outcome and retry budget; an administrator explicitly retries
  failed or awaiting-link jobs. Filenames and tournament ids never identify a result; the message ids
  it echoes do.
- **History rescan cost.** A (re)connect costs only what each channel missed since its cursor (at
  most 500 messages per channel, all channels concurrently); an admin backfill walks the last 500.
  Each attachment costs one Discord CDN download through the proxy.
- **Two HTTP clients, neither to a service.** `AttachmentClientFactory`
  (`services/attachment_client.py`) fetches a log from Discord's CDN through the egress proxy; the
  bytes reach stats-service over RabbitMQ (`UploadMatchLogEvent`). `src/render` fetches a lineup
  picture's map art, role icons and rank badges directly (3 s timeout, an in-process TTL cache of an
  hour; a picture that fails to load is left out of the drawing, a role icon for the role's name, and
  the post still goes).
