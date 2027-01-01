package balancer

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

func TestDraftSafetyRoutes(t *testing.T) {
	want := map[string]struct {
		method string
		queue  string
	}{
		"/api/v1/balancer/draft/sessions/{session_id}/feasibility": {
			method: "GET",
			queue:  "rpc.balancer.draft.feasibility",
		},
		"/api/v1/balancer/draft/picks/{pick_id}/options": {
			method: "GET",
			queue:  "rpc.balancer.draft.pick_options",
		},
		"/api/v1/balancer/draft/sessions/{session_id}/players/{player_id}/roles": {
			method: "POST",
			queue:  "rpc.balancer.draft.player_role_edit",
		},
	}

	for _, route := range DraftRoutes {
		expected, ok := want[route.Pattern]
		if !ok {
			continue
		}
		if route.Method != expected.method || route.Queue != expected.queue || route.Auth != edge.AuthRequired {
			t.Fatalf("unexpected route contract for %s: %#v", route.Pattern, route)
		}
		delete(want, route.Pattern)
	}
	if len(want) != 0 {
		t.Fatalf("missing draft safety routes: %#v", want)
	}
}

// TestDraftRoomRoutes pins the Draft Room's team-scoped and organizer surfaces.
// The two /queue routes share one pattern and differ only by method, so a wrong
// Method here turns a captain's read into a write; team_id must be forwarded as
// a Path param or the worker gates the wrong team.
func TestDraftRoomRoutes(t *testing.T) {
	type want struct {
		method string
		body   bool
		path   []string
		query  []string
	}
	expected := map[string]want{
		"rpc.balancer.draft.team_fit": {
			method: "GET",
			path:   []string{"team_id"},
		},
		"rpc.balancer.draft.queue_get": {
			method: "GET",
			path:   []string{"team_id"},
		},
		"rpc.balancer.draft.queue_set": {
			method: "PUT",
			body:   true,
			path:   []string{"team_id"},
		},
		"rpc.balancer.draft.journal": {
			method: "GET",
			query:  []string{"limit"},
		},
	}
	patterns := map[string]string{
		"rpc.balancer.draft.team_fit":  "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/fit",
		"rpc.balancer.draft.queue_get": "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue",
		"rpc.balancer.draft.queue_set": "/api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue",
		"rpc.balancer.draft.journal":   "/api/v1/balancer/draft/sessions/{session_id}/journal",
	}

	for _, route := range DraftRoutes {
		w, ok := expected[route.Queue]
		if !ok {
			continue
		}
		if route.Method != w.method {
			t.Fatalf("%s: method %q, want %q", route.Queue, route.Method, w.method)
		}
		if route.Pattern != patterns[route.Queue] {
			t.Fatalf("%s: pattern %q, want %q", route.Queue, route.Pattern, patterns[route.Queue])
		}
		if route.IDParam != "session_id" {
			t.Fatalf("%s: IDParam %q, want session_id", route.Queue, route.IDParam)
		}
		if route.Auth != edge.AuthRequired {
			t.Fatalf("%s: must be AuthRequired, got %v", route.Queue, route.Auth)
		}
		if route.Body != w.body {
			t.Fatalf("%s: Body %v, want %v", route.Queue, route.Body, w.body)
		}
		if strings.Join(route.Path, ",") != strings.Join(w.path, ",") {
			t.Fatalf("%s: Path %#v, want %#v", route.Queue, route.Path, w.path)
		}
		if strings.Join(route.Query, ",") != strings.Join(w.query, ",") {
			t.Fatalf("%s: Query %#v, want %#v", route.Queue, route.Query, w.query)
		}
		delete(expected, route.Queue)
	}
	if len(expected) != 0 {
		t.Fatalf("missing draft room routes: %#v", expected)
	}
}

// TestDraftSessionHistoryRoutes pins the admin draft-history surface: listing a
// tournament's sessions and erasing one. The DELETE shares its pattern with the
// PATCH (session_patch), so a wrong Method here silently reroutes an erase.
func TestDraftSessionHistoryRoutes(t *testing.T) {
	var list, del *edge.RouteSpec
	for i, route := range DraftRoutes {
		switch route.Queue {
		case "rpc.balancer.draft.session_list":
			list = &DraftRoutes[i]
		case "rpc.balancer.draft.session_delete":
			del = &DraftRoutes[i]
		}
	}
	if list == nil || del == nil {
		t.Fatal("draft session list/delete routes are not registered")
	}
	if list.Method != "GET" || list.Pattern != "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions" || list.IDParam != "tournament_id" || list.Auth != edge.AuthRequired {
		t.Fatalf("unexpected session_list contract: %#v", *list)
	}
	if del.Method != "DELETE" || del.Pattern != "/api/v1/balancer/draft/tournaments/{tournament_id}/sessions/{session_id}" || del.IDParam != "session_id" || del.Success != 204 || del.Auth != edge.AuthRequired {
		t.Fatalf("unexpected session_delete contract: %#v", *del)
	}
	if len(del.Path) != 1 || del.Path[0] != "tournament_id" {
		t.Fatalf("session_delete must forward tournament_id for the permission check: %#v", del.Path)
	}
}

func TestRosterRoutes(t *testing.T) {
	want := map[string]string{
		"GET /api/v1/balancer/workspaces/{workspace_id}/players":                   "rpc.balancer.players.list",
		"GET /api/v1/balancer/workspaces/{workspace_id}/players/summary":           "rpc.balancer.players.summary",
		"POST /api/v1/balancer/workspaces/{workspace_id}/players":                  "rpc.balancer.players.upsert",
		"PUT /api/v1/balancer/workspaces/{workspace_id}/players/{member_id}/ranks": "rpc.balancer.players.set_ranks",
		"GET /api/v1/balancer/workspaces/{workspace_id}/ranks":                     "rpc.balancer.ranks.list",
	}
	for _, route := range RosterRoutes {
		key := route.Method + " " + route.Pattern
		queue, ok := want[key]
		if !ok {
			continue
		}
		if route.Queue != queue || route.Auth != edge.AuthRequired {
			t.Fatalf("unexpected %s: %#v", key, route)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Fatalf("missing roster routes: %#v", want)
	}
}

// TestMixListForwardsItsFilters pins the mix list's query surface: a param this
// table drops reaches the worker as absent, so the page silently gets every mix
// (or the first page again) instead of the tab, search or page it asked for.
func TestMixListForwardsItsFilters(t *testing.T) {
	for _, route := range RosterRoutes {
		if route.Queue != "rpc.balancer.custom.list" {
			continue
		}
		if !slices.Equal(route.Query, []string{"discipline", "status", "q", "limit", "before_id"}) {
			t.Fatalf("custom.list forwards %v", route.Query)
		}
		return
	}
	t.Fatal("custom.list route is not registered")
}

// TestWorkspaceRankerRoutes pins the mix ranker's admin endpoints: the workspace
// id must reach the worker as data["id"] (IDParam) because that is what its
// RBAC gate reads, and only the upsert carries a body.
func TestWorkspaceRankerRoutes(t *testing.T) {
	want := map[string]struct {
		queue string
		body  bool
	}{
		"GET /api/v1/balancer/workspaces/{workspace_id}/ranker":          {"rpc.balancer.admin.workspace_ranker_get", false},
		"PUT /api/v1/balancer/workspaces/{workspace_id}/ranker":          {"rpc.balancer.admin.workspace_ranker_upsert", true},
		"POST /api/v1/balancer/workspaces/{workspace_id}/ranker/rebuild": {"rpc.balancer.admin.workspace_ranker_rebuild", false},
	}
	for _, route := range AdminRoutes {
		key := route.Method + " " + route.Pattern
		w, ok := want[key]
		if !ok {
			continue
		}
		if route.Queue != w.queue || route.Body != w.body || route.IDParam != "workspace_id" || route.Auth != edge.AuthRequired {
			t.Fatalf("unexpected %s: %#v", key, route)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Fatalf("missing ranker routes: %#v", want)
	}
}

// TestMixSelfServiceRoutes pins the player's own surface. All four /me verbs
// share one pattern, so a wrong Method turns a read into a write (or a leave
// into a join); all of them are AuthRequired because the worker authorizes the
// clicker, and the host-only switches must not land on /me.
func TestMixSelfServiceRoutes(t *testing.T) {
	want := map[string]string{
		"GET /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me":                         "rpc.balancer.custom.self_get",
		"POST /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me":                        "rpc.balancer.custom.self_join",
		"DELETE /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me":                      "rpc.balancer.custom.self_leave",
		"PATCH /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me":                       "rpc.balancer.custom.self_update",
		"PUT /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me/away":                    "rpc.balancer.custom.self_away",
		"PUT /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/self-service":               "rpc.balancer.custom.set_self_service",
		"POST /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/signup":            "rpc.balancer.custom.post_signup",
		"DELETE /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/posts/{post_id}": "rpc.balancer.custom.delete_discord_post",
	}
	for _, route := range RosterRoutes {
		key := route.Method + " " + route.Pattern
		queue, ok := want[key]
		if !ok {
			continue
		}
		if route.Queue != queue {
			t.Fatalf("unexpected queue for %s: %#v", key, route)
		}
		if route.Auth != edge.AuthRequired {
			t.Fatalf("self-service route %s must be authenticated: %#v", key, route)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Fatalf("missing mix self-service routes: %#v", want)
	}
}

// TestMixEventRoutes pins what makes a mix an event: its start and its evening's summary are the host's writes.
func TestMixEventRoutes(t *testing.T) {
	want := map[string]struct {
		queue string
		body  bool
	}{
		"PUT /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/start":            {"rpc.balancer.custom.set_start", true},
		"POST /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/discord/summary": {"rpc.balancer.custom.post_summary", false},
	}
	for _, route := range RosterRoutes {
		key := route.Method + " " + route.Pattern
		w, ok := want[key]
		if !ok {
			continue
		}
		if route.Queue != w.queue || route.Body != w.body || route.IDParam != "game_id" || route.Auth != edge.AuthRequired {
			t.Fatalf("unexpected %s: %#v", key, route)
		}
		delete(want, key)
	}
	if len(want) != 0 {
		t.Fatalf("missing mix event routes: %#v", want)
	}
}

// TestPlayerMixRecordRoute pins the profile's mix block: public, but the reader's identity must reach the worker (a
// hidden community answers its members only), and a missing workspace_id means every community for everybody.
func TestPlayerMixRecordRoute(t *testing.T) {
	for _, route := range RosterRoutes {
		if route.Queue != "rpc.balancer.custom.player_record" {
			continue
		}
		if route.Method != "GET" || route.Pattern != "/api/v1/balancer/players/{player_id}/mixes" ||
			!slices.Equal(route.Path, []string{"player_id"}) ||
			!slices.Equal(route.Query, []string{"workspace_id", "discipline"}) ||
			route.Auth != edge.AuthOptional || !route.NoWorkspaceFill {
			t.Fatalf("unexpected player record route: %#v", route)
		}
		return
	}
	t.Fatal("custom.player_record route is not registered")
}

// TestRoutesRegisterWithoutConflict guards against ServeMux pattern conflicts,
// which panic at registration time (runtime), not at build time. It registers
// the entire balancer route surface — the typed route tables plus the two
// multipart handlers wired in cmd/gateway/main.go — onto a fresh mux.
func TestRoutesRegisterWithoutConflict(t *testing.T) {
	mux := http.NewServeMux()
	dummy := func(http.ResponseWriter, *http.Request) {}

	for _, set := range [][]edge.RouteSpec{PublicRoutes, AdminRoutes, RosterRoutes, DraftReadRoutes, DraftRoutes, JobRoutes} {

		for _, s := range set {
			mux.HandleFunc(s.Method+" "+s.Pattern, dummy)
		}
	}
	// Multipart handlers registered directly in main.go.
	mux.HandleFunc("POST /api/v1/balancer/tournaments/{tournament_id}/teams/import", dummy)
	mux.HandleFunc("POST /api/v1/balancer/jobs", dummy)
}

// TestFormationNodeRoutesForwardTheNode pins plan Decision 1: a route keyed by the tournament alone carries the
// formation node as `?formation_node_id=`; dropping it would make the worker answer 422 for every call.
func TestFormationNodeRoutesForwardTheNode(t *testing.T) {
	queues := map[string]bool{
		"rpc.balancer.admin.tournament_config_get":    true,
		"rpc.balancer.admin.tournament_config_upsert": true,
		"rpc.balancer.admin.balance_get":              true,
		"rpc.balancer.admin.balance_save":             true,
		"rpc.balancer.teams.export_registered":        true,
		"rpc.balancer.jobs.create_for_tournament":     true,
		"rpc.balancer.draft.tournament_board":         true,
		"rpc.balancer.draft.session_list":             true,
	}
	var routes []edge.RouteSpec
	for _, group := range [][]edge.RouteSpec{AdminRoutes, JobRoutes, DraftReadRoutes, DraftRoutes} {
		routes = append(routes, group...)
	}
	for _, route := range routes {
		if !queues[route.Queue] {
			continue
		}
		if !slices.Contains(route.Query, "formation_node_id") {
			t.Fatalf("%s: Query %#v lacks formation_node_id", route.Queue, route.Query)
		}
		delete(queues, route.Queue)
	}
	if len(queues) != 0 {
		t.Fatalf("routes not found: %#v", queues)
	}
	if !slices.Contains(BinaryAdminDocRoutes[0].Query, "formation_node_id") {
		t.Fatalf("teams import documents no formation_node_id: %#v", BinaryAdminDocRoutes[0].Query)
	}
}
