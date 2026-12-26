package tournament

import (
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

// regReadTimeout bounds the admin registration reads (list/form/history/status
// catalogs). They are indexed workspace-scoped queries — slower than the
// balancer point reads (the list joins users + statuses), but nowhere near the
// 120s edge default reserved for writes, imports, and exports.
const regReadTimeout = 30 * time.Second

// RegistrationAdminRoutes are the bespoke admin registration + registration-status
// endpoints served by typed RPC methods in src/rpc/registration_admin.py. Each
// requires an authenticated user; the worker enforces the same per-resource
// workspace permission the original FastAPI dependency did.
//
// Mirrors src/routes/admin/registration.py (router prefix /balancer) and
// src/routes/admin/registration_status.py (router prefix /ws/{workspace_id}/
// balancer-statuses). The admin_router prefix is /admin and the app root_path is
// /api/v1, so the full external paths are /api/v1/admin/<prefix><route>.
//
// IDParam copies the path param to data["id"] (the worker reads it via _require_id).
// Path copies the named path params verbatim into the body (worker reads them by
// name): the status routes are workspace-scoped (workspace_id/status_id/scope/slug)
// and the rank-history route needs user_id + a workspace_id query param. The list
// endpoint forwards all query params (status/inclusion/source filters + include_deleted).
var RegistrationAdminRoutes = []edge.RouteSpec{
	// ── registration.py (/balancer) ──────────────────────────────────────
	// registration-form get/upsert (keyed by tournament_id).
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-form", Queue: "rpc.tournament.reg_form_get", IDParam: "tournament_id", Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-form", Queue: "rpc.tournament.reg_form_upsert", IDParam: "tournament_id", Body: true, Auth: edge.AuthRequired},
	// Workspace form templates — named question sets, copied onto a tournament's
	// form on apply. The two tournament-scoped routes key on the TOURNAMENT
	// (IDParam) because that is what the worker authorizes against; the template
	// id rides in the body, scoped to the workspace that resolved to.
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-form/apply-template", Queue: "rpc.tournament.regform_template_apply", IDParam: "tournament_id", Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-form/save-template", Queue: "rpc.tournament.regform_template_save_from_form", IDParam: "tournament_id", Body: true, Auth: edge.AuthRequired, Success: 201},
	// list registrations (status/inclusion/source filters + include_deleted) -> AllQuery.
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations", Queue: "rpc.tournament.reg_list", IDParam: "tournament_id", AllQuery: true, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	// create manual registration (201).
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations", Queue: "rpc.tournament.reg_create_manual", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired, Success: 201},
	// per-registration mutations (keyed by registration_id).
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}", Queue: "rpc.tournament.reg_update", IDParam: "registration_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/approve", Queue: "rpc.tournament.reg_approve", IDParam: "registration_id", Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/reject", Queue: "rpc.tournament.reg_reject", IDParam: "registration_id", Body: true, BodyOptional: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/include", Queue: "rpc.tournament.reg_include_balancer", IDParam: "registration_id", Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/withdraw", Queue: "rpc.tournament.reg_withdraw", IDParam: "registration_id", Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/restore", Queue: "rpc.tournament.reg_restore", IDParam: "registration_id", Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}", Queue: "rpc.tournament.reg_delete", IDParam: "registration_id", Query: []string{"registration_node_id"}, Auth: edge.AuthRequired, Success: 204},
	// Organizer notes (registration_notes.py). Tournament-scoped like the team
	// routes: IDParam is the tournament the worker authorizes against; note and
	// attachment ids ride in Path because the worker checks they belong to it.
	// The multipart attachment upload is binary.go (+ BinaryDocRoutes).
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes", Queue: "rpc.tournament.regnote_list", IDParam: "tournament_id", Query: []string{"registration_id", "registration_team_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/counts", Queue: "rpc.tournament.regnote_counts", IDParam: "tournament_id", Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes", Queue: "rpc.tournament.regnote_create", IDParam: "tournament_id", Body: true, Auth: edge.AuthRequired, Success: 201},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/{note_id}", Queue: "rpc.tournament.regnote_update", IDParam: "tournament_id", Path: []string{"note_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/{note_id}", Queue: "rpc.tournament.regnote_delete", IDParam: "tournament_id", Path: []string{"note_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "DELETE", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/{note_id}/attachments/{attachment_id}", Queue: "rpc.tournament.regnote_attachment_delete", IDParam: "tournament_id", Path: []string{"note_id", "attachment_id"}, Auth: edge.AuthRequired},
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/{note_id}/attachments/{attachment_id}/url", Queue: "rpc.tournament.regnote_attachment_url", IDParam: "tournament_id", Path: []string{"note_id", "attachment_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	// registration-teams: the organizer's incomplete-team view (§8/§12.5) and
	// rejection. `IDParam` carries the tournament (that is what
	// `_tournament_ctx` authorizes against, via `data["id"]`); `team_id` rides in
	// `Path` because the service asserts the team belongs to that tournament —
	// without it, an organizer of one event could reject teams in another.
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams", Queue: "rpc.tournament.regteam_list", IDParam: "tournament_id", AllQuery: true, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/reject", Queue: "rpc.tournament.regteam_reject", IDParam: "tournament_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired},
	// Invite management from the organizer's side. Same `IDParam`/`Path` split and
	// the same reason: the service re-checks that the invite or team belongs to the
	// tournament being authorized against, because an invite id is global while
	// this permission is not.
	{Method: "GET", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/invite-history", Queue: "rpc.tournament.regteam_invite_history", IDParam: "tournament_id", Path: []string{"team_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "DELETE", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/invites/{invite_id}", Queue: "rpc.tournament.regteam_invite_revoke_admin", IDParam: "tournament_id", Path: []string{"invite_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/invite-cap/reset", Queue: "rpc.tournament.regteam_invite_cap_reset", IDParam: "tournament_id", Path: []string{"team_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}", Queue: "rpc.tournament.regteam_rename_admin", IDParam: "tournament_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/unlock", Queue: "rpc.tournament.regteam_unlock", IDParam: "tournament_id", Path: []string{"team_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/admission", Queue: "rpc.tournament.regteam_admission", IDParam: "tournament_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/notes", Queue: "rpc.tournament.regteam_notes", IDParam: "tournament_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/members/{registration_id}/place", Queue: "rpc.tournament.regteam_place_admin", IDParam: "tournament_id", Path: []string{"team_id", "registration_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registration-teams/{team_id}/members/attach", Queue: "rpc.tournament.regteam_attach_admin", IDParam: "tournament_id", Path: []string{"team_id"}, Body: true, Auth: edge.AuthRequired},
	// bulk + balancer-status mutations.
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations/bulk-approve", Queue: "rpc.tournament.reg_bulk_approve", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/balancer-status", Queue: "rpc.tournament.reg_set_balancer_status", IDParam: "registration_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations/bulk-add-to-balancer", Queue: "rpc.tournament.reg_bulk_add_balancer", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations/bulk-set-balancer-status", Queue: "rpc.tournament.reg_bulk_set_balancer_status", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	// rank-autofill preview/apply.
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations/rank-autofill/preview", Queue: "rpc.tournament.reg_rank_autofill_preview", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	{Method: "POST", Pattern: "/api/v1/admin/balancer/tournaments/{tournament_id}/registrations/rank-autofill/apply", Queue: "rpc.tournament.reg_rank_autofill_apply", IDParam: "tournament_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},
	// per-user rank history of ONE game (path user_id + query workspace_id and discipline, both required).
	{Method: "GET", Pattern: "/api/v1/admin/balancer/users/{user_id}/registration-rank-history", Queue: "rpc.tournament.reg_user_rank_history", Path: []string{"user_id"}, Query: []string{"workspace_id", "discipline"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	// check-in toggle.
	{Method: "PATCH", Pattern: "/api/v1/admin/balancer/registrations/{registration_id}/check-in", Queue: "rpc.tournament.reg_check_in", IDParam: "registration_id", Body: true, Query: []string{"registration_node_id"}, Auth: edge.AuthRequired},

	// ── registration_status.py (/ws/{workspace_id}/balancer-statuses) ─────
	// All routes are workspace-scoped via the path workspace_id (copied verbatim).
	{Method: "GET", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/catalog", Queue: "rpc.tournament.regstatus_catalog", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "GET", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses", Queue: "rpc.tournament.regstatus_list", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "POST", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/custom", Queue: "rpc.tournament.regstatus_create", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired, Success: 201},
	{Method: "PATCH", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/custom/{status_id}", Queue: "rpc.tournament.regstatus_update", Path: []string{"workspace_id", "status_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/custom/{status_id}", Queue: "rpc.tournament.regstatus_delete", Path: []string{"workspace_id", "status_id"}, Auth: edge.AuthRequired, Success: 204},
	{Method: "PUT", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/system/{scope}/{slug}", Queue: "rpc.tournament.regstatus_builtin_upsert", Path: []string{"workspace_id", "scope", "slug"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/ws/{workspace_id}/balancer-statuses/system/{scope}/{slug}", Queue: "rpc.tournament.regstatus_builtin_reset", Path: []string{"workspace_id", "scope", "slug"}, Auth: edge.AuthRequired, Success: 204},

	// Workspace subscription provider config — raw ids for now (guild id, role
	// mapping, broadcaster). A Discord-backed role picker is a later refinement.
	{Method: "GET", Pattern: "/api/v1/admin/ws/{workspace_id}/subscription-providers", Queue: "rpc.tournament.sub_config_list", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/admin/ws/{workspace_id}/subscription-providers", Queue: "rpc.tournament.sub_config_upsert", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},

	// Workspace subscription requirement — the admission rule every tournament in
	// the workspace inherits. Replaced wholesale (PUT, no PATCH): a partial merge of
	// an admission rule would be a silent policy change.
	{Method: "GET", Pattern: "/api/v1/admin/ws/{workspace_id}/subscription-requirement", Queue: "rpc.tournament.sub_requirement_get", Path: []string{"workspace_id"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "PUT", Pattern: "/api/v1/admin/ws/{workspace_id}/subscription-requirement", Queue: "rpc.tournament.sub_requirement_upsert", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired},

	// Workspace registration-form templates — the library side of the two
	// tournament routes above. PUT, not PATCH: a template IS its name plus its
	// question set, and a partial merge of a question set is not a thing.
	{Method: "GET", Pattern: "/api/v1/admin/ws/{workspace_id}/registration-form-templates", Queue: "rpc.tournament.regform_template_list", Path: []string{"workspace_id"}, Query: []string{"discipline"}, Auth: edge.AuthRequired, Timeout: regReadTimeout},
	{Method: "POST", Pattern: "/api/v1/admin/ws/{workspace_id}/registration-form-templates", Queue: "rpc.tournament.regform_template_create", Path: []string{"workspace_id"}, Body: true, Auth: edge.AuthRequired, Success: 201},
	{Method: "PUT", Pattern: "/api/v1/admin/ws/{workspace_id}/registration-form-templates/{template_id}", Queue: "rpc.tournament.regform_template_update", Path: []string{"workspace_id", "template_id"}, Body: true, Auth: edge.AuthRequired},
	{Method: "DELETE", Pattern: "/api/v1/admin/ws/{workspace_id}/registration-form-templates/{template_id}", Queue: "rpc.tournament.regform_template_delete", Path: []string{"workspace_id", "template_id"}, Auth: edge.AuthRequired, Success: 204},
}
