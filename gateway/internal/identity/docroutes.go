package identity

import "github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"

// Documentation-only route tables.
//
// The /api/v1/auth/* surface is wired with bespoke handlers in main.go (not via the
// edge.Dispatcher), so these tables exist purely to feed the OpenAPI generator.
// Keep them in sync with the mux.HandleFunc registrations in cmd/gateway/main.go.
// Queue is the RPC subject the handler dispatches to — it is the manifest lookup
// key that resolves the request/response schema (see internal/openapi). Success
// must be the status the handler writes (callIdentity's last argument).

// PublicDocRoutes documents the user-facing identity endpoints (auth, sessions,
// profile, OAuth, API keys, player linking, self-service avatar).
var PublicDocRoutes = []edge.RouteSpec{
	// session lifecycle
	{Method: "POST", Pattern: "/api/v1/auth/validate", Queue: "rpc.identity.validate_token", Body: true, Auth: edge.AuthNone},
	{Method: "POST", Pattern: "/api/v1/auth/register", Queue: "rpc.identity.register", Body: true, Auth: edge.AuthNone, Success: 201},
	{Method: "POST", Pattern: "/api/v1/auth/login", Queue: "rpc.identity.login", Body: true, Auth: edge.AuthNone},
	{Method: "POST", Pattern: "/api/v1/auth/refresh", Queue: "rpc.identity.refresh", Body: true, Auth: edge.AuthOptional},
	{Method: "POST", Pattern: "/api/v1/auth/logout", Queue: "rpc.identity.logout", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "POST", Pattern: "/api/v1/auth/logout-all", Queue: "rpc.identity.logout_all", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "GET", Pattern: "/api/v1/auth/sessions", Queue: "rpc.identity.list_sessions", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/sessions/{id}", Queue: "rpc.identity.revoke_session", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// current user
	{Method: "GET", Pattern: "/api/v1/auth/me", Queue: "rpc.identity.get_me", Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/auth/me", Queue: "rpc.identity.update_me", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/me", Queue: "rpc.identity.delete_me", Body: true, BodyOptional: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "POST", Pattern: "/api/v1/auth/set-password", Queue: "rpc.identity.set_password", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "POST", Pattern: "/api/v1/auth/me/avatar", Queue: "rpc.identity.me.avatar_set", Auth: edge.AuthRequired, SessionOnly: true, Media: edge.Media{Files: []string{"file"}}},
	{Method: "DELETE", Pattern: "/api/v1/auth/me/avatar", Queue: "rpc.identity.me.avatar_delete", Auth: edge.AuthRequired, SessionOnly: true},
	// OAuth
	{Method: "GET", Pattern: "/api/v1/auth/providers", Queue: "rpc.identity.oauth_providers", Auth: edge.AuthNone},
	{Method: "GET", Pattern: "/api/v1/auth/oauth/providers", Queue: "rpc.identity.oauth_providers", Auth: edge.AuthNone},
	{Method: "GET", Pattern: "/api/v1/auth/oauth/connections", Queue: "rpc.identity.oauth_connections", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "GET", Pattern: "/api/v1/auth/oauth/{provider}/url", Queue: "rpc.identity.oauth_url", Auth: edge.AuthOptional},
	{Method: "POST", Pattern: "/api/v1/auth/oauth/{provider}/callback", Queue: "rpc.identity.oauth_callback", Body: true, Auth: edge.AuthNone},
	// Auth: AuthOptional -- identity-svc decides whether a bearer is
	// required, branching on the signed OAuth state's origin (Task 10R).
	{Method: "POST", Pattern: "/api/v1/auth/oauth/{provider}/link", Queue: "rpc.identity.oauth_link", Body: true, Auth: edge.AuthOptional, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/oauth/{provider}/unlink", Queue: "rpc.identity.oauth_unlink", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "POST", Pattern: "/api/v1/auth/sso/exchange", Queue: "rpc.identity.sso_exchange", Body: true, Auth: edge.AuthNone},
	// Custom-domain account-linking end-ticket (Task 10R) -- unlike
	// sso/exchange above, this one IS authenticated (bearer required).
	{Method: "POST", Pattern: "/api/v1/auth/link/complete", Queue: "rpc.identity.link_complete", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// API keys
	{Method: "GET", Pattern: "/api/v1/auth/api-keys", Queue: "rpc.identity.list_api_keys", Auth: edge.AuthRequired, SessionOnly: true},
	// Self-introspection: returns the descriptor of the key the CALLER presents,
	// so it is the one api-key route a keyed client can use. identity-svc 403s a
	// session bearer here ("API key credential required").
	{Method: "GET", Pattern: "/api/v1/auth/api-keys/self", Queue: "rpc.identity.api_key.self", Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/auth/api-keys", Queue: "rpc.identity.create_api_key", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 201},
	{Method: "PATCH", Pattern: "/api/v1/auth/api-keys/{id}", Queue: "rpc.identity.update_api_key", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/api-keys/{id}", Queue: "rpc.identity.revoke_api_key", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// Quota: the key's budget at both scopes it is subject to (its own and its
	// workspace's), and the override write. ``self/quota`` is the keyed
	// client's own view, gated the same way ``self`` is.
	{Method: "GET", Pattern: "/api/v1/auth/api-keys/self/quota", Queue: "rpc.identity.api_key.self_quota", Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/auth/api-keys/{id}/quota", Queue: "rpc.identity.api_key.quota_usage", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "PUT", Pattern: "/api/v1/auth/api-keys/{id}/quota", Queue: "rpc.identity.api_key.quota_set", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// player linking
	{Method: "POST", Pattern: "/api/v1/auth/player/link", Queue: "rpc.identity.player.link", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 201},
	{Method: "DELETE", Pattern: "/api/v1/auth/player/unlink/{player_id}", Queue: "rpc.identity.player.unlink", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "GET", Pattern: "/api/v1/auth/player/linked", Queue: "rpc.identity.player.linked", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/player/merge-request/{player_id}", Queue: "rpc.identity.player.request_merge", Query: []string{"question_id"}, Auth: edge.AuthRequired, SessionOnly: true},
}

// AdminDocRoutes documents the RBAC admin endpoints and the service-to-service
// token endpoints.
var AdminDocRoutes = []edge.RouteSpec{
	// service auth (machine-to-machine)
	{Method: "POST", Pattern: "/api/v1/auth/service/token", Queue: "rpc.identity.service_token", Body: true, Auth: edge.AuthNone},
	{Method: "POST", Pattern: "/api/v1/auth/service/validate", Queue: "rpc.identity.validate_service_token", Body: true, Auth: edge.AuthNone},
	{Method: "POST", Pattern: "/api/v1/auth/service/invalidate-session/{user_id}", Queue: "rpc.identity.invalidate_session", Auth: edge.AuthRequired, Success: 204},
	// permissions
	{Method: "GET", Pattern: "/api/v1/auth/rbac/permissions", Queue: "rpc.identity.rbac.list_permissions", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/permissions", Queue: "rpc.identity.rbac.create_permission", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 201},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/permissions/{permission_id}", Queue: "rpc.identity.rbac.delete_permission", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// roles
	{Method: "GET", Pattern: "/api/v1/auth/rbac/roles", Queue: "rpc.identity.rbac.list_roles", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/roles", Queue: "rpc.identity.rbac.create_role", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 201},
	{Method: "GET", Pattern: "/api/v1/auth/rbac/roles/{role_id}", Queue: "rpc.identity.rbac.get_role", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "PATCH", Pattern: "/api/v1/auth/rbac/roles/{role_id}", Queue: "rpc.identity.rbac.update_role", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/roles/{role_id}", Queue: "rpc.identity.rbac.delete_role", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// user ↔ role/player administration
	{Method: "GET", Pattern: "/api/v1/auth/rbac/users", Queue: "rpc.identity.rbac.list_auth_users", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/users/assign-role", Queue: "rpc.identity.rbac.assign_role", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/users/remove-role", Queue: "rpc.identity.rbac.remove_role", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "GET", Pattern: "/api/v1/auth/rbac/users/{user_id}", Queue: "rpc.identity.rbac.get_auth_user", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/users/{user_id}", Queue: "rpc.identity.rbac.delete_auth_user", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "GET", Pattern: "/api/v1/auth/rbac/users/{user_id}/roles", Queue: "rpc.identity.rbac.get_user_roles", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "GET", Pattern: "/api/v1/auth/rbac/users/{user_id}/denies", Queue: "rpc.identity.rbac.list_user_denies", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/users/{user_id}/denies", Queue: "rpc.identity.rbac.add_user_deny", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/users/{user_id}/denies/{permission_id}", Queue: "rpc.identity.rbac.remove_user_deny", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/auth/rbac/users/{user_id}/linked-players", Queue: "rpc.identity.rbac.assign_linked_player", Body: true, Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/users/{user_id}/linked-players/{player_id}", Queue: "rpc.identity.rbac.remove_linked_player", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// oauth connections + sessions (read/manage)
	{Method: "GET", Pattern: "/api/v1/auth/rbac/oauth-connections", Queue: "rpc.identity.rbac.list_oauth_connections", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/auth/rbac/oauth-connections/{connection_id}", Queue: "rpc.identity.rbac.delete_oauth_connection", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	{Method: "GET", Pattern: "/api/v1/auth/rbac/sessions", Queue: "rpc.identity.rbac.list_sessions", Auth: edge.AuthRequired, SessionOnly: true},
}
