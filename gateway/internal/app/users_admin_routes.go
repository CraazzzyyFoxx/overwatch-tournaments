package app

import "github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"

// UsersAdminRoutes are the user + identity admin CRUD + profile-merge endpoints,
// relocated from parser-service into app-service (which owns user reads). All
// require auth; fine-grained ACL is enforced in the worker handler: user CRUD =
// "user.<action>", merge = superuser, social identity add/update/delete/primary =
// superuser, social visibility = "user.read". Served under /api/v1/admin/users/*
// (frontend calls apiFetch("app", "admin/users...")). Avatar upload is
// multipart -> a base64 binary handler (see binary.go), not in this table.
var UsersAdminRoutes = []edge.RouteSpec{
	// user CRUD
	{Method: "GET", Pattern: "/api/v1/admin/users", Queue: "rpc.app.users.admin_list", AllQuery: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/users", Queue: "rpc.app.users.admin_create", Body: true, Auth: edge.AuthRequired},
	// profile merge (superuser in handler)
	{Method: "POST", Pattern: "/api/v1/admin/users/merge/preview", Queue: "rpc.app.users.merge_preview", Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/users/merge/execute", Queue: "rpc.app.users.merge_execute", Body: true, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/users/{id}", Queue: "rpc.app.users.admin_update", IDParam: "id", Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/users/{id}", Queue: "rpc.app.users.admin_delete", IDParam: "id", Auth: edge.AuthRequired, Success: 204},
	// Social identities (unified) — all return the refreshed UserRead (200 + body)
	{Method: "POST", Pattern: "/api/v1/admin/users/{id}/social", Queue: "rpc.app.users.social_add", IDParam: "id", Body: true, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/users/{id}/social/{account_id}", Queue: "rpc.app.users.social_update", IDParam: "id", Path: []string{"account_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/users/{id}/social/{account_id}/verify", Queue: "rpc.app.users.social_verify", IDParam: "id", Path: []string{"account_id"}, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/users/{id}/social/{account_id}", Queue: "rpc.app.users.social_delete", IDParam: "id", Path: []string{"account_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/users/{id}/social/{account_id}/primary", Queue: "rpc.app.users.social_set_primary", IDParam: "id", Path: []string{"account_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/users/{id}/social/{account_id}/visibility", Queue: "rpc.app.users.social_set_visibility", IDParam: "id", Path: []string{"account_id"}, Body: true, Auth: edge.AuthRequired},
	// avatar delete (JSON; upload is the multipart binary handler)
	{Method: "DELETE", Pattern: "/api/v1/admin/users/{id}/avatar", Queue: "rpc.app.users.avatar_delete", IDParam: "id", Auth: edge.AuthRequired},
	// Self-service: the current user manages their OWN player's social accounts.
	// Capability "account.social" (deny-aware) is enforced in the worker; adding
	// is OAuth-only (identity link flow), so there's no self "add" route here.
	// Hide-only: users set-primary + toggle global visibility; full delete is
	// superuser-only (the /admin/users/{id}/social DELETE above).
	{Method: "GET", Pattern: "/api/v1/me/social", Queue: "rpc.app.users.me_social_list", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/me/social/{account_id}/primary", Queue: "rpc.app.users.me_social_set_primary", Path: []string{"account_id"}, Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/me/social/{account_id}/visibility", Queue: "rpc.app.users.me_social_set_visibility", Path: []string{"account_id"}, Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// Global stream-privacy veto for the current user's OWN player. Distinct
	// from the per-account visibility above: that one hides a social account
	// from the public profile, this one stops the live stream from surfacing on
	// tournament pages at all (and overrides the per-tournament Stream POV
	// opt-in in a registration).
	{Method: "POST", Pattern: "/api/v1/me/stream-visibility", Queue: "rpc.app.users.me_set_stream_visibility", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// Shows the current user's own play sessions on their public profile; private until they turn it on.
	{Method: "POST", Pattern: "/api/v1/me/sessions-visibility", Queue: "rpc.app.users.me_set_sessions_visibility", Body: true, Auth: edge.AuthRequired, SessionOnly: true},
	// Favorite players: account-scoped bookmarks keyed by the caller's own
	// auth_user_id (not by a linked player of their own), so no capability
	// beyond "this is my account" is required.
	{Method: "GET", Pattern: "/api/v1/me/favorite-players", Queue: "rpc.app.users.me_favorites_list", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "POST", Pattern: "/api/v1/me/favorite-players/{id}", Queue: "rpc.app.users.me_favorite_add", IDParam: "id", Auth: edge.AuthRequired, SessionOnly: true},
	{Method: "DELETE", Pattern: "/api/v1/me/favorite-players/{id}", Queue: "rpc.app.users.me_favorite_remove", IDParam: "id", Auth: edge.AuthRequired, SessionOnly: true, Success: 204},
	// Self-service workspace creation (design §4.1): guild picker for the
	// discord-guild verify flow above -- lists Discord guilds the caller
	// administers, via identity-service's OAuth guild scope. Actor-scoped
	// passthrough, no workspace_id yet at this point.
	{Method: "GET", Pattern: "/api/v1/me/discord-guilds", Queue: "rpc.app.workspaces.my_discord_guilds", Auth: edge.AuthRequired, SessionOnly: true},
}
