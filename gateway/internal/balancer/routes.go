// Package balancer holds the gateway route table for balancer-service,
// translated to typed RPC via the shared edge.Dispatcher. The table is data; the
// dispatcher is generic. Specific patterns here win over the /api/v1/balancer
// reverse proxy by ServeMux specificity, so endpoints cut over to RPC
// incrementally (the rest still proxies to balancer-service until decommission).
//
// External paths use the clean /api/v1/balancer/* scheme. The worker's RPC queues
// are path-independent, so the legacy doubled /api/v1/balancer/balancer/* (FastAPI
// root_path + admin router prefix) is gone. Un-migrated balancer endpoints still
// proxy to balancer-service on their original paths.
package balancer

import (
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

// Per-route RPC timeouts for the cheap point reads below. The 120s edge
// default exists for heavy balancer computations; config reads and draft
// board/status polling are indexed point lookups that should fail fast
// instead of pinning worker prefetch slots during an incident.
const fastReadTimeout = 15 * time.Second

// The synchronous balance answers inside the request, so its deadline must
// outlast the worker's own 60s solver clamp (SYNC_TIME_LIMIT_MS) plus payload
// serialization — and still fail before the blanket 120s edge default, so a
// wedged solve releases the prefetch slot rather than holding it to the end.
const syncBalanceTimeout = 90 * time.Second

// ingestStatusTimeout covers one lookup per linked account at the game source (a few seconds each, a handful at a
// time) for a whole roster; the answer is cached 15 minutes per account.
const ingestStatusTimeout = 30 * time.Second

// PublicRoutes need no auth (mirrors GET /config in src/routes/balancer.py).
var PublicRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/config", Queue: "rpc.balancer.config", Query: []string{"discipline"}, Auth: edge.AuthNone, Timeout: fastReadTimeout},
}

// AdminRoutes are the workspace-scoped admin balancer endpoints from
// src/routes/admin/balancer.py. The router-level require_admin_panel_access()
// gate + per-endpoint workspace RBAC are enforced in the worker; the gateway only
// injects the resolved identity (AuthRequired). The teams-import multipart upload
// is handled separately (binary.go).
var AdminRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/config", Queue: "rpc.balancer.admin.tournament_config_get", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/config", Queue: "rpc.balancer.admin.tournament_config_upsert", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/summary", Queue: "rpc.balancer.admin.tournament_summary_get", IDParam: "tournament_id", Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/balance", Queue: "rpc.balancer.admin.balance_get", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/balance", Queue: "rpc.balancer.admin.balance_save", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/balances/{balance_id}/export", Queue: "rpc.balancer.admin.balance_export", IDParam: "balance_id", Auth: edge.AuthRequired},
	// Rank-only re-export: updates the ranks of players the balance already
	// materialized, without touching the teams (so a live bracket survives).
	{Method: "POST", Pattern: "/api/v1/balancer/balances/{balance_id}/export-ranks", Queue: "rpc.balancer.admin.balance_ranks_export", IDParam: "balance_id", Auth: edge.AuthRequired},
	// Materialize pre-formed registered teams (docs/plans/2026-08-20-team-registration.md §5).
	// `Body: true` carries the optional `team_ids` narrowing; an empty body exports
	// every complete team. Unlike balance_export this refuses when standings exist
	// for teams it does not own, so it cannot silently invalidate a live bracket.
	{Method: "POST", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/registered-teams/export", Queue: "rpc.balancer.teams.export_registered", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/config", Queue: "rpc.balancer.admin.workspace_config_get", IDParam: "workspace_id", Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/config", Queue: "rpc.balancer.admin.workspace_config_upsert", IDParam: "workspace_id", Body: true, Auth: edge.AuthRequired},
	// The mix ranker's knobs and its hidden-rating rebuild. The upsert and the
	// rebuild replay the workspace's whole mix history, so they keep the default
	// timeout rather than the fast-read one.
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/ranker", Queue: "rpc.balancer.admin.workspace_ranker_get", IDParam: "workspace_id", Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/ranker", Queue: "rpc.balancer.admin.workspace_ranker_upsert", IDParam: "workspace_id", Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/ranker/rebuild", Queue: "rpc.balancer.admin.workspace_ranker_rebuild", IDParam: "workspace_id", Auth: edge.AuthRequired},
}

// RosterRoutes are the workspace roster, its rank layers, and custom games (mixes).
var RosterRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/players", Queue: "rpc.balancer.players.list", Path: []string{"workspace_id"}, AllQuery: true, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/players/summary", Queue: "rpc.balancer.players.summary", Path: []string{"workspace_id"}, AllQuery: true, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/players", Queue: "rpc.balancer.players.upsert", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// One route for both rank layers: the body's `scope` picks workspace canon or
	// the caller's own book. A foreign author is never writable, so it is not a
	// path segment -- reading somebody else's book is a query param on the list.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/players/{member_id}/ranks", Queue: "rpc.balancer.players.set_ranks", IDParam: "member_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Read-only admin rank overview: every rank value of every workspace member,
	// one flat row per value. AllQuery because the filter set is wide (repeated
	// ?layer=/?role=/?author_user_id=) and entirely server-side.
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/ranks", Queue: "rpc.balancer.ranks.list", Path: []string{"workspace_id"}, AllQuery: true, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/players/authors", Queue: "rpc.balancer.players.authors", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	// The mix reads (list, stats, one mix, matches, rotation) need no account: a mix
	// screen is a lobby board a host reads out to players who may not hold one here
	// at all, and the ranks on it are the host's own book, resolved from the mix's
	// host_user_id. AuthOptional all the same: the worker answers for a hidden
	// community's mixes to its members only, and the single-mix read adds the
	// signed-in viewer's own remembered bot lobby region. Every write below stays
	// AuthRequired plus host-or-co-host in the worker. That check is by account, yet
	// the writes are not SessionOnly: the API docs offer running mixes to keys, of
	// which the worker also asks the custom_game.* scope. Only the player's own seat
	// (/me) is.
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games", Queue: "rpc.balancer.custom.list", Path: []string{"workspace_id"}, Query: []string{"discipline", "status", "q", "limit", "before_id"}, Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games", Queue: "rpc.balancer.custom.create", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Workspace-wide mix scoreboard, not a per-game read. ServeMux precedence
	// already gives this literal segment the win over {game_id} whatever the
	// order; it is listed above that row so the table reads the same way.
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/stats", Queue: "rpc.balancer.custom.stats", Path: []string{"workspace_id"}, AllQuery: true, Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	// The profile's mix block. AuthOptional: a hidden community asked for by id answers its members only, and a missing
	// workspace_id means every community, not the credential's own.
	{Method: "GET", Pattern: "/api/v1/balancer/players/{player_id}/mixes", Queue: "rpc.balancer.custom.player_record", Path: []string{"player_id"}, Query: []string{"workspace_id", "discipline"}, Auth: edge.AuthOptional, NoWorkspaceFill: true, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/custom-games/{custom_game_id}", Queue: "rpc.balancer.custom.get", IDParam: "custom_game_id", Query: []string{"workspace_id"}, Auth: edge.AuthOptional, NoWorkspaceFill: true, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/roster", Queue: "rpc.balancer.custom.update_roster", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/name", Queue: "rpc.balancer.custom.rename", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/start", Queue: "rpc.balancer.custom.set_start", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/players/{workspace_member_id}", Queue: "rpc.balancer.custom.update_player", IDParam: "game_id", Path: []string{"workspace_id", "workspace_member_id"}, Body: true, Auth: edge.AuthRequired},
	// Whole-lineup participation write: the rotation hint moves several rows at
	// once, and one request keeps them in one transaction (and one realtime signal).
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/players", Queue: "rpc.balancer.custom.set_participation", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/team-names", Queue: "rpc.balancer.custom.set_team_names", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/points-per-win", Queue: "rpc.balancer.custom.set_points_per_win", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/next-map", Queue: "rpc.balancer.custom.set_next_map", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/lobby-code", Queue: "rpc.balancer.custom.set_lobby_code", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Host-only: have the game's bot open the in-game lobby for the lobby's live match; its join code becomes the
	// lobby code. The worker waits on the game source, so this keeps the default (long) deadline.
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/bot-lobby", Queue: "rpc.balancer.custom.create_bot_lobby", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Per roster row, whether the player's own client uploads their matches (what the by-players match search needs).
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/ingest-status", Queue: "rpc.balancer.custom.ingest_status", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: ingestStatusTimeout},
	// The pager itself: which balance option the mix shows every viewer.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/variant", Queue: "rpc.balancer.custom.set_variant_index", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/post", Queue: "rpc.balancer.custom.post_discord", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// The mix's voice channels and the voices it may pick from (host-or-co-host).
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/voice", Queue: "rpc.balancer.custom.set_voice_channels", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/voice/options", Queue: "rpc.balancer.custom.voice_options", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	// Moving people: into the team voices, and back to the general one.
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/voice/move", Queue: "rpc.balancer.custom.voice_move", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/voice/return", Queue: "rpc.balancer.custom.voice_return", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// The player's own seat. One pattern, four verbs: read it, take it, drop it,
	// re-role it. AuthRequired because the worker authorizes the clicker (the bot
	// forwards the linked account's identity the same way the site does); the
	// worker, not this table, decides whether signup is open.
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me", Queue: "rpc.balancer.custom.self_get", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, SessionOnly: true, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me", Queue: "rpc.balancer.custom.self_join", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me", Queue: "rpc.balancer.custom.self_leave", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "PATCH", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me", Queue: "rpc.balancer.custom.self_update", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// The player's own away switch (spec §7.4): gated like a role edit minus the host's switch.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me/away", Queue: "rpc.balancer.custom.self_away", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// Host-only: whether players may seat themselves at all, and whether a
	// seated one may re-order their own roles.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/self-service", Queue: "rpc.balancer.custom.set_self_service", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Host-only: the hero ban preset a Start opens a room on (spec §4.3).
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/ban-preset", Queue: "rpc.balancer.custom.set_ban_preset", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// Host-only: how the lobbies form teams by default and the draft's pick clock (spec §4.3).
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/draft-settings", Queue: "rpc.balancer.custom.set_draft_settings", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// A lobby's captain draft (spec §9.2-9.5): seed one lobby, split the pool over every lobby, replace a captain,
	// add a waiting player. The draft itself runs on /api/v1/balancer/draft/sessions/{session_id}/...
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/draft", Queue: "rpc.balancer.custom.draft_seed", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/draft/split", Queue: "rpc.balancer.custom.draft_split", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/draft/captain", Queue: "rpc.balancer.custom.draft_captain", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/draft/players", Queue: "rpc.balancer.custom.draft_add_player", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// One click: open signup AND post the card that announces it. A separate
	// "open" write would let a host post a card whose buttons refuse everybody.
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/signup", Queue: "rpc.balancer.custom.post_signup", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// A finished mix's summary: one message, replaced when it is posted again.
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/summary", Queue: "rpc.balancer.custom.post_summary", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	// The host's undo: one of the mix's own Discord messages, by the id the
	// board got in `discord_posts`. The worker checks the row really is this
	// mix's before the bot is asked to delete anything.
	{Method: "DELETE", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/posts/{post_id}", Queue: "rpc.balancer.custom.delete_discord_post", IDParam: "game_id", Path: []string{"workspace_id", "post_id"}, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/host", Queue: "rpc.balancer.custom.transfer_host", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/co-hosts", Queue: "rpc.balancer.custom.add_co_host", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/co-hosts/{co_host_user_id}", Queue: "rpc.balancer.custom.remove_co_host", IDParam: "game_id", Path: []string{"workspace_id", "co_host_user_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/balance", Queue: "rpc.balancer.custom.balance", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// One lobby or two. 1->2 opens an empty lobby B; 2->1 deletes it and frees
	// every pin, since a pin to a lobby the mix no longer runs would quietly
	// exclude that player from the next balance.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/lobbies", Queue: "rpc.balancer.custom.set_lobby_count", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// A lobby's match: Start opens it on the shown lineup (and splits the team voices), Cancel throws it away; the
	// result is /outcome.
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/match/start", Queue: "rpc.balancer.custom.start_match", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/match/cancel", Queue: "rpc.balancer.custom.cancel_match", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/outcome", Queue: "rpc.balancer.custom.record_outcome", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/teams/swap", Queue: "rpc.balancer.custom.swap_seats", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	// "Make captain": one seat of the lobby's shown option wears the crown.
	{Method: "PUT", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/captain", Queue: "rpc.balancer.custom.set_captain", IDParam: "game_id", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/matches", Queue: "rpc.balancer.custom.match_history", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	{Method: "DELETE", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/matches/{match_id}", Queue: "rpc.balancer.custom.undo_match", IDParam: "game_id", Path: []string{"workspace_id", "match_id"}, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/rotation", Queue: "rpc.balancer.custom.rotation", IDParam: "game_id", Path: []string{"workspace_id"}, AllQuery: true, Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/close", Queue: "rpc.balancer.custom.close", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}", Queue: "rpc.balancer.custom.hard_delete", IDParam: "game_id", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	// The mix solver knobs are the host's, not the mix's, so they carry no
	// workspace segment: one account, one set of preferences, every mix it
	// hosts. {workspace_id} would imply a per-workspace copy that does not exist.
	{Method: "GET", Pattern: "/api/v1/balancer/me/mix-preferences", Queue: "rpc.balancer.prefs.get", Auth: edge.AuthRequired, SessionOnly: true, Timeout: fastReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/balancer/me/mix-preferences", Queue: "rpc.balancer.prefs.upsert", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
}

// JobRoutes are the authenticated public job API reads (status poll + result)
// from src/routes/balancer.py, plus the tournament balance trigger. job_id is a
// uuid hex string (not int).
//
// The tournament trigger carries NO player payload: the xv-1 input is built
// server-side from shared.services.roster, the same engine the draft reads, so
// the browser can no longer hand the algorithm a different set of ranks than
// the draft sees. The multipart upload route (binary.go) stays for the
// bring-your-own-file case; the SSE stream is not migrated (dead code —
// progress flows over the WS topic).
var JobRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/jobs/{job_id}", Queue: "rpc.balancer.jobs.status", IDParam: "job_id", Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/jobs/{job_id}/result", Queue: "rpc.balancer.jobs.result", IDParam: "job_id", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/tournaments/{tournament_id}/balance", Queue: "rpc.balancer.jobs.create_for_tournament", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Body: true, Auth: edge.AuthRequired, Success: 202},
	// Synchronous twin of the trio above, for API clients: the whole pool rides
	// in the body, the teams come back in the response. No job id, no polling,
	// no realtime topic — and no workspace read either, so `workspace_id` is
	// here purely as the authorization scope.
	{Method: "POST", Pattern: "/api/v1/balancer/balance", Queue: "rpc.balancer.balance", Query: []string{"workspace_id", "discipline"}, Body: true, Auth: edge.AuthRequired, Timeout: syncBalanceTimeout},
}

// DraftReadRoutes are the public draft spectating reads, from
// src/routes/admin/draft.py. AuthOptional: a hidden tournament's draft, or a
// mix's of a hidden community, is read by whoever may see its owner.
var DraftReadRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/draft", Queue: "rpc.balancer.draft.tournament_board", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}", Queue: "rpc.balancer.draft.session_get", IDParam: "session_id", Auth: edge.AuthOptional, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/board", Queue: "rpc.balancer.draft.session_board", IDParam: "session_id", Auth: edge.AuthOptional, Timeout: fastReadTimeout},
}

// DraftRoutes are the authenticated draft endpoints: suggestions (draft-session
// read), admin lifecycle (keyed by session_id; tournament-only admin keyed by
// tournament_id), and pick actions (keyed by pick_id). Permissions + captain
// identity for /select are enforced in the worker. The path segments
// (tournaments/sessions/picks) are distinct, so no subtree matcher is needed.
var DraftRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/suggestions", Queue: "rpc.balancer.draft.suggestions", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/feasibility", Queue: "rpc.balancer.draft.feasibility", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/picks/{pick_id}/options", Queue: "rpc.balancer.draft.pick_options", IDParam: "pick_id", Auth: edge.AuthRequired, SessionOnly: true},
	// Team-scoped draft reads: the fit column and the captain's private pick
	// queue. The worker gates each on "this team's captain OR a workspace
	// permission", so neither is on the public board. The organizer journal is
	// session-scoped and workspace-gated.
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/fit", Queue: "rpc.balancer.draft.team_fit", IDParam: "session_id", Path: []string{"team_id"}, Auth: edge.AuthRequired, SessionOnly: true, Timeout: fastReadTimeout},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue", Queue: "rpc.balancer.draft.queue_get", IDParam: "session_id", Path: []string{"team_id"}, Auth: edge.AuthRequired, SessionOnly: true, Timeout: fastReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue", Queue: "rpc.balancer.draft.queue_set", IDParam: "session_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/journal", Queue: "rpc.balancer.draft.journal", IDParam: "session_id", Query: []string{"limit"}, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/players/{player_id}/roles", Queue: "rpc.balancer.draft.player_role_edit", IDParam: "player_id", Path: []string{"session_id"}, Body: true, Auth: edge.AuthRequired},
	// tournament-only admin
	{Method: "GET", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions", Queue: "rpc.balancer.draft.session_list", IDParam: "tournament_id", Query: []string{"formation_node_id"}, Auth: edge.AuthRequired, Timeout: fastReadTimeout},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions", Queue: "rpc.balancer.draft.session_create", IDParam: "tournament_id", Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}", Queue: "rpc.balancer.draft.session_delete", IDParam: "session_id", Path: []string{"tournament_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}/seed", Queue: "rpc.balancer.draft.seed", IDParam: "session_id", Path: []string{"tournament_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}", Queue: "rpc.balancer.draft.session_patch", IDParam: "session_id", Path: []string{"tournament_id"}, Body: true, Auth: edge.AuthRequired},
	// lifecycle, for a tournament's draft and a mix lobby's alike: the worker authorizes on the session's own owner.
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/start", Queue: "rpc.balancer.draft.start", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/pause", Queue: "rpc.balancer.draft.pause", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/resume", Queue: "rpc.balancer.draft.resume", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/cancel", Queue: "rpc.balancer.draft.cancel", IDParam: "session_id", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/rollback", Queue: "rpc.balancer.draft.rollback", IDParam: "session_id", Body: true, BodyOptional: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}/export", Queue: "rpc.balancer.draft.export", IDParam: "session_id", Path: []string{"tournament_id"}, Auth: edge.AuthRequired},
	// Rank-only re-export: leaves the exported teams in place, refreshes their ranks.
	{Method: "POST", Pattern: "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}/export-ranks", Queue: "rpc.balancer.draft.export_ranks", IDParam: "session_id", Path: []string{"tournament_id"}, Auth: edge.AuthRequired},
	// pick actions
	{Method: "POST", Pattern: "/api/v1/balancer/draft/picks/{pick_id}/select", Queue: "rpc.balancer.draft.pick_select", IDParam: "pick_id", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/picks/{pick_id}/autopick", Queue: "rpc.balancer.draft.pick_autopick", IDParam: "pick_id", Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/picks/{pick_id}/extend", Queue: "rpc.balancer.draft.pick_extend", IDParam: "pick_id", Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/picks/{pick_id}/override", Queue: "rpc.balancer.draft.pick_override", IDParam: "pick_id", Body: true, Auth: edge.AuthRequired},
	// draft room chat, on the shared chat tables
	// (docs/plans/2026-09-21-shared-room-chat.md). Same six-endpoint shape as
	// the pre-game room, keyed by the SESSION: a re-seed is a different draft
	// and a different conversation. The history read is AuthOptional rather
	// than AuthRequired — a draft is a show and spectators read it by default,
	// anonymous ones included — while every write stays AuthRequired.
	{Method: "GET", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat", Queue: "rpc.balancer.draft.chat_history", IDParam: "session_id", AllQuery: true, Auth: edge.AuthOptional},
	{Method: "POST", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat", Queue: "rpc.balancer.draft.chat_post", IDParam: "session_id", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat/{message_id}", Queue: "rpc.balancer.draft.chat_delete", IDParam: "session_id", Path: []string{"message_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat/settings", Queue: "rpc.balancer.draft.chat_settings", IDParam: "session_id", Body: true, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat/mutes/{target_user_id}", Queue: "rpc.balancer.draft.chat_mute_set", IDParam: "session_id", Path: []string{"target_user_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/balancer/draft/sessions/{session_id}/chat/mutes/{target_user_id}", Queue: "rpc.balancer.draft.chat_mute_clear", IDParam: "session_id", Path: []string{"target_user_id"}, Auth: edge.AuthRequired},
}
