// Command gateway is the thin Go edge service: REST API (typed RPC) + WebSocket
// hub + local JWT validation. Phase 0 of the gateway architecture rewrite.
//
// It replaces Kong (REST routing) and realtime-service (WebSocket fan-out) with
// a single binary. Business logic stays in the existing services; the gateway
// only routes HTTP, validates JWTs locally, and relays the Redis realtime bus
// to WebSocket subscribers.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/getsentry/sentry-go"
	sentryhttp "github.com/getsentry/sentry-go/http"
	"github.com/redis/go-redis/v9"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/acl"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/analytics"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/apidocs"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/apierr"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/apiver"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/app"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/auth"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/balancer"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/cachecontrol"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/clientip"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/config"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/db"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/discord"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/events"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/httplog"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/identity"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/metrics"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/observability"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/openapi"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/principal"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/ratelimit"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/replay"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/respcache"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/rpc"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/safego"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stats"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stream"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/tournament"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/tracing"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/upload"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/workspace"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/ws"
)

func main() {
	if err := run(); err != nil {
		slog.New(slog.NewJSONHandler(os.Stderr, nil)).Error("gateway exited with error", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	// Sentry: error monitoring + tracing + logs. No-op when SENTRY_DSN is empty.
	flush, err := observability.Init(cfg)
	if err != nil {
		return err
	}
	defer flush(2 * time.Second)
	logger := observability.NewLogger(cfg)
	// Make the gateway logger the slog default so background-goroutine panic
	// recovery (safego) and any ctx-less log calls route to Loki + Sentry too.
	slog.SetDefault(logger)

	// Process-wide settings read unsynchronized on the request path: set once,
	// before anything serves. Forwarding headers are believed only from these
	// peers (nginx); one memory budget bounds every in-flight upload.
	clientip.SetTrustedProxies(cfg.TrustedProxies)
	upload.SetMemoryBudget(cfg.UploadMemoryBudget)

	rootCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// OpenTelemetry tracing (OTLP gRPC -> otel-collector -> Tempo), joining the
	// distributed traces the Python services already emit. No-op when
	// TRACING_ENABLED is false. The deferred shutdown flushes buffered spans
	// after srv.Shutdown returns.
	traceShutdown, err := tracing.Init(rootCtx, cfg.Tracing, cfg.Sentry.Release, cfg.Environment, logger)
	if err != nil {
		return err
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = traceShutdown(ctx)
	}()

	// Postgres pool for read-only queries (event replay + ACL membership).
	pool, err := db.Connect(rootCtx, cfg.DatabaseURL, cfg.DBPgBouncer, cfg.DBMaxConns, cfg.DBStatementTimeout)
	if err != nil {
		return err
	}
	defer pool.Close()

	// Redis client for the realtime fan-in bus. ContextTimeoutEnabled makes
	// go-redis honor each call's context deadline at the socket: without it the
	// rate limiter's 250ms fail-open budget is ignored and a connected but
	// unresponsive Redis stalls every metered request for the 3s ReadTimeout.
	redisOpts, err := redis.ParseURL(cfg.RedisURL)
	if err != nil {
		return fmt.Errorf("parse redis url: %w", err)
	}
	redisOpts.ContextTimeoutEnabled = true
	rdb := redis.NewClient(redisOpts)
	defer func() { _ = rdb.Close() }()

	// Usage metrics (Prometheus): per-route request stats + active users. The
	// recorder buffers active-user IDs and flushes them to Redis (HyperLogLog).
	// Created before the RPC client so the bulkhead can report shed requests.
	mtr := metrics.New()
	activeUsers := metrics.NewRecorder(rdb, logger)

	// RPC client for calling identity-svc (and future headless domain services)
	// over RabbitMQ request-reply. Non-blocking: reconnects in the background.
	// Per-queue in-flight cap sheds overload with an immediate 503 (see
	// GATEWAY_RPC_MAX_INFLIGHT); every publish carries a TTL + x-deadline-ms.
	rpcClient := rpc.New(cfg.RabbitMQURL, logger,
		rpc.WithMaxInFlight(cfg.RPCMaxInFlight),
		rpc.WithShedHook(mtr.RPCShed),
	)
	defer func() { _ = rpcClient.Close() }()
	identityHandler := identity.NewHandler(rpcClient, logger)
	// Local EdDSA check of identity-svc's access tokens (public key only). Every
	// credential passes it before it may cost a validate_token RPC, and httplog
	// and metrics use it alone: resolving there would put the identity backend
	// on the access-log path.
	authn := auth.New(cfg.JWTPublicKey)
	// Tournament-service routes served via typed RPC through the shared edge
	// dispatcher. The resolver validates credentials via identity-svc and injects
	// the RBAC identity for auth'd routes as the cached reply bytes.
	resolver := principal.New(rpcClient, authn)
	tournamentEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)

	// WebSocket principals: the local check, then identity-svc for sessions
	// (revocation, superuser) and API keys alike. The TopicRevoker re-judges
	// live sockets with the same function.
	wsPrincipals := ws.Principals(authn, resolver.PrincipalToken)
	// Anti-brute-force throttle for the auth endpoints (per client IP + path).
	// Disabled (pass-through) when GATEWAY_AUTH_RATE_LIMIT <= 0.
	authLimiter := ratelimit.New(cfg.AuthRateLimit, cfg.AuthRateWindow).OnReject(mtr.RateLimited)
	// Separate limiter bounding ws.Handler's pre-handshake custom-domain
	// lookup per client IP: /ws itself carries no auth and no rate limit, so
	// without this an unauthenticated flood of distinct fake Origin headers
	// could drive unbounded DB/cache-write load (see acceptOptionsFor).
	// Disabled (pass-through) when GATEWAY_WS_CUSTOM_DOMAIN_RATE_LIMIT <= 0.
	wsCustomDomainLimiter := ratelimit.New(cfg.WSCustomDomainRateLimit, cfg.WSCustomDomainRateWindow)

	// Wiring: workspace store satisfies both ACL interfaces (resolver + members)
	// plus ws.CustomDomainResolver, so verified white-label custom-domain
	// origins (Phase 2) are allowed dynamically without widening the static
	// WS origin allowlist.
	hub := ws.NewHub()
	wsStore := workspace.New(pool)
	authz := acl.New(wsStore, wsStore, wsStore)
	wsHandler := ws.NewHandler(
		hub,
		wsPrincipals,
		authz,
		replay.New(pool, cfg.WSReplayLimit),
		cfg.WSIdleTimeout,
		logger,
		cfg.WSAllowedOrigins,
		wsStore,
		wsCustomDomainLimiter,
		activeUsers.Record,
		ws.Limits{
			MaxAnonConnsPerIP: cfg.WSMaxAnonConnsPerIP,
			MaxTopicsAnon:     cfg.WSMaxTopicsAnon,
			MaxTopicsAuth:     cfg.WSMaxTopicsAuth,
		},
	)

	// mux holds the REST surface only. The WebSocket endpoints and /health are
	// registered on the outer router below so they bypass the sentryhttp
	// middleware (which would otherwise open a transaction spanning the whole
	// long-lived WS connection, and trace every health probe).
	mux := http.NewServeMux()
	// Identity HTTP face (RPC into identity-svc).
	mux.HandleFunc("POST /api/v1/auth/validate", identityHandler.Validate)
	// Rate-limited (anti-brute-force): register/login/refresh + oauth callbacks.
	mux.HandleFunc("POST /api/v1/auth/register", authLimiter.Wrap(identityHandler.Register))
	mux.HandleFunc("POST /api/v1/auth/login", authLimiter.Wrap(identityHandler.Login))
	// Refresh meters only FAILED attempts (WrapFailures): legitimate rotations
	// from a shared VPN/NAT exit IP must not exhaust one flat per-IP budget and
	// 429 everyone behind it into a forced re-login.
	mux.HandleFunc("POST /api/v1/auth/refresh", authLimiter.WrapFailures(identityHandler.Refresh))
	mux.HandleFunc("POST /api/v1/auth/logout", identityHandler.Logout)
	mux.HandleFunc("POST /api/v1/auth/logout-all", identityHandler.LogoutAll)
	mux.HandleFunc("GET /api/v1/auth/sessions", identityHandler.Sessions)
	mux.HandleFunc("DELETE /api/v1/auth/sessions/{id}", identityHandler.RevokeSession)
	mux.HandleFunc("GET /api/v1/auth/me", identityHandler.Me)
	mux.HandleFunc("PATCH /api/v1/auth/me", identityHandler.UpdateMe)
	mux.HandleFunc("DELETE /api/v1/auth/me", identityHandler.DeleteMe)
	mux.HandleFunc("POST /api/v1/auth/set-password", identityHandler.SetPassword)
	mux.HandleFunc("POST /api/v1/auth/service/token", identityHandler.ServiceToken)
	mux.HandleFunc("POST /api/v1/auth/service/validate", identityHandler.ValidateService)
	mux.HandleFunc("POST /api/v1/auth/service/invalidate-session/{user_id}", identityHandler.InvalidateSession)
	// Top-level alias the frontend uses (use-oauth-providers / auth.service); the
	// original API exposed both this and the /oauth/providers path.
	mux.HandleFunc("GET /api/v1/auth/providers", identityHandler.OAuthProviders)
	mux.HandleFunc("GET /api/v1/auth/oauth/providers", identityHandler.OAuthProviders)
	mux.HandleFunc("GET /api/v1/auth/oauth/connections", identityHandler.OAuthConnections)
	mux.HandleFunc("GET /api/v1/auth/oauth/{provider}/url", identityHandler.OAuthURL)
	mux.HandleFunc("POST /api/v1/auth/oauth/{provider}/callback", authLimiter.Wrap(identityHandler.OAuthCallbackPost))
	mux.HandleFunc("POST /api/v1/auth/oauth/{provider}/link", identityHandler.OAuthLink)
	mux.HandleFunc("DELETE /api/v1/auth/oauth/{provider}/unlink", identityHandler.OAuthUnlink)
	// Custom-domain SSO ticket handoff (Task 8): redeems a one-time ticket
	// minted by the apex OAuth callback for the session tokens. Same
	// anti-brute-force posture as the other auth token-exchange endpoints.
	mux.HandleFunc("POST /api/v1/auth/sso/exchange", authLimiter.Wrap(identityHandler.SsoExchange))
	// Custom-domain account-linking end-ticket (Task 10R): redeems a
	// pending-link ticket minted by a custom-domain OAuth link callback and
	// attaches its provider identity to the bearer-authenticated caller.
	// Unlike sso/exchange above, this route IS authenticated.
	mux.HandleFunc("POST /api/v1/auth/link/complete", identityHandler.LinkComplete)
	mux.HandleFunc("GET /api/v1/auth/api-keys", identityHandler.ListApiKeys)
	// Key self-introspection: the calling key's own scopes/limits/expiry. The
	// literal "self" beats the /{id} patterns below by ServeMux specificity, and
	// none of those is a GET, so there is no ambiguity to resolve.
	mux.HandleFunc("GET /api/v1/auth/api-keys/self", identityHandler.SelfApiKey)
	mux.HandleFunc("POST /api/v1/auth/api-keys", identityHandler.CreateApiKey)
	mux.HandleFunc("PATCH /api/v1/auth/api-keys/{id}", identityHandler.UpdateApiKey)
	mux.HandleFunc("DELETE /api/v1/auth/api-keys/{id}", identityHandler.RevokeApiKey)
	// Quota: usage is a read of both applicable buckets, the PUT writes the
	// per-key override. ``self/quota`` is the keyed client's own budget, and
	// wins over /{id}/quota by the same ServeMux specificity as "self" above.
	mux.HandleFunc("GET /api/v1/auth/api-keys/self/quota", identityHandler.SelfApiKeyQuota)
	mux.HandleFunc("GET /api/v1/auth/api-keys/{id}/quota", identityHandler.ApiKeyQuota)
	mux.HandleFunc("PUT /api/v1/auth/api-keys/{id}/quota", identityHandler.SetApiKeyQuota)
	// RBAC admin (typed RPC into identity-svc; permission checks + cache
	// invalidation enforced in the worker's rbac_admin services).
	mux.HandleFunc("GET /api/v1/auth/rbac/permissions", identityHandler.RbacListPermissions)
	mux.HandleFunc("POST /api/v1/auth/rbac/permissions", identityHandler.RbacCreatePermission)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/permissions/{permission_id}", identityHandler.RbacDeletePermission)
	mux.HandleFunc("GET /api/v1/auth/rbac/roles", identityHandler.RbacListRoles)
	mux.HandleFunc("POST /api/v1/auth/rbac/roles", identityHandler.RbacCreateRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/roles/{role_id}", identityHandler.RbacGetRole)
	mux.HandleFunc("PATCH /api/v1/auth/rbac/roles/{role_id}", identityHandler.RbacUpdateRole)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/roles/{role_id}", identityHandler.RbacDeleteRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/users", identityHandler.RbacListAuthUsers)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/assign-role", identityHandler.RbacAssignRole)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/remove-role", identityHandler.RbacRemoveRole)
	mux.HandleFunc("GET /api/v1/auth/rbac/users/{user_id}", identityHandler.RbacGetAuthUser)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/users/{user_id}", identityHandler.RbacDeleteAuthUser)
	mux.HandleFunc("GET /api/v1/auth/rbac/users/{user_id}/roles", identityHandler.RbacGetUserRoles)
	mux.HandleFunc("GET /api/v1/auth/rbac/users/{user_id}/denies", identityHandler.RbacListUserDenies)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/{user_id}/denies", identityHandler.RbacAddUserDeny)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/users/{user_id}/denies/{permission_id}", identityHandler.RbacRemoveUserDeny)
	mux.HandleFunc("POST /api/v1/auth/rbac/users/{user_id}/linked-players", identityHandler.RbacAssignLinkedPlayer)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/users/{user_id}/linked-players/{player_id}", identityHandler.RbacRemoveLinkedPlayer)
	mux.HandleFunc("GET /api/v1/auth/rbac/oauth-connections", identityHandler.RbacListOAuthConnections)
	mux.HandleFunc("DELETE /api/v1/auth/rbac/oauth-connections/{connection_id}", identityHandler.RbacDeleteOAuthConnection)
	mux.HandleFunc("GET /api/v1/auth/rbac/sessions", identityHandler.RbacListSessions)
	// Player linking (typed RPC; identity-svc resolves the active user from the bearer).
	mux.HandleFunc("POST /api/v1/auth/player/link", identityHandler.PlayerLink)
	mux.HandleFunc("DELETE /api/v1/auth/player/unlink/{player_id}", identityHandler.PlayerUnlink)
	mux.HandleFunc("GET /api/v1/auth/player/linked", identityHandler.PlayerLinked)
	mux.HandleFunc("POST /api/v1/auth/player/merge-request/{player_id}", identityHandler.PlayerRequestMerge)
	// Current-user avatar (multipart -> base64 RPC body; the JSON path can't do it).
	// The resolver validates the bearer token before the multipart body is parsed.
	identityBinary := identity.NewBinary(identityHandler, resolver.Resolve)
	mux.HandleFunc("POST /api/v1/auth/me/avatar", identityBinary.AvatarSet)
	mux.HandleFunc("DELETE /api/v1/auth/me/avatar", identityBinary.AvatarDelete)
	// tournament-service: typed RPC reads + generic admin CRUD.
	// Public reads go through the anonymous response cache (respcache): one
	// upstream RPC per unique URL per TTL/invalidation window instead of one
	// per page view. Invalidated below by the worker's realtime
	// tournament-changed signal; nil (disabled) when GATEWAY_RESPONSE_CACHE_TTL=0.
	respCache := respcache.New(cfg.ResponseCacheTTL, logger).OnResult(mtr.CacheResult)
	respcache.RegisterCached(mux, tournamentEdge, tournament.PublicReadRoutes, tournament.PublicCacheableReads, respCache)
	tournamentEdge.Register(mux, tournament.AdminCrudRoutes)
	tournamentEdge.Register(mux, tournament.AdminMiscRoutes)
	tournamentEdge.Register(mux, tournament.DashboardRoutes)
	tournamentEdge.Register(mux, tournament.RegistrationAdminRoutes)
	tournamentEdge.Register(mux, tournament.IntegrationsRoutes)
	// PublicWriteRoutes are mostly writes (never cached), but the public
	// participants list rides here too — the heaviest anonymous read of a
	// registration-phase tournament, with no backend cache at all.
	respcache.RegisterCached(mux, tournamentEdge, tournament.PublicWriteRoutes, tournament.PublicWriteCacheableReads, respCache)
	// Scrim rooms (docs/plans/2026-08-12-scrim-rooms.md): per-viewer reads
	// (viewer_side / can_claim depend on the identity), so never cached.
	tournamentEdge.Register(mux, tournament.ScrimRoutes)
	// division-grids + admin/stages: ambiguous patterns under ServeMux -> subtree matcher.
	mux.Handle("/api/v1/division-grids/", tournamentEdge.Subtree(tournament.DivisionGridRoutes))
	mux.Handle("/api/v1/admin/stages/", tournamentEdge.Subtree(tournament.StageSubtreeRoutes))
	// registration-teams: the crest DELETE is ambiguous with the invite-revoke
	// pattern under ServeMux, so it rides the subtree matcher. The prefix is less
	// specific than PublicWriteRoutes' precise patterns, which still win.
	mux.Handle("/api/v1/registration-teams/", tournamentEdge.Subtree(tournament.RegistrationTeamSubtreeRoutes))
	// Team logo, registered-team crest and tournament cover/logo uploads:
	// multipart -> base64 RPC body; the JSON dispatcher can't do it.
	tournamentBinary := tournament.NewBinary(rpcClient, resolver.Resolve, logger)
	mux.HandleFunc("POST /api/v1/admin/teams/{team_id}/image", tournamentBinary.TeamImageUpload)
	mux.HandleFunc("POST /api/v1/registration-teams/{team_id}/image", tournamentBinary.RegistrationTeamImageUpload)
	mux.HandleFunc("POST /api/v1/admin/tournaments/{tournament_id}/images/{slot}", tournamentBinary.TournamentImageUpload)
	mux.HandleFunc("POST /api/v1/admin/tournament-sponsors/{sponsor_id}/logo", tournamentBinary.SponsorLogoUpload)
	mux.HandleFunc("POST /api/v1/admin/balancer/tournaments/{tournament_id}/registration-notes/{note_id}/attachments", tournamentBinary.RegistrationNoteAttachmentUpload)
	// analytics-service: typed RPC reads + job-control.
	analyticsEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	analyticsEdge.Register(mux, analytics.ReadRoutes)
	analyticsEdge.Register(mux, analytics.WriteRoutes)
	// stats-service domains folded into /api/v1 (match-log, OverFast rank,
	// achievement engine + rules admin, metadata sync, settings, bootstrap
	// importers), served as typed RPC.
	statsEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	statsEdge.Register(mux, stats.Routes)
	// Public player statistics, /users/[slug] profile and achievement reads.
	// Home-page aggregates and profile reads go through the same anonymous
	// response cache as the tournament page (mostly TTL-only — no per-user
	// realtime signal exists; see stats.PublicCacheableReads).
	respcache.RegisterCached(mux, statsEdge, stats.PublicReadRoutes, stats.PublicCacheableReads, respCache)
	// achievements get surface: ambiguous (/{id}/users vs /user/{user_id}) -> subtree.
	mux.Handle("/api/v1/achievements/", statsEdge.Subtree(stats.AchievementsSubtreeRoutes))
	// Annual recap: ordered subtree (cards/{token} vs {year}/...); both spellings so /api/v1/recap never 301s.
	recap := statsEdge.Subtree(stats.RecapRoutes)
	mux.Handle("/api/v1/recap", recap)
	mux.Handle("/api/v1/recap/", recap)
	// Multipart match-log upload (files[] -> base64 RPC body) the JSON dispatcher
	// can't handle.
	statsBinary := stats.NewBinary(rpcClient, resolver.Resolve, logger)
	mux.HandleFunc("POST /api/v1/admin/logs/upload", statsBinary.AdminLogsUpload)
	// Canonical match ingestion (workspace API key): raw-body relay for the document POST so its bytes are hashed
	// exactly as sent, plus the job read through the generic dispatcher.
	statsEdge.Register(mux, stats.IngestRoutes)
	mux.HandleFunc("POST /api/v1/stats/matches", stats.NewIngest(rpcClient, resolver.Resolve, logger).Submit)
	// Achievement rule/library/override admin: ambiguous patterns under ServeMux
	// (rules/export vs rules/{rule_id}) -> ordered subtree matcher. Mounted at the
	// shared /api/v1/admin/ws/ prefix; tournament's balancer-statuses routes there
	// are more specific and win, so the two coexist.
	mux.Handle("/api/v1/admin/ws/", statsEdge.Subtree(stats.AchievementAdminRoutes))
	// discord-service (the bot): the workspace Discord pickers and the
	// per-tournament match-log channel binding. It is the only process holding
	// the bot token, so guild reads land on it directly.
	discordEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	discordEdge.Register(mux, discord.Routes)
	// app-service: typed RPC public reads (catalog, disciplines, workspaces, the
	// users directory). The workspace directory/staff and /users/{name} slug
	// resolution ride the anonymous response cache (see app.PublicCacheableReads).
	appEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	respcache.RegisterCached(mux, appEdge, app.ReadRoutes, app.PublicCacheableReads, respCache)
	appEdge.Register(mux, app.WorkspaceWriteRoutes)
	appEdge.Register(mux, app.MetadataAdminRoutes)
	appEdge.Register(mux, app.UsersAdminRoutes)
	appEdge.Register(mux, app.QuotaAdminRoutes)
	appEdge.Register(mux, app.NotificationRoutes)
	respcache.RegisterCached(mux, appEdge, app.AnnouncementPublicRoutes, app.AnnouncementCacheableReads, respCache)
	appEdge.Register(mux, app.AnnouncementAdminRoutes)
	appEdge.Register(mux, app.NotificationAdminRoutes)
	appEdge.Register(mux, app.NotificationUserAdminRoutes)
	// Binary/multipart endpoints the JSON dispatcher can't handle: icon + asset
	// uploads (multipart -> base64 RPC) and the match-log download (base64 -> bytes).
	// The match-log link is browser-navigated, so its credential may arrive in the
	// session cookie instead of a header — hence the second resolver.
	appBinary := app.NewBinary(rpcClient, resolver.Resolve, resolver.ResolveWithSessionCookie, logger)
	mux.HandleFunc("POST /api/v1/workspaces/{id}/icon", appBinary.IconUpload)
	mux.HandleFunc("DELETE /api/v1/workspaces/{id}/icon", appBinary.IconDelete)
	mux.HandleFunc("POST /api/v1/assets/{asset_type}/{slug}", appBinary.AssetUpload)
	mux.HandleFunc("DELETE /api/v1/assets/{asset_type}/{slug}", appBinary.AssetDelete)
	mux.HandleFunc("GET /api/v1/matches/{match_id}/log", appBinary.MatchLog)
	// User avatar upload (relocated from parser-service).
	mux.HandleFunc("POST /api/v1/admin/users/{id}/avatar", appBinary.UserAvatarUpload)
	// balancer-service: typed RPC public config + admin balance/config + draft +
	// jobs. The HTTP balancer-service is decommissioned and no longer proxied; the
	// only un-migrated endpoint (SSE job stream) was dead code. Unmatched
	// /api/v1/balancer/* is guarded with 404 below.
	balancerEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	balancerEdge.Register(mux, balancer.PublicRoutes)
	balancerEdge.Register(mux, balancer.AdminRoutes)
	balancerEdge.Register(mux, balancer.RosterRoutes)
	// The draft room's board, tournament lookup and anonymous chat history ride
	// the response cache, scoped to the draft session (balancer.DraftCacheableReads).
	respcache.RegisterCached(mux, balancerEdge, balancer.DraftReadRoutes, balancer.DraftCacheableReads, respCache)
	respcache.RegisterCached(mux, balancerEdge, balancer.DraftRoutes, balancer.DraftCacheableReads, respCache)
	balancerEdge.Register(mux, balancer.JobRoutes)
	// Multipart uploads (multipart -> base64 RPC): teams-import + job-create.
	balancerBinary := balancer.NewBinary(rpcClient, resolver.Resolve, logger)
	mux.HandleFunc("POST /api/v1/balancer/tournaments/{tournament_id}/teams/import", balancerBinary.TeamsImport)
	mux.HandleFunc("POST /api/v1/balancer/jobs", balancerBinary.JobCreate)
	// The game source's bot-lobby webhook: public, its body is not JSON and its secret is a header, so it has its own
	// handler; the settings variant is acknowledged at the edge.
	mux.HandleFunc("POST /api/v1/lobby-bot/callback/{token}", balancerBinary.LobbyCallback)
	mux.HandleFunc("POST /api/v1/lobby-bot/callback/{token}/settings", balancerBinary.LobbyCallbackSettings)
	// stream-service: the tournament live-stream surface. The spectator read is
	// public and rides the anonymous response cache (TTL-only — see
	// stream.PublicCacheableReads); the repoll trigger is an operator action
	// behind stream.update.
	streamEdge := edge.NewRaw(rpcClient, logger, resolver.Identity)
	respcache.RegisterCached(mux, streamEdge, stream.PublicRoutes, stream.PublicCacheableReads, respCache)
	streamEdge.Register(mux, stream.AdminRoutes)
	// OBS broadcast: scene pages (public, never cached), caster panel, style editor.
	streamEdge.Register(mux, stream.CastPublicRoutes)
	streamEdge.Register(mux, stream.CastAdminRoutes)
	streamBinary := stream.NewBinary(rpcClient, resolver.Resolve, logger)
	mux.HandleFunc("POST /api/v1/streams/cast/{workspace_id}/assets", streamBinary.CastAssetUpload)
	// Catch-all: anything no typed route above claims is a JSON 404. The
	// gateway serves only its route table — nginx sends the frontend's paths
	// straight to Next — so there is nothing to fall through to.
	//
	// This is the ONLY namespace guard, and that is the point of folding auth,
	// analytics, balancer, streams, notifications and announcements inside the
	// version: each used to need a guard of its own, and each wrote a hand-rolled
	// `{"detail":"Not Found"}` that the v2 envelope never reached. `apiver`
	// rewrites every legacy spelling onto /api/v1/... before routing, so an
	// unmatched legacy path lands here too — with the right body shape for the
	// version it asked for.
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		apierr.WriteError(w, http.StatusNotFound, "Not Found", "", nil)
	})

	// Scalar API docs: two pages generated from the route tables above. The
	// public page (/api/docs) is always served; the admin page (/api/docs/admin)
	// is gated to non-production environments (config.Docs.AdminEnabled). The spec
	// + UI paths sit outside /api/v1, so they win over the "/" catch-all by
	// ServeMux specificity.
	publicGroups, adminGroups := apidocs.Groups()
	docs := openapi.New(cfg.Docs, openapi.Info{
		Title:       "anak-tournaments gateway API",
		Version:     cfg.Sentry.Release,
		Description: "Auto-generated from the gateway route tables. Request/response bodies are generic objects — the concrete schemas live in the domain services.",
	}, publicGroups, adminGroups)
	docs.Register(mux)

	// Relay the realtime Redis bus to WebSocket subscribers, and tee it into
	// the response cache's invalidator: the worker's tournament_changed
	// consumer publishes realtime:tournament:{id}:bracket after every
	// committed tournament write (via the transactional outbox), so cached
	// public reads drop the moment the backend's own cache does; a draft's
	// board/chat frames drop that session's cached reads the same way. The revoker
	// leg re-runs the topic ACL for live subscribers, because the ACL is
	// otherwise only evaluated at subscribe time: a chat.visibility_changed
	// frame re-checks that room (an organizer hiding a chat must cut off the
	// spectators already in it), realtime:workspace:{id}:visibility re-checks
	// everybody watching a tournament, a room or a draft (hiding a community must
	// cut off its outsiders), realtime:user:{id}:rbac drops that user's
	// cached memberships and re-checks every topic they hold (a removed member
	// must stop receiving the workspace). safego recovers a panic here
	// (unexpected Redis message format, etc.) instead of crashing the whole
	// process. The resolver leg drops a user's cached principals on the same
	// realtime:user:{id}:rbac frame — and runs FIRST, so the revoker's
	// re-validation of that user's sockets (a revoked session closes its
	// socket) reaches identity-svc instead of the cached verdict.
	// Invalidate before enqueueing notifications: clients may refetch as soon
	// as their writer pump delivers the event.
	// Every leg is also an events.Resetter: when the subscription to Redis is
	// re-established (frames may have been lost meanwhile) the principal,
	// response and ACL caches drop everything and the hub closes each socket
	// with 1012, so clients reconnect and replay from their cursor.
	legs := make([]events.Broadcaster, 0, 4)
	legs = append(legs, resolver)
	if respCache != nil {
		legs = append(legs, respCache)
	}
	legs = append(legs, ws.NewTopicRevoker(hub, authz, wsStore, wsPrincipals, logger), hub)
	bus := events.Fanout(legs...)
	subscriber := events.New(rdb, bus, logger)
	safego.Go(func() {
		if err := subscriber.Run(rootCtx); err != nil && !errors.Is(err, context.Canceled) {
			logger.Error("realtime subscriber stopped", "err", err)
		}
	})

	// Usage metrics: drain active-user writes to Redis, refresh gauges from the
	// hub + HyperLogLog, and serve /metrics on a dedicated internal port. All wrapped
	// with safego so a metrics-path panic can't take the gateway down.
	safego.Go(func() { activeUsers.Run(rootCtx) })
	safego.Go(func() { mtr.Sampler(rootCtx, activeUsers, hub, time.Minute) })
	safego.Go(func() {
		if err := mtr.Serve(rootCtx, ":"+cfg.MetricsPort, logger); err != nil {
			logger.Error("metrics server stopped", "err", err)
		}
	})

	// WebSocket handler with Sentry panic recovery. The read loop runs
	// synchronously in ServeHTTP, so a panic unwinds through this deferred
	// recover. Each connection gets its own cloned hub (the global hub's scope is
	// not safe for concurrent capture), carrying the request for context. The
	// query string (which may hold ?token=) is scrubbed by the BeforeSend hook.
	wsWithRecover := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hub := sentry.CurrentHub().Clone()
		hub.Scope().SetRequest(r)
		ctx := sentry.SetHubOnContext(r.Context(), hub)
		defer sentry.RecoverWithContext(ctx)
		wsHandler.ServeHTTP(w, r)
	})

	// REST middleware chain (outer to inner): Sentry -> tracing -> httplog ->
	// metrics -> mux. metrics shares httplog's *http.Request, so r.Pattern — set
	// by mux — is the matched route template for the access log and metrics
	// labels; httplog copies Pattern back to the tracing middleware's request so
	// the OTel span is named by route too. tracing sits outside httplog so the
	// request logger picks up the OTel trace_id and rpc.Call sees the span
	// context. Sentry stays outermost for per-request hub + panic recovery
	// (Repanic lets net/http's own recovery run after capture).
	// Anonymous per-IP throttle across the whole API mux, layered under the
	// coarse nginx limit_req. Inside the observability middleware so a throttled
	// 429 is still metered + access-logged. Disabled (pass-through) when
	// GATEWAY_ANON_RATE_LIMIT <= 0. Only a credential that actually checks out
	// is exempt: a valid session JWT (already parsed by httplog, see
	// auth.UserFromContext) or an API key identity-svc accepted (a cache hit on
	// the entry the per-key limiter and the route use anyway). Any other
	// bearer string is charged like no bearer at all.
	// cachecontrol sits just outside the limiter so every /api/* response —
	// including the limiter's own 429s — leaves with an explicit Cache-Control
	// when no upstream set one (an absent header invites heuristic caching of
	// viewer-dependent payloads by intermediaries).
	anonLimiter := ratelimit.New(cfg.AnonRateLimit, cfg.AnonRateWindow).OnReject(mtr.RateLimited)
	authenticated := func(r *http.Request) bool {
		if u, _ := auth.UserFromContext(r.Context()); u != nil {
			return true
		}
		key, _, err := resolver.APIKeyQuota(r)
		return key != "" && err == nil
	}
	// Per-key throttle for workspace-scoped API keys, wrapping the same mux one
	// layer further in, so its 429/401/503 are still metered, access-logged and
	// given a Cache-Control. The window is fixed at a minute: the budget it
	// spends is the key's own requests_per_minute (resolved by identity-svc from
	// the quota tables and carried as api_key.limits), and only
	// cfg.APIKeyRateLimit's default applies to a key that carries none. A key
	// identity-svc rejects is answered 401 here, and an identity outage 503,
	// so neither reaches a worker nor waits on a second validation.
	// resolver.APIKeyQuota short-circuits on the API-key prefix, so session and
	// anonymous traffic reach the mux without any added identity lookup.
	//
	// Metered in Redis over the realtime bus's client (no second pool), on the
	// q:key:{id}:rpm counter the Python usage view reads (the workers no longer
	// charge it): a key's published requests_per_minute is a contract, so it
	// cannot be multiplied by the replica count the way the local anon/auth
	// guardrails are. Fails open.
	apiKeyLimiter := ratelimit.New(cfg.APIKeyRateLimit, time.Minute).OnReject(mtr.RateLimited)
	apiKeyShared := ratelimit.NewRedis(rdb, apiKeyLimiter, logger, mtr.RateLimitRedisFallback)

	// QUOTA_EDGE_WORKSPACE_METERING widens that inner layer from "API keys only"
	// to EVERY request: the same q:key bucket and 429 for a key, plus its
	// workspace's q:ws:{id}:rpm bucket, the workspace ceiling enforced here, and
	// traffic no member can be billed for (anonymous visitors, non-members
	// reading a public page) counted in q:pub:ws:{id}:rpm as statistics that
	// never refuse anyone. It needs Redis — the bucket is per tenant, not per
	// replica — so without a client the per-key-only wrapper stands. With the
	// flag off the wiring is unchanged.
	//
	// resolver.MeterCaller is why sessions get metered at all: unlike
	// APIKeyQuota it resolves EVERY bearer token, which costs one cache hit on
	// the entry the route itself is about to resolve anyway.
	metered := apiKeyShared.WrapAPIKey(mux, resolver.APIKeyQuota)
	if cfg.EdgeWorkspaceMetering && rdb != nil {
		metered = apiKeyShared.WrapMetered(mux, resolver.MeterCaller, wsStore.WorkspaceRequestsPerMinute)
	}
	apiSurface := apiver.Middleware(cachecontrol.Middleware(anonLimiter.WrapAnon(metered, authenticated)))
	instrumented := httplog.Middleware(mtr.Middleware(apiSurface, authn, activeUsers), logger, authn)
	traced := tracing.Middleware(instrumented)
	tracedMux := sentryhttp.New(sentryhttp.Options{Repanic: true}).Handle(traced)

	// Outer router: WS + health are served directly (bypassing tracing); every
	// other path falls through "/" to the traced REST surface.
	//
	// The socket is registered at all three spellings rather than rewritten,
	// because this mux sits OUTSIDE apiver — the middleware that folds legacy
	// paths onto the canonical one wraps the REST mux only, and putting a
	// long-lived hijacked connection behind it would buy nothing.
	root := http.NewServeMux()
	root.Handle("/api/v1/realtime/ws", wsWithRecover) // canonical
	root.Handle("/api/realtime/ws", wsWithRecover)    // legacy, sunset with LegacyPrefixes
	root.Handle("/ws", wsWithRecover)                 // legacy, the original spelling
	root.HandleFunc("GET /health", health)
	// Readiness, unlike /health: 503 while the RabbitMQ transport every REST
	// route rides on is down, and from the moment shutdown starts draining.
	// Liveness must not depend on the broker (a restart loop fixes nothing).
	var draining atomic.Bool
	root.HandleFunc("GET /ready", func(w http.ResponseWriter, _ *http.Request) {
		if draining.Load() || !rpcClient.Ready() {
			apierr.WriteError(w, http.StatusServiceUnavailable, "Not ready", "unavailable", nil)
			return
		}
		health(w, nil)
	})
	root.Handle("/", tracedMux)

	srv := &http.Server{
		Addr:    ":" + cfg.Port,
		Handler: root,
		// Bound header + body reads to blunt slowloris (a client dribbling the
		// request byte-by-byte). ReadTimeout only limits reading the REQUEST and
		// does not cap long RPC processing. WriteTimeout bounds the whole
		// response (body read + RPC + write) against a peer that stops reading;
		// the default 180s matches nginx's proxy_read_timeout, above the 120s RPC
		// ceiling. Hijacking clears both deadlines (net/http resets them), so
		// long-lived WebSockets are unaffected. IdleTimeout falls back to
		// ReadTimeout.
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      cfg.WriteTimeout,
	}

	// Docker's DNS lists this copy from its first moment, and server-side rendering calls `gateway` directly. A refused
	// connection sends that caller on to the copy still serving, a 503 does not, so the port opens once RPC is
	// connected. Bounded, but longer than ops/deploy/rollout.sh waits for a copy: without a broker /health has to answer
	// in the end.
	for deadline := time.Now().Add(200 * time.Second); !rpcClient.Ready() && time.Now().Before(deadline) && rootCtx.Err() == nil; {
		time.Sleep(50 * time.Millisecond)
	}

	serveErr := make(chan error, 1)
	go func() {
		logger.Info("gateway listening", "port", cfg.Port)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErr <- err
		}
	}()

	select {
	case <-rootCtx.Done():
		logger.Info("shutdown signal received")
	case err := <-serveErr:
		return err
	}

	// Readiness goes 503 first, then WebSocket connections are closed
	// explicitly: Shutdown does not wait for hijacked connections, so without
	// this they would be cut at process exit.
	draining.Store(true)
	hub.CloseAll()

	// Drain in-flight REST requests for GATEWAY_SHUTDOWN_TIMEOUT (keep the
	// container's stop_grace_period above it). Whatever is still running then is
	// cut explicitly rather than by the process exit.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Warn("shutdown drain timed out; closing remaining connections", "err", err)
		return srv.Close()
	}
	return nil
}

func health(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"status":"ok"}`))
}
