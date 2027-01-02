package stats

import (
	"net/http"
	"slices"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

// Every cacheable pattern must exist in PublicReadRoutes as a GET — a renamed
// or removed route would otherwise leave a dead rule that silently caches
// nothing (or worse, a future non-GET reuse of the pattern).
func TestPublicCacheableReadsMatchRouteTable(t *testing.T) {
	routes := make(map[string]string, len(PublicReadRoutes))
	for _, r := range PublicReadRoutes {
		routes[r.Pattern] = r.Method
	}
	for pattern := range PublicCacheableReads {
		method, ok := routes[pattern]
		if !ok {
			t.Errorf("cacheable pattern %q is not in PublicReadRoutes", pattern)
			continue
		}
		if method != http.MethodGet {
			t.Errorf("cacheable pattern %q is %s, only GET may be cached", pattern, method)
		}
	}
}

// The draft room reads a player's card straight off the public surface: it must
// stay open to anonymous viewers like /profile, and it must forward workspace_id — dispatch
// only forwards query params a route declares (edge/dispatch.go), and the worker
// rejects the read with 400 without that scope.
func TestDraftCardRouteIsPublicAndWorkspaceScoped(t *testing.T) {
	for _, r := range PublicReadRoutes {
		if r.Pattern != "/api/v1/users/{id}/draft-card" {
			continue
		}
		if r.Method != http.MethodGet || r.Queue != "rpc.stats.users.draft_card" {
			t.Fatalf("draft-card route is %s -> %q", r.Method, r.Queue)
		}
		if r.Auth != edge.AuthOptional {
			t.Errorf("draft-card must be AuthOptional like /profile, got %v", r.Auth)
		}
		for _, q := range r.Query {
			if q == "workspace_id" {
				return
			}
		}
		t.Fatalf("GET /api/v1/users/{id}/draft-card must forward ?workspace_id, got Query=%v", r.Query)
	}
	t.Fatal("GET /api/v1/users/{id}/draft-card missing from PublicReadRoutes")
}

// Dispatch forwards only the query params a route declares, and the worker
// refuses this read with 422 without either of them. Uncached: see
// PublicCacheableReads.
func TestSubRolesRouteIsPublicUncachedAndForwardsItsQuery(t *testing.T) {
	if _, cached := PublicCacheableReads["/api/v1/users/sub-roles"]; cached {
		t.Error("sub-roles must not be cached at the gateway")
	}
	for _, r := range PublicReadRoutes {
		if r.Pattern != "/api/v1/users/sub-roles" {
			continue
		}
		if r.Method != http.MethodGet || r.Queue != "rpc.stats.users.sub_roles" {
			t.Fatalf("sub-roles route is %s -> %q", r.Method, r.Queue)
		}
		if r.Auth != edge.AuthNone {
			t.Errorf("sub-roles must be AuthNone, got %v", r.Auth)
		}
		for _, q := range []string{"user_id", "discipline"} {
			if !slices.Contains(r.Query, q) {
				t.Errorf("GET /api/v1/users/sub-roles must forward ?%s, got Query=%v", q, r.Query)
			}
		}
		return
	}
	t.Fatal("GET /api/v1/users/sub-roles missing from PublicReadRoutes")
}
