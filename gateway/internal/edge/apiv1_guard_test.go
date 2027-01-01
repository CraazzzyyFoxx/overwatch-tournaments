package edge_test

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/app"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/balancer"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/discord"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/identity"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stats"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stream"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/tournament"
)

// errCaller stands in for the RPC client; routing assertions never need a real
// reply (the cases we check resolve before any RPC call).
type errCaller struct{}

func (errCaller) Call(_ context.Context, _ string, _ []byte) ([]byte, error) {
	return nil, context.Canceled
}

// assertGuard fails unless method+path is answered by the "/" catch-all 404.
func assertGuard(t *testing.T, base, method, path string) {
	t.Helper()
	req, _ := http.NewRequest(method, base+path, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	if route := resp.Header.Get("X-Route"); resp.StatusCode != http.StatusNotFound || route != "guard" {
		t.Fatalf("%s %s: got route=%q status=%d, want the 404 guard", method, path, route, resp.StatusCode)
	}
}

// buildGuardedMux mirrors gateway/cmd/gateway/main.go's whole REST wiring on
// ONE mux, which is what main.go does. Building it must NOT panic — a ServeMux
// pattern conflict would crash the gateway at startup, and nothing else in the
// suite would catch it.
//
// Every domain is here on purpose. auth, analytics, balancer, streams,
// notifications and announcements used to sit beside the version with a guard
// each, and each had its own test mux — so a pattern that conflicted ACROSS two
// domains (now all under /api/v1/) was unreachable by any test. Folding them
// into the version folded the four muxes into this one.
//
// Anything no typed route claims must hit the "/" catch-all guard (404), as
// in main.go. Legacy spellings reach it the same way because `apiver`
// rewrites them onto /api/v1/... before routing.
func buildGuardedMux(t *testing.T) *http.ServeMux {
	t.Helper()
	d := edge.New(errCaller{}, slog.New(slog.NewTextHandler(io.Discard, nil)), nil)
	mux := http.NewServeMux()
	d.Register(mux, tournament.PublicReadRoutes)
	d.Register(mux, tournament.AdminCrudRoutes)
	d.Register(mux, tournament.AdminMiscRoutes)
	d.Register(mux, tournament.DashboardRoutes)
	d.Register(mux, tournament.RegistrationAdminRoutes)
	d.Register(mux, tournament.IntegrationsRoutes)
	d.Register(mux, tournament.PublicWriteRoutes)
	d.Register(mux, tournament.ScrimRoutes)
	mux.Handle("/api/v1/division-grids/", d.Subtree(tournament.DivisionGridRoutes))
	mux.Handle("/api/v1/admin/stages/", d.Subtree(tournament.StageSubtreeRoutes))
	// app-service typed routes (reads + workspace/metadata/users admin).
	// Registering these must NOT panic — /users/{name} vs stats' /users/{id}/...
	// is the case that would conflict.
	d.Register(mux, app.ReadRoutes)
	d.Register(mux, app.WorkspaceWriteRoutes)
	d.Register(mux, app.MetadataAdminRoutes)
	d.Register(mux, app.UsersAdminRoutes)
	d.Register(mux, app.NotificationRoutes)
	d.Register(mux, app.AnnouncementPublicRoutes)
	d.Register(mux, app.AnnouncementAdminRoutes)
	d.Register(mux, app.NotificationAdminRoutes)
	d.Register(mux, app.NotificationUserAdminRoutes)
	// stats domains folded into /api/v1, plus the public player statistics/profile
	// reads and the achievements get subtree (/{id}/users vs /user/{user_id}
	// ambiguity). The achievement-rule admin subtree mounts at the shared
	// /api/v1/admin/ws/ prefix; tournament's balancer-statuses routes there are
	// more specific and win, so registering both must not panic.
	d.Register(mux, stats.Routes)
	d.Register(mux, stats.PublicReadRoutes)
	mux.Handle("/api/v1/achievements/", d.Subtree(stats.AchievementsSubtreeRoutes))
	mux.Handle("/api/v1/recap", d.Subtree(stats.RecapRoutes))
	mux.Handle("/api/v1/recap/", d.Subtree(stats.RecapRoutes))
	mux.Handle("/api/v1/admin/ws/", d.Subtree(stats.AchievementAdminRoutes))
	// discord-svc: the discord-channel routes share /api/v1/admin/tournaments/{id}/...
	// with the tournament admin routes, and the pickers share
	// /api/v1/workspaces/{workspace_id}/... with app's workspace routes (distinct leaves).
	d.Register(mux, discord.Routes)
	// Binary/multipart handlers (registering them must not conflict with the
	// workspace member routes or the get-by-id routes).
	anonymous := func(*http.Request) (map[string]any, bool, error) { return nil, false, nil }
	bin := app.NewBinary(errCaller{}, anonymous, anonymous, slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux.HandleFunc("POST /api/v1/workspaces/{id}/icon", bin.IconUpload)
	mux.HandleFunc("DELETE /api/v1/workspaces/{id}/icon", bin.IconDelete)
	mux.HandleFunc("POST /api/v1/assets/{asset_type}/{slug}", bin.AssetUpload)
	mux.HandleFunc("DELETE /api/v1/assets/{asset_type}/{slug}", bin.AssetDelete)
	mux.HandleFunc("GET /api/v1/matches/{match_id}/log", bin.MatchLog)
	mux.HandleFunc("POST /api/v1/admin/users/{id}/avatar", bin.UserAvatarUpload)
	pbin := stats.NewBinary(errCaller{}, func(*http.Request) (map[string]any, bool, error) { return nil, false, nil },
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux.HandleFunc("POST /api/v1/admin/logs/upload", pbin.AdminLogsUpload)
	// balancer-worker: public config + admin balance/config + draft + jobs.
	d.Register(mux, balancer.PublicRoutes)
	d.Register(mux, balancer.AdminRoutes)
	d.Register(mux, balancer.RosterRoutes)

	d.Register(mux, balancer.DraftReadRoutes)
	d.Register(mux, balancer.DraftRoutes)
	d.Register(mux, balancer.JobRoutes)
	bbin := balancer.NewBinary(errCaller{}, func(*http.Request) (map[string]any, bool, error) { return nil, false, nil },
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux.HandleFunc("POST /api/v1/balancer/tournaments/{tournament_id}/teams/import", bbin.TeamsImport)
	mux.HandleFunc("POST /api/v1/balancer/jobs", bbin.JobCreate)
	mux.HandleFunc("POST /api/v1/lobby-bot/callback/{token}", bbin.LobbyCallback)
	mux.HandleFunc("POST /api/v1/lobby-bot/callback/{token}/settings", bbin.LobbyCallbackSettings)
	// stream-svc: the repoll route nests under the read route's {tournament_id}.
	d.Register(mux, stream.PublicRoutes)
	d.Register(mux, stream.AdminRoutes)
	d.Register(mux, stream.CastPublicRoutes)
	d.Register(mux, stream.CastAdminRoutes)
	sbin := stream.NewBinary(errCaller{}, anonymous, slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux.HandleFunc("POST /api/v1/streams/cast/{workspace_id}/assets", sbin.CastAssetUpload)
	// identity-svc: the rbac users/{user_id} vs users/assign-role patterns are
	// what would conflict under ServeMux.
	h := identity.NewHandler(errCaller{}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	mux.HandleFunc("POST /api/v1/auth/validate", h.Validate)
	mux.HandleFunc("POST /api/v1/auth/login", h.Login)
	mux.HandleFunc("GET /api/v1/auth/sessions", h.Sessions)
	mux.HandleFunc("DELETE /api/v1/auth/sessions/{id}", h.RevokeSession)
	mux.HandleFunc("GET /api/v1/auth/me", h.Me)
	mux.HandleFunc("PATCH /api/v1/auth/me", h.UpdateMe)
	mux.HandleFunc("GET /api/v1/auth/oauth/connections", h.OAuthConnections)
	mux.HandleFunc("GET /api/v1/auth/oauth/{provider}/url", h.OAuthURL)
	mux.HandleFunc("GET /api/v1/auth/api-keys", h.ListApiKeys)
	mux.HandleFunc("PATCH /api/v1/auth/api-keys/{id}", h.UpdateApiKey)
	// RBAC admin.
	mux.HandleFunc("GET /api/v1/auth/rbac/permissions", h.RbacListPermissions)
	mux.HandleFunc("POST /api/v1/auth/rbac/permissions", h.RbacCreatePermission)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/permissions/{permission_id}", h.RbacDeletePermission)
	mux.HandleFunc("GET /api/v1/auth/rbac/roles", h.RbacListRoles)
	mux.HandleFunc("POST /api/v1/auth/rbac/roles", h.RbacCreateRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/roles/{role_id}", h.RbacGetRole)
	mux.HandleFunc("PATCH /api/v1/auth/rbac/roles/{role_id}", h.RbacUpdateRole)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/roles/{role_id}", h.RbacDeleteRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/users", h.RbacListAuthUsers)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/assign-role", h.RbacAssignRole)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/remove-role", h.RbacRemoveRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/users/{user_id}", h.RbacGetAuthUser)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/users/{user_id}", h.RbacDeleteAuthUser)
	mux.HandleFunc("GET /api/v1/auth/rbac/users/{user_id}/roles", h.RbacGetUserRoles)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/{user_id}/linked-players", h.RbacAssignLinkedPlayer)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/users/{user_id}/linked-players/{player_id}", h.RbacRemoveLinkedPlayer)
	mux.HandleFunc("GET /api/v1/auth/rbac/oauth-connections", h.RbacListOAuthConnections)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/oauth-connections/{connection_id}", h.RbacDeleteOAuthConnection)
	mux.HandleFunc("GET /api/v1/auth/rbac/sessions", h.RbacListSessions)
	// Player linking.
	mux.HandleFunc("POST /api/v1/auth/player/link", h.PlayerLink)
	mux.HandleFunc("DELETE /api/v1/auth/player/unlink/{player_id}", h.PlayerUnlink)
	mux.HandleFunc("GET /api/v1/auth/player/linked", h.PlayerLinked)
	mux.HandleFunc("POST /api/v1/auth/player/merge-request/{player_id}", h.PlayerRequestMerge)
	// Avatar (multipart). `identityBin`, not `bin`: app.NewBinary already owns
	// that name above, and both now register on the same mux.
	identityBin := identity.NewBinary(h, nil)
	mux.HandleFunc("POST /api/v1/auth/me/avatar", identityBin.AvatarSet)
	mux.HandleFunc("DELETE /api/v1/auth/me/avatar", identityBin.AvatarDelete)
	// Unmatched paths fall to the "/" catch-all (404), as in main.go.
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("X-Route", "guard")
		w.WriteHeader(http.StatusNotFound)
	})
	return mux
}

func TestApiV1Guard_NoConflictAndUnmatched404(t *testing.T) {
	mux := buildGuardedMux(t) // panics here on any ServeMux pattern conflict
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, c := range []struct{ name, method, path string }{
		{"unknown top-level api path", "GET", "/api/v1/does-not-exist"},
		{"deep unmatched tournament path", "GET", "/api/v1/tournaments/123/nope"},
		{"unknown deep api path hits guard", "GET", "/api/v1/nonexistent-xyz"},
	} {
		t.Run(c.name, func(t *testing.T) { assertGuard(t, srv.URL, c.method, c.path) })
	}
}

// A new /api/v1/admin/... path is only reachable if it is in a table main.go
// registers — otherwise the 404 guard answers and the feature is dead
// on arrival with no compile error to warn anyone. These ride the existing
// AdminMiscRoutes table, and this pins that they actually made it onto the mux.
func TestApiV1Guard_MatchSurfaceRoutesAreRegistered(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, path := range []string{
		"/api/v1/admin/encounter-reports?workspace_id=1",
		"/api/v1/admin/encounter-reports/stats?workspace_id=1",
		"/api/v1/admin/matches?workspace_id=1",
		// The collection must not swallow this as an id, nor the id pattern
		// shadow the collection.
		"/api/v1/admin/matches/42?workspace_id=1",
		// The per-tournament report-form config sits under the {tournament_id}
		// prefix shared with finish/status/schedule/preview-access.
		"/api/v1/admin/tournaments/7/report-form",
	} {
		t.Run(path, func(t *testing.T) {
			resp, err := http.Get(srv.URL + path)
			if err != nil {
				t.Fatalf("GET %s: %v", path, err)
			}
			defer resp.Body.Close()
			if route := resp.Header.Get("X-Route"); route == "guard" {
				t.Fatalf("GET %s hit the 404 guard — the route is not registered", path)
			}
		})
	}
}

// Notifications and announcements ride their own tables
// (app.NotificationRoutes / app.AnnouncementPublicRoutes /
// app.AnnouncementAdminRoutes, docs/plans/2026-09-07-notifications.md). A
// missing main.go registration leaves every path at the 404 guard — the feature dead on
// arrival with no compile error. The bare admin collection must also keep its
// own pattern instead of being read as an {id}.
func TestApiV1Guard_NotificationRoutesAreRegistered(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, c := range []struct{ method, path string }{
		{"GET", "/api/v1/notifications"},
		{"POST", "/api/v1/notifications/read"},
		{"POST", "/api/v1/notifications/delete"},
		{"GET", "/api/v1/announcements/active"},
		{"GET", "/api/v1/admin/announcements?workspace_id=1"},
		// The {id} routes are PATCH/DELETE only: a GET here belongs to the
		// guard, which is why the method travels with the path.
		{"PATCH", "/api/v1/admin/announcements/42"},
		{"DELETE", "/api/v1/admin/announcements/42"},
		{"GET", "/api/v1/admin/notifications?workspace_id=1"},
		{"POST", "/api/v1/admin/notifications/retire"},
	} {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			req, _ := http.NewRequest(c.method, srv.URL+c.path, nil)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", c.method, c.path, err)
			}
			defer resp.Body.Close()
			if route := resp.Header.Get("X-Route"); route == "guard" {
				t.Fatalf("%s %s routed to %q — the route is not registered", c.method, c.path, route)
			}
		})
	}
}

// Scrim rooms ride their own table (tournament.ScrimRoutes,
// docs/plans/2026-08-12-scrim-rooms.md), so a missing main.go registration
// would leave every path answered by the 404 guard with no compile error.
// The bare collection and the {token} routes must also not shadow each other:
// the share token is an opaque string, so /api/v1/scrims must keep matching the
// collection rather than being read as a token.
func TestApiV1Guard_ScrimRoutesAreRegistered(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, tc := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/scrims"},
		{http.MethodGet, "/api/v1/scrims?workspace_id=1"},
		{http.MethodGet, "/api/v1/scrims/aBc123"},
		{http.MethodPost, "/api/v1/scrims/aBc123/claim"},
		{http.MethodPost, "/api/v1/scrims/aBc123/close"},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			req, err := http.NewRequest(tc.method, srv.URL+tc.path, http.NoBody)
			if err != nil {
				t.Fatalf("build %s %s: %v", tc.method, tc.path, err)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", tc.method, tc.path, err)
			}
			defer resp.Body.Close()
			if route := resp.Header.Get("X-Route"); route == "guard" {
				t.Fatalf("%s %s hit the 404 guard — the route is not registered", tc.method, tc.path)
			}
		})
	}
}

// The self-service /api/v1/me/* surface rides app.UsersAdminRoutes. Two things
// can break it silently: a missing registration (the 404 guard answers
// with no compile error), and a new leaf being read as a {account_id} of the
// social routes. /me/stream-visibility is a sibling leaf of /me/social/..., so
// this pins that it keeps its own pattern instead of being swallowed.
func TestApiV1Guard_MeRoutesAreRegistered(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/me/social"},
		{http.MethodPost, "/api/v1/me/social/5/primary"},
		{http.MethodPost, "/api/v1/me/social/5/visibility"},
		{http.MethodPost, "/api/v1/me/stream-visibility"},
		{http.MethodPost, "/api/v1/me/sessions-visibility"},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			req, err := http.NewRequest(tc.method, srv.URL+tc.path, http.NoBody)
			if err != nil {
				t.Fatalf("build %s %s: %v", tc.method, tc.path, err)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", tc.method, tc.path, err)
			}
			defer resp.Body.Close()
			switch route := resp.Header.Get("X-Route"); route {
			case "guard":
				t.Fatalf("%s %s: routed to %q, want the typed dispatcher — the route is not registered",
					tc.method, tc.path, route)
			}
		})
	}
}

// The /api/v1/balancer wiring must build without a ServeMux pattern conflict
// (which would crash the gateway at startup). The HTTP balancer-service is
// decommissioned: every /api/v1/balancer/* path is a typed RPC route, and
// unmatched paths must hit the 404 guard.
func TestApiBalancerGuard_NoConflictAndUnmatched404(t *testing.T) {
	mux := buildGuardedMux(t) // panics here on any ServeMux pattern conflict
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, c := range []struct{ name, method, path string }{
		{"unmatched balancer path", "GET", "/api/v1/balancer/does-not-exist"},
		{"unmatched draft path", "GET", "/api/v1/balancer/draft/nope"},
		{"dead sse stream is gone", "GET", "/api/v1/balancer/jobs/abc/stream"},
	} {
		t.Run(c.name, func(t *testing.T) { assertGuard(t, srv.URL, c.method, c.path) })
	}
}

// TestApiBalancer_MigratedRoutesHitDispatcher asserts the typed balancer routes win
// over the 404 guard (ServeMux specificity) and reach the dispatcher
// (empty X-Route with the stub RPC caller), never the guard.
func TestApiBalancer_MigratedRoutesHitDispatcher(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	paths := []string{
		"/api/v1/balancer/config",
		"/api/v1/balancer/draft/sessions/abc",
		"/api/v1/balancer/draft/tournaments/5/draft",
		"/api/v1/balancer/draft/sessions/abc/board",
	}
	for _, p := range paths {
		t.Run(p, func(t *testing.T) {
			resp, err := http.Get(srv.URL + p)
			if err != nil {
				t.Fatalf("GET %s: %v", p, err)
			}
			defer resp.Body.Close()
			switch resp.Header.Get("X-Route") {
			case "guard":
				t.Fatalf("GET %s: routed to %q, want the typed dispatcher",
					p, resp.Header.Get("X-Route"))
			}
		})
	}
}

// TestApiV1_MigratedReadsHitDispatcher asserts the migrated app + stats + discord read
// patterns win over the 404 guard (ServeMux specificity) and reach the typed
// dispatcher. With the stub RPC caller the dispatcher returns 504 (or 401 for
// auth'd routes), so a migrated path yields an empty X-Route (typed handler) —
// never the guard.
func TestApiV1_MigratedReadsHitDispatcher(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	paths := []string{
		// app-service (was /api/v1/core)
		"/api/v1/catalog/overwatch/character",
		"/api/v1/catalog/lol/character/5",
		"/api/v1/search",
		"/api/v1/users",
		"/api/v1/users/search",
		"/api/v1/users/someblizzname",
		"/api/v1/admin/dashboard",
		"/api/v1/admin/dashboard/trends",
		"/api/v1/workspaces",
		"/api/v1/workspaces/5",
		"/api/v1/matches/9/log",
		// stats-service: player statistics, profile and achievement reads (moved from app; paths unchanged)
		"/api/v1/statistics/overwatch/characters/5/leaderboard",
		"/api/v1/statistics/overwatch/characters/playtime",
		"/api/v1/users/5/characters",
		"/api/v1/users/5/compare/characters",
		"/api/v1/achievements",
		"/api/v1/achievements/5",
		"/api/v1/achievements/5/users",
		"/api/v1/achievements/user/7",
		"/api/v1/users/overview",
		"/api/v1/users/overview/stats",
		"/api/v1/users/5/profile",
		"/api/v1/users/5/tournaments/9",
		"/api/v1/users/5/maps/summary",
		"/api/v1/users/5/rivals",
		"/api/v1/statistics/players",
		"/api/v1/statistics/season",
		"/api/v1/statistics/records",
		"/api/v1/statistics/overwatch/maps",
		// one tournament's per-player stat ranks and pick-ban outcomes (tournament-service), beside the other
		// /tournaments/{id}/* reads
		"/api/v1/tournaments/9/player-stats",
		"/api/v1/tournaments/9/moments",
		"/api/v1/tournaments/9/pick-ban/outcomes",
		// stats-service (was /api/parser), folded into /api/v1
		"/api/v1/users/5/rank-history",
		"/api/v1/users/5/current-ranks",
		"/api/v1/game-accounts/5/rank-history",
		// discord-service (moved from app + stats; paths unchanged)
		"/api/v1/workspaces/5/discord/roles",
		"/api/v1/workspaces/5/discord/channels",
		"/api/v1/workspaces/5/discord/guild",
		"/api/v1/admin/tournaments/9/discord-channel",
	}
	for _, p := range paths {
		t.Run(p, func(t *testing.T) {
			resp, err := http.Get(srv.URL + p)
			if err != nil {
				t.Fatalf("GET %s: %v", p, err)
			}
			defer resp.Body.Close()
			switch resp.Header.Get("X-Route") {
			case "guard":
				t.Fatalf("GET %s: routed to %q, want the typed dispatcher",
					p, resp.Header.Get("X-Route"))
			}
		})
	}
}

// The /api/v1/auth wiring: the HTTP-over-RPC tunnel + auth-service proxy are
// decommissioned, every /api/v1/auth/* path is a typed RPC route, and
// unmatched paths must hit the 404 guard. Building it must NOT panic — the
// rbac users/{user_id} vs users/assign-role patterns are the case that would
// conflict under ServeMux.
func TestApiAuthGuard_NoConflictAndUnmatched404(t *testing.T) {
	mux := buildGuardedMux(t) // panics here on any ServeMux pattern conflict
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, c := range []struct{ name, method, path string }{
		{"unmatched auth path", "GET", "/api/v1/auth/does-not-exist"},
		{"removed tunnel rbac typo path", "GET", "/api/v1/auth/rbac/nope"},
		{"unmatched player path", "GET", "/api/v1/auth/player/nope"},
	} {
		t.Run(c.name, func(t *testing.T) { assertGuard(t, srv.URL, c.method, c.path) })
	}
}

// TestApiAuth_TypedRoutesHitHandler asserts the typed RBAC/player/avatar routes win
// over the 404 guard (ServeMux specificity) and reach the identity handler
// (401 without a bearer, or 504 with the stub caller), never the guard.
func TestApiAuth_TypedRoutesHitHandler(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	cases := []struct {
		method string
		path   string
	}{
		{"GET", "/api/v1/auth/rbac/permissions"},
		{"GET", "/api/v1/auth/rbac/roles"},
		{"GET", "/api/v1/auth/rbac/roles/5"},
		{"GET", "/api/v1/auth/rbac/users"},
		{"POST", "/api/v1/auth/rbac/users/assign-role"},
		{"POST", "/api/v1/auth/rbac/users/remove-role"},
		{"GET", "/api/v1/auth/rbac/users/5"},
		{"DELETE", "/api/v1/auth/rbac/users/5"},
		{"GET", "/api/v1/auth/rbac/users/5/roles"},
		{"POST", "/api/v1/auth/rbac/users/5/linked-players"},
		{"DELETE", "/api/v1/auth/rbac/users/5/linked-players/9"},
		{"GET", "/api/v1/auth/rbac/oauth-connections"},
		{"DELETE", "/api/v1/auth/rbac/oauth-connections/3"},
		{"GET", "/api/v1/auth/rbac/sessions"},
		{"POST", "/api/v1/auth/player/link"},
		{"DELETE", "/api/v1/auth/player/unlink/5"},
		{"GET", "/api/v1/auth/player/linked"},
		{"POST", "/api/v1/auth/player/merge-request/5"},
		{"POST", "/api/v1/auth/me/avatar"},
		{"DELETE", "/api/v1/auth/me/avatar"},
	}
	for _, c := range cases {
		t.Run(c.method+" "+c.path, func(t *testing.T) {
			req, _ := http.NewRequest(c.method, srv.URL+c.path, nil)
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", c.method, c.path, err)
			}
			defer resp.Body.Close()
			switch resp.Header.Get("X-Route") {
			case "guard":
				t.Fatalf("%s %s: routed to %q, want the typed identity handler",
					c.method, c.path, resp.Header.Get("X-Route"))
			}
		})
	}
}

// The /api/v1/streams wiring must build without a ServeMux pattern conflict
// (which would crash the gateway at startup): the repoll route nests under the
// read route's {tournament_id}, so the two must coexist. There is no HTTP
// stream-service — every /api/v1/streams/* path is a typed RPC route, and
// unmatched paths must hit the 404 guard.
func TestApiStreamsGuard_NoConflictAndUnmatched404(t *testing.T) {
	mux := buildGuardedMux(t) // panics here on any ServeMux pattern conflict
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, c := range []struct{ name, method, path string }{
		{"unmatched streams path", "GET", "/api/v1/streams/does-not-exist"},
		{"unmatched tournament leaf", "GET", "/api/v1/streams/tournament/7/nope"},
		{"read is GET-only", "DELETE", "/api/v1/streams/tournament/7"},
	} {
		t.Run(c.name, func(t *testing.T) { assertGuard(t, srv.URL, c.method, c.path) })
	}
}

// The streams surface rides its own tables (stream.PublicRoutes /
// stream.AdminRoutes), so a missing main.go registration would leave every path
// answered by the 404 guard — the feature dead on arrival
// with no compile error to warn anyone. This pins that both made it onto the mux.
func TestApiStreamsGuard_RoutesAreRegistered(t *testing.T) {
	mux := buildGuardedMux(t)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/streams/tournament/7"},
		{http.MethodPost, "/api/v1/streams/tournament/7/repoll?workspace_id=1"},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			req, err := http.NewRequest(tc.method, srv.URL+tc.path, http.NoBody)
			if err != nil {
				t.Fatalf("build %s %s: %v", tc.method, tc.path, err)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatalf("%s %s: %v", tc.method, tc.path, err)
			}
			defer resp.Body.Close()
			switch route := resp.Header.Get("X-Route"); route {
			case "guard":
				t.Fatalf("%s %s: routed to %q, want the typed dispatcher — the route is not registered",
					tc.method, tc.path, route)
			}
		})
	}
}
