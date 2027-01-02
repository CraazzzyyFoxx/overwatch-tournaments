package stats

import "github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"

// RecapRoutes are the annual-recap endpoints (src/rpc/recap.py), mounted via the
// ordered edge.Subtree matcher at BOTH /api/v1/recap and /api/v1/recap/: the
// literal GET /recap/cards/{token} is ambiguous with GET /recap/{year}/story under
// the stdlib ServeMux (it would panic at startup on /recap/cards/story), and the
// bare-prefix mount keeps /api/v1/recap from being 301-redirected to the slash form.
// ORDER MATTERS: the literal `cards/{token}` precedes the `{year}/...` routes.
//
// Never added to PublicCacheableReads: every answer is `Cache-Control: private,
// no-store` (the edge default) — the story and an admin preview are per-viewer and
// the community/catalog depend on the viewer's identity and the Moscow-time phase.
// Path values reach the worker verbatim as strings (data["year"], data["token"]);
// query values as one-element lists (data["query"]["scope"] == ["all"]).
var RecapRoutes = []edge.RouteSpec{
	{Method: "GET", Pattern: "/api/v1/recap", Queue: "rpc.stats.recap.catalog", Auth: edge.AuthOptional},
	{Method: "GET", Pattern: "/api/v1/recap/cards/{token}", Queue: "rpc.stats.recap.card", Path: []string{"token"}, Auth: edge.AuthNone},
	{Method: "GET", Pattern: "/api/v1/recap/{year}/story", Queue: "rpc.stats.recap.story", Path: []string{"year"}, Query: []string{"scope", "player_id"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "GET", Pattern: "/api/v1/recap/{year}/community", Queue: "rpc.stats.recap.community", Path: []string{"year"}, Query: []string{"scope"}, Auth: edge.AuthOptional},
	{Method: "POST", Pattern: "/api/v1/recap/{year}/cards", Queue: "rpc.stats.recap.publish", Path: []string{"year"}, Query: []string{"scope", "kind"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/recap/{year}/cards", Queue: "rpc.stats.recap.revoke", Path: []string{"year"}, Query: []string{"scope", "kind"}, Auth: edge.AuthRequired, SessionOnly: true},
}
