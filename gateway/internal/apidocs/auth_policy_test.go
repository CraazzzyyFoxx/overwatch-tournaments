package apidocs

import (
	"slices"
	"strings"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

// routesWhere lists "METHOD pattern" of every documented route, which is every
// route the gateway serves, that matches.
func routesWhere(match func(edge.RouteSpec) bool) []string {
	public, admin := Groups()
	var out []string
	for _, g := range slices.Concat(public, admin) {
		for _, r := range g.Routes {
			if match(r) {
				out = append(out, r.Method+" "+r.Pattern)
			}
		}
	}
	slices.Sort(out)
	return out
}

func assertRoutes(t *testing.T, got, want []string) {
	t.Helper()
	slices.Sort(want)
	for _, r := range got {
		if !slices.Contains(want, r) {
			t.Errorf("not on the list: %s", r)
		}
	}
	for _, r := range want {
		if !slices.Contains(got, r) {
			t.Errorf("on the list, but no longer such a route: %s", r)
		}
	}
}

// TestWritesWithoutRequiredAuth pins every route that may change something for a
// caller the gateway did not authenticate. A new entry is a decision: say here
// what authorizes it.
func TestWritesWithoutRequiredAuth(t *testing.T) {
	assertRoutes(t, routesWhere(func(r edge.RouteSpec) bool {
		return r.Method != "GET" && r.Auth != edge.AuthRequired
	}), []string{
		// The body is the credential: a password, a refresh token, an OAuth code, a one-time ticket.
		"POST /api/v1/auth/login",
		"POST /api/v1/auth/oauth/{provider}/callback",
		"POST /api/v1/auth/refresh",
		"POST /api/v1/auth/register",
		"POST /api/v1/auth/service/token",
		"POST /api/v1/auth/sso/exchange",
		// Reports on the bearer itself.
		"POST /api/v1/auth/service/validate",
		"POST /api/v1/auth/validate",
		// identity-svc requires a session unless the signed OAuth state names a custom domain.
		"POST /api/v1/auth/oauth/{provider}/link",
		// The one-time token in the path is the credential.
		"POST /api/v1/lobby-bot/callback/{token}",
		"POST /api/v1/lobby-bot/callback/{token}/settings",
		// A read: the invite token travels in the body.
		"POST /api/v1/registration-teams/invites/preview",
		// An OBS scene page reports on itself; nobody is signed in there.
		"POST /api/v1/streams/cast/{workspace_id}/obs",
	})
}

// TestAnonymousBodiesAreCapped: a JSON body is buffered and relayed before the
// worker can judge it, so a route open to anybody must not keep the 12 MiB
// default. The identity handlers cap their own (identity.maxJSONBody).
func TestAnonymousBodiesAreCapped(t *testing.T) {
	assertRoutes(t, routesWhere(func(r edge.RouteSpec) bool {
		return r.Body && r.Auth != edge.AuthRequired && r.MaxBody == 0 && !strings.HasPrefix(r.Pattern, "/api/v1/auth/")
	}), nil)
}
