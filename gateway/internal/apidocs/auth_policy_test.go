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

// TestSessionOnlyRoutes pins the routes an API key may not call, because their
// worker handler authorizes the account instead of a workspace permission, which
// is all a key's scopes bound. A new handler that reads user.id to decide who may
// act belongs here; one that documented API clients call does not.
func TestSessionOnlyRoutes(t *testing.T) {
	assertRoutes(t, routesWhere(func(r edge.RouteSpec) bool { return r.SessionOnly }), []string{
		// identity-svc resolves these callers from a session JWT alone: the account, its sessions, keys and links, and RBAC administration.
		"GET /api/v1/auth/api-keys",
		"POST /api/v1/auth/api-keys",
		"DELETE /api/v1/auth/api-keys/{id}",
		"PATCH /api/v1/auth/api-keys/{id}",
		"GET /api/v1/auth/api-keys/{id}/quota",
		"PUT /api/v1/auth/api-keys/{id}/quota",
		"POST /api/v1/auth/link/complete",
		"POST /api/v1/auth/logout",
		"POST /api/v1/auth/logout-all",
		"DELETE /api/v1/auth/me",
		"PATCH /api/v1/auth/me",
		"DELETE /api/v1/auth/me/avatar",
		"POST /api/v1/auth/me/avatar",
		"GET /api/v1/auth/oauth/connections",
		"POST /api/v1/auth/oauth/{provider}/link",
		"DELETE /api/v1/auth/oauth/{provider}/unlink",
		"POST /api/v1/auth/player/link",
		"GET /api/v1/auth/player/linked",
		"POST /api/v1/auth/player/merge-request/{player_id}",
		"DELETE /api/v1/auth/player/unlink/{player_id}",
		"GET /api/v1/auth/rbac/oauth-connections",
		"DELETE /api/v1/auth/rbac/oauth-connections/{connection_id}",
		"GET /api/v1/auth/rbac/permissions",
		"POST /api/v1/auth/rbac/permissions",
		"DELETE /api/v1/auth/rbac/permissions/{permission_id}",
		"GET /api/v1/auth/rbac/roles",
		"POST /api/v1/auth/rbac/roles",
		"DELETE /api/v1/auth/rbac/roles/{role_id}",
		"GET /api/v1/auth/rbac/roles/{role_id}",
		"PATCH /api/v1/auth/rbac/roles/{role_id}",
		"GET /api/v1/auth/rbac/sessions",
		"GET /api/v1/auth/rbac/users",
		"POST /api/v1/auth/rbac/users/assign-role",
		"POST /api/v1/auth/rbac/users/remove-role",
		"DELETE /api/v1/auth/rbac/users/{user_id}",
		"GET /api/v1/auth/rbac/users/{user_id}",
		"GET /api/v1/auth/rbac/users/{user_id}/denies",
		"POST /api/v1/auth/rbac/users/{user_id}/denies",
		"DELETE /api/v1/auth/rbac/users/{user_id}/denies/{permission_id}",
		"POST /api/v1/auth/rbac/users/{user_id}/linked-players",
		"DELETE /api/v1/auth/rbac/users/{user_id}/linked-players/{player_id}",
		"GET /api/v1/auth/rbac/users/{user_id}/roles",
		"GET /api/v1/auth/sessions",
		"DELETE /api/v1/auth/sessions/{id}",
		"POST /api/v1/auth/set-password",
		// The inbox and the account's own settings.
		"GET /api/v1/balancer/me/mix-preferences",
		"PUT /api/v1/balancer/me/mix-preferences",
		"GET /api/v1/me/discord-guilds",
		"GET /api/v1/me/favorite-players",
		"DELETE /api/v1/me/favorite-players/{id}",
		"POST /api/v1/me/favorite-players/{id}",
		"POST /api/v1/me/sessions-visibility",
		"GET /api/v1/me/social",
		"POST /api/v1/me/social/{account_id}/primary",
		"POST /api/v1/me/social/{account_id}/visibility",
		"POST /api/v1/me/stream-visibility",
		"GET /api/v1/notifications",
		"POST /api/v1/notifications/delete",
		"GET /api/v1/notifications/discord-dm",
		"POST /api/v1/notifications/discord-dm/check",
		"GET /api/v1/notifications/preferences",
		"PUT /api/v1/notifications/preferences",
		"POST /api/v1/notifications/read",
		// Creating a workspace counts against the account; transferring one is its owner's alone.
		"POST /api/v1/workspaces",
		"POST /api/v1/workspaces/{workspace_id}/owner/transfer",
		// A match's captains and players.
		"POST /api/v1/encounters/{encounter_id}/chat",
		"POST /api/v1/encounters/{encounter_id}/games/{game_id}/map",
		"GET /api/v1/encounters/{encounter_id}/games/{game_id}/match-import",
		"POST /api/v1/encounters/{encounter_id}/games/{game_id}/match-import",
		"POST /api/v1/encounters/{encounter_id}/games/{game_id}/report",
		"GET /api/v1/encounters/{encounter_id}/my-role",
		"POST /api/v1/encounters/{encounter_id}/pick-ban/{kind}/act",
		"POST /api/v1/encounters/{encounter_id}/pick-ban/{kind}/dispute",
		"POST /api/v1/encounters/{encounter_id}/pick-ban/{kind}/elect-opener",
		"POST /api/v1/encounters/{encounter_id}/pick-ban/{kind}/submit",
		"POST /api/v1/encounters/{encounter_id}/pick-ban/{kind}/undo",
		"POST /api/v1/encounters/{encounter_id}/ready",
		"POST /api/v1/encounters/{encounter_id}/report",
		"POST /api/v1/scrims",
		"POST /api/v1/scrims/{token}/claim",
		"GET /api/v1/streams/cast/{workspace_id}/matches/{encounter_id}/invite",
		// Drafts: the captain's picks, fit column and pick queue. An organizer's override, autopick and clock stay open to a key.
		"GET /api/v1/balancer/draft/picks/{pick_id}/options",
		"POST /api/v1/balancer/draft/picks/{pick_id}/select",
		"POST /api/v1/balancer/draft/sessions/{session_id}/chat",
		"GET /api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/fit",
		"GET /api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue",
		"PUT /api/v1/balancer/draft/sessions/{session_id}/teams/{team_id}/queue",
		// A registered team, run by its captain and managers.
		"POST /api/v1/registration-teams/invites/accept",
		"POST /api/v1/registration-teams/invites/decline",
		"DELETE /api/v1/registration-teams/invites/{invite_id}",
		"DELETE /api/v1/registration-teams/{team_id}",
		"PATCH /api/v1/registration-teams/{team_id}",
		"POST /api/v1/registration-teams/{team_id}/captain/{registration_id}",
		"POST /api/v1/registration-teams/{team_id}/check-in",
		"DELETE /api/v1/registration-teams/{team_id}/image",
		"POST /api/v1/registration-teams/{team_id}/image",
		"GET /api/v1/registration-teams/{team_id}/invite-history",
		"POST /api/v1/registration-teams/{team_id}/invites",
		"POST /api/v1/registration-teams/{team_id}/invites/{invite_id}/extend",
		"POST /api/v1/registration-teams/{team_id}/lock",
		"DELETE /api/v1/registration-teams/{team_id}/members/me",
		"DELETE /api/v1/registration-teams/{team_id}/members/{registration_id}",
		"POST /api/v1/registration-teams/{team_id}/members/{registration_id}/manager",
		"POST /api/v1/registration-teams/{team_id}/members/{registration_id}/place",
		"POST /api/v1/registration-teams/{team_id}/subscription/cover",
		"POST /api/v1/tournaments/{tournament_id}/registration-teams",
		"GET /api/v1/tournaments/{tournament_id}/registration-teams/my-invites",
		// The player's own entry, seat, prediction and saved views. Signing up (POST .../registration) is documented for API keys and stays open.
		"DELETE /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me",
		"GET /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me",
		"PATCH /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me",
		"POST /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me",
		"PUT /api/v1/balancer/workspaces/{workspace_id}/custom-games/{game_id}/me/away",
		"GET /api/v1/encounters/views",
		"POST /api/v1/encounters/views",
		"DELETE /api/v1/encounters/views/{saved_view_id}",
		"DELETE /api/v1/recap/{year}/cards",
		"POST /api/v1/recap/{year}/cards",
		"GET /api/v1/recap/{year}/story",
		"PUT /api/v1/tournaments/{id}/predictions/mine",
		"DELETE /api/v1/tournaments/{tournament_id}/registration/me",
		"GET /api/v1/tournaments/{tournament_id}/registration/me",
		"PATCH /api/v1/tournaments/{tournament_id}/registration/me",
		"POST /api/v1/tournaments/{tournament_id}/registration/me/check-in",
		"POST /api/v1/tournaments/{tournament_id}/registration/me/recheck",
		"GET /api/v1/tournaments/{tournament_id}/registration/previous",
		"GET /api/v1/tournaments/{tournament_id}/subscription/me",
		"POST /api/v1/tournaments/{tournament_id}/subscription/redeem-code",
		"POST /api/v1/users/{id}/play-days/refresh",
	})
}
