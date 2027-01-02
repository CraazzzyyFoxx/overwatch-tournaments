// Package stream holds the gateway route table for stream-service, translated
// to typed RPC via the shared edge.Dispatcher. The table is data; the
// dispatcher is generic.
//
// The whole /api/v1/streams/* namespace is typed RPC — there is no HTTP
// stream-service to proxy to; unmatched paths get the REST mux's 404 catch-all
// in cmd/gateway/main.go. The one route the tables cannot serve is the multipart
// upload of a broadcast scene file (binary.go).
package stream

import (
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

// publicReadTimeout bounds the public routes' RPC. The spectator read is a Redis hash read
// plus two queries, so the 120s edge default (reserved for writes, imports and
// exports) only means one thing here: during a burst each shed-adjacent call
// pins one of the queue's 64 in-flight slots — and one x-deadline-ms worth of
// stream-svc prefetch — for two minutes after the viewer's tab gave up. Same
// value and same reason as balancer's fastReadTimeout.
const publicReadTimeout = 15 * time.Second

// liveReportTimeout is how long a report of the game's log may wait for a
// worker. The browser gives up after 10 s, but its report stays queued until
// this deadline, and stream-service takes one that comes over 60 s late for the
// same map played again (LIVE_LATE_S).
const liveReportTimeout = 15 * time.Second

// PublicRoutes are the spectator reads: which channels are live for a
// tournament, the POV recordings (Twitch VODs) with the match timestamps
// inside them, per tournament and per encounter, and where the map in play of
// an encounter stood a few minutes ago. Anonymous-friendly, but
// AuthOptional rather than AuthNone: the handlers gate with
// ensure_tournament_viewable, and that gate needs the viewer
// (`c.optional_actor`). Under AuthNone the dispatcher never injects
// data["identity"], so a hidden tournament answered 404 for EVERY viewer —
// including the workspace admin and the preview allowlist who can see the page
// itself. Same mode as every other public tournament read (tournament.routes).
var PublicRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/streams/tournament/{tournament_id}", Queue: "rpc.stream.tournament_streams", Path: []string{"tournament_id"}, AllQuery: true, Auth: edge.AuthOptional, Timeout: publicReadTimeout},
	{Method: "GET", Pattern: "/api/v1/streams/tournament/{tournament_id}/vods", Queue: "rpc.stream.tournament_vods", Path: []string{"tournament_id"}, Auth: edge.AuthOptional, Timeout: publicReadTimeout},
	{Method: "GET", Pattern: "/api/v1/streams/encounter/{encounter_id}/vods", Queue: "rpc.stream.encounter_vods", Path: []string{"encounter_id"}, Auth: edge.AuthOptional, Timeout: publicReadTimeout},
	{Method: "GET", Pattern: "/api/v1/streams/encounter/{encounter_id}/live", Queue: "rpc.stream.encounter_live", Path: []string{"encounter_id"}, Auth: edge.AuthOptional, Timeout: publicReadTimeout},
}

// AdminRoutes carries the operator surfaces:
//
//   - poller health — why nothing is live. The tick swallows every Helix failure
//     so an outage cannot kill the scheduler, which means a broken poller and a
//     working one look identical from outside; this read names the difference.
//     Gated by a GLOBAL stream.read in the handler, not a workspace-scoped one:
//     there is one poller for the whole platform. The ticks read is the same
//     outcome for the last few hundred ticks, under the same gate.
//   - re-poll — force the next heartbeat to run a tick instead of waiting out the
//     configured interval. Gated by stream.update; 202 because the work happens on
//     the poller's own schedule, not in this request.
var AdminRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/streams/health", Queue: "rpc.stream.health", Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/streams/health/ticks", Queue: "rpc.stream.ticks", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/streams/tournament/{tournament_id}/repoll", Queue: "rpc.stream.repoll", Path: []string{"tournament_id"}, Query: []string{"workspace_id"}, Auth: edge.AuthRequired, Success: 202},
}

const (
	// maxCastBody bounds the scene report, the panel's command, the live report
	// of the game's log and the style choice: a handful of short fields each.
	maxCastBody = 4 << 10
	// maxCastStyleBody leaves room for the 256 KB document the worker accepts, so
	// its own error still answers a slightly larger one.
	maxCastStyleBody = 512 << 10
)

// CastPublicRoutes are what an OBS scene page calls: the broadcast's state, the
// style it draws, and the page's own report about OBS. Scene links carry no
// credential, and the handlers never look at the viewer (a hidden tournament is
// masked for everyone), hence AuthNone. Not in PublicCacheableReads: a scene
// re-reads right after a realtime event and must not get the copy from before it.
var CastPublicRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}", Queue: "rpc.stream.cast_state", Path: []string{"workspace_id"}, Auth: edge.AuthNone, Timeout: publicReadTimeout},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/style", Queue: "rpc.stream.cast_current_style", Path: []string{"workspace_id"}, Query: []string{"tournament_id"}, Auth: edge.AuthNone, Timeout: publicReadTimeout},
	{Method: "POST", Pattern: "/api/v1/streams/cast/{workspace_id}/obs", Queue: "rpc.stream.cast_obs", Path: []string{"workspace_id"}, Body: true, MaxBody: maxCastBody, Auth: edge.AuthNone, Success: 204, Timeout: publicReadTimeout},
}

// CastAdminRoutes are the caster panel (cast.control) and the scene style editor
// (cast.style); the worker checks the permission in the path's workspace. The
// invite is for the players of the match and the live report also for its
// captains, whom the worker looks up. The file upload is multipart (binary.go +
// BinaryDocRoutes).
var CastAdminRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/control", Queue: "rpc.stream.cast_control", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/streams/cast/{workspace_id}/control", Queue: "rpc.stream.cast_update", Path: []string{"workspace_id"}, Body: true, MaxBody: maxCastBody, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/invite", Queue: "rpc.stream.cast_invite", Path: []string{"workspace_id", "encounter_id"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/live", Queue: "rpc.stream.cast_live", Path: []string{"workspace_id", "encounter_id"}, Body: true, MaxBody: maxCastBody, Auth: edge.AuthRequired, Success: 204, Timeout: liveReportTimeout},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/styles", Queue: "rpc.stream.cast_styles", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/streams/cast/{workspace_id}/styles", Queue: "rpc.stream.cast_style_create", Path: []string{"workspace_id"}, Body: true, MaxBody: maxCastStyleBody, Auth: edge.AuthRequired, Success: 201},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/styles/{style_id}", Queue: "rpc.stream.cast_style", Path: []string{"workspace_id", "style_id"}, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/streams/cast/{workspace_id}/styles/{style_id}", Queue: "rpc.stream.cast_style_update", Path: []string{"workspace_id", "style_id"}, Body: true, MaxBody: maxCastStyleBody, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/streams/cast/{workspace_id}/styles/{style_id}", Queue: "rpc.stream.cast_style_delete", Path: []string{"workspace_id", "style_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/assets", Queue: "rpc.stream.cast_assets", Path: []string{"workspace_id"}, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/streams/cast/{workspace_id}/assets/{asset_id}", Queue: "rpc.stream.cast_asset_delete", Path: []string{"workspace_id", "asset_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "GET", Pattern: "/api/v1/streams/cast/{workspace_id}/tournaments/{tournament_id}/style", Queue: "rpc.stream.cast_tournament_style", Path: []string{"workspace_id", "tournament_id"}, Auth: edge.AuthRequired},
	{Method: "PUT", Pattern: "/api/v1/streams/cast/{workspace_id}/tournaments/{tournament_id}/style", Queue: "rpc.stream.cast_tournament_style_set", Path: []string{"workspace_id", "tournament_id"}, Body: true, MaxBody: maxCastBody, Auth: edge.AuthRequired},
}

// BinaryDocRoutes documents the multipart upload served by binary.go.
// Documentation-only: keep in sync with the mux.HandleFunc registration in
// cmd/gateway/main.go.
var BinaryDocRoutes = []edge.RouteSpec{
	{Method: "POST", Pattern: "/api/v1/streams/cast/{workspace_id}/assets", Queue: "rpc.stream.cast_asset_upload", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Success: 201, Media: edge.Media{Files: []string{"file"}}},
}
