package identity

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/rpc"
)

type fakeCaller struct {
	resp     []byte
	err      error
	gotQueue string
	gotBody  []byte
	called   bool
}

func (f *fakeCaller) Call(_ context.Context, queue string, body []byte) ([]byte, error) {
	f.called = true
	f.gotQueue = queue
	f.gotBody = body
	return f.resp, f.err
}

func newHandler(c RPCCaller) *Handler {
	return NewHandler(c, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func doValidate(h *Handler, token string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/validate", nil)
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	w := httptest.NewRecorder()
	h.Validate(w, r)
	return w
}

func TestValidate_OK(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"sub":42,"username":"x"}}`)}
	w := doValidate(newHandler(caller), "tok123")

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if payload["sub"] != float64(42) {
		t.Fatalf("body = %v, want sub=42", payload)
	}
	if caller.gotQueue != queueValidateToken {
		t.Fatalf("queue = %q", caller.gotQueue)
	}
	var req map[string]string
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["token"] != "tok123" {
		t.Fatalf("rpc body token = %q", req["token"])
	}
}

func TestValidate_ErrorEnvelopeMapsStatus(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":false,"error":{"code":"unauthorized","message":"Could not validate credentials"}}`)}
	w := doValidate(newHandler(caller), "bad")

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	var body map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &body)
	if body["detail"] != "Could not validate credentials" {
		t.Fatalf("detail = %q", body["detail"])
	}
	if body["code"] != "unauthorized" {
		t.Fatalf("code = %q", body["code"])
	}
}

func TestValidate_NoAuthHeader(t *testing.T) {
	caller := &fakeCaller{}
	w := doValidate(newHandler(caller), "")

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	if caller.called {
		t.Fatal("RPC must not be called when no credentials are present")
	}
}

func TestValidate_RPCUnavailable(t *testing.T) {
	caller := &fakeCaller{err: rpc.ErrNotConnected}
	w := doValidate(newHandler(caller), "tok")

	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", w.Code)
	}
}

func TestValidate_BadEnvelope(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`not json`)}
	w := doValidate(newHandler(caller), "tok")

	if w.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502", w.Code)
	}
}

func TestLogin_ForwardsBodyAndMeta(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"access_token":"a","refresh_token":"r","token_type":"bearer"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader(`{"email":"e@x.com","password":"p"}`))
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Forwarded-For", "1.2.3.4")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).Login(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if caller.gotQueue != queueLogin {
		t.Fatalf("queue = %q", caller.gotQueue)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["email"] != "e@x.com" || req["user_agent"] != "UA/1" || req["ip_address"] != "1.2.3.4" {
		t.Fatalf("rpc body did not carry creds+meta: %v", req)
	}
	var tok map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &tok)
	if tok["access_token"] != "a" {
		t.Fatalf("token not echoed: %v", tok)
	}
}

func TestLogout_NoBearer(t *testing.T) {
	caller := &fakeCaller{}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", strings.NewReader(`{"refresh_token":"r"}`))
	w := httptest.NewRecorder()
	newHandler(caller).Logout(w, r)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	if caller.called {
		t.Fatal("RPC must not run without a bearer token")
	}
}

func TestLogout_ForwardsAccessToken(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":null}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/logout", strings.NewReader(`{"refresh_token":"rt"}`))
	r.Header.Set("Authorization", "Bearer acc")
	w := httptest.NewRecorder()
	newHandler(caller).Logout(w, r)

	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", w.Code)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["access_token"] != "acc" || req["refresh_token"] != "rt" {
		t.Fatalf("logout body = %v", req)
	}
}

// TestOAuthURL_ForwardsGuardHash (Task 10R fix 1): the optional
// guard_hash query param -- set only by the frontend's custom-domain apex
// bounce (oauth-login.ts) -- must reach identity-svc's rpc.identity.oauth_url
// alongside origin/redirect/action/csrf so it gets signed into the state.
func TestOAuthURL_ForwardsGuardHash(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"provider":"discord","url":"https://discord.example/authorize","state":"s"}}`)}
	r := httptest.NewRequest(http.MethodGet,
		"/api/v1/auth/oauth/discord/url?origin=https://tenant.example.com&redirect=/account&action=login&csrf=raw-csrf&guard_hash=abc123",
		nil)
	w := httptest.NewRecorder()
	newHandler(caller).OAuthURL(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["guard_hash"] != "abc123" {
		t.Fatalf("guard_hash = %v, want \"abc123\"", req["guard_hash"])
	}
}

// TestOAuthURL_OmittedGuardHashForwardsEmptyString documents that a
// platform-host flow (no guard_hash query param at all) forwards an empty
// string, not a missing key -- identity-svc treats an empty string the same
// as absent (never signs an empty "lg" into the state).
func TestOAuthURL_OmittedGuardHashForwardsEmptyString(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"provider":"discord","url":"https://discord.example/authorize","state":"s"}}`)}
	r := httptest.NewRequest(http.MethodGet,
		"/api/v1/auth/oauth/discord/url?origin=https://owt.craazzzyyfoxx.me&redirect=/&action=login&csrf=raw-csrf",
		nil)
	w := httptest.NewRecorder()
	newHandler(caller).OAuthURL(w, r)

	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["guard_hash"] != "" {
		t.Fatalf("guard_hash = %v, want \"\"", req["guard_hash"])
	}
}

// TestOAuthLink_NoBearer_StillCallsIdentity documents the Task 10R behavior
// change: unlike every other authenticated identity route, OAuthLink no
// longer rejects a missing bearer at the gateway -- identity-svc decides
// (branching on the signed OAuth state's origin) whether one is required.
func TestOAuthLink_NoBearer_StillCallsIdentity(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"mode":"link_ticket","ticket":"tic-1","origin":"https://tenant.example.com","redirect":"/account"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/discord/link", strings.NewReader(`{"code":"c","state":"s","csrf":"x"}`))
	w := httptest.NewRecorder()
	newHandler(caller).OAuthLink(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if !caller.called {
		t.Fatal("RPC must run even without a bearer token -- identity-svc decides (Task 10R)")
	}
}

// TestOAuthLink_NoBearer_BodyAccessTokenNeverReachesIdentity is the
// "hardening" test from the Task 10R brief: a client-supplied access_token
// in the body must never survive mergeBody's overwrite, whether or not a
// real bearer is present. With no bearer, the forwarded access_token must be
// the empty string, never the attacker-supplied value.
func TestOAuthLink_NoBearer_BodyAccessTokenNeverReachesIdentity(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"mode":"link_ticket","ticket":"tic-1","origin":"https://tenant.example.com","redirect":"/account"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/discord/link",
		strings.NewReader(`{"code":"c","state":"s","csrf":"x","access_token":"attacker-supplied"}`))
	w := httptest.NewRecorder()
	newHandler(caller).OAuthLink(w, r)

	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["access_token"] != "" {
		t.Fatalf("access_token = %v, want \"\" (body-supplied value must never survive)", req["access_token"])
	}
}

// TestOAuthLink_WithBearer_OverridesBodyAccessToken proves the same
// overwrite holds when a real bearer IS present: the server-computed
// access_token (from the Authorization header) always wins over whatever a
// client put in the JSON body.
func TestOAuthLink_WithBearer_OverridesBodyAccessToken(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"mode":"linked","message":"ok","provider":"discord","username":"u","origin":"https://owt.craazzzyyfoxx.me","redirect":"/account"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/oauth/discord/link",
		strings.NewReader(`{"code":"c","state":"s","csrf":"x","access_token":"attacker-supplied"}`))
	r.Header.Set("Authorization", "Bearer real-token")
	w := httptest.NewRecorder()
	newHandler(caller).OAuthLink(w, r)

	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["access_token"] != "real-token" {
		t.Fatalf("access_token = %v, want \"real-token\"", req["access_token"])
	}
}

func TestLinkComplete_NoBearer(t *testing.T) {
	caller := &fakeCaller{}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/link/complete", strings.NewReader(`{"ticket":"tic-1"}`))
	w := httptest.NewRecorder()
	newHandler(caller).LinkComplete(w, r)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	if caller.called {
		t.Fatal("RPC must not run without a bearer token -- this route is NOT public (unlike SsoExchange)")
	}
}

func TestLinkComplete_ForwardsAccessTokenAndTicket(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"message":"Discord account linked successfully","provider":"discord","username":"u"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/link/complete", strings.NewReader(`{"ticket":"tic-1"}`))
	r.Header.Set("Authorization", "Bearer acc")
	w := httptest.NewRecorder()
	newHandler(caller).LinkComplete(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if caller.gotQueue != queueLinkComplete {
		t.Fatalf("queue = %q", caller.gotQueue)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["access_token"] != "acc" || req["ticket"] != "tic-1" {
		t.Fatalf("link_complete body = %v", req)
	}
}

// TestLinkComplete_BodyAccessTokenNeverOverridesBearer guards the same
// footgun as OAuthLink above, for the new route.
func TestLinkComplete_BodyAccessTokenNeverOverridesBearer(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/link/complete",
		strings.NewReader(`{"ticket":"tic-1","access_token":"attacker-supplied"}`))
	r.Header.Set("Authorization", "Bearer real-token")
	w := httptest.NewRecorder()
	newHandler(caller).LinkComplete(w, r)

	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["access_token"] != "real-token" {
		t.Fatalf("access_token = %v, want \"real-token\"", req["access_token"])
	}
}

// TestLinkComplete_ForwardsGuard (Task 10R fix 1): "guard" -- the raw
// owt_xdomain_guard cookie value the frontend route read -- must reach
// identity-svc's rpc.identity.link_complete alongside "ticket"/access_token.
// mergeBody only overwrites "access_token"; every other client field
// (including "guard") passes through unfiltered, so no gateway code needs
// to name "guard" explicitly for it to be forwarded.
func TestLinkComplete_ForwardsGuard(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"message":"Discord account linked successfully","provider":"discord","username":"u"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/link/complete",
		strings.NewReader(`{"ticket":"tic-1","guard":"raw-guard-value"}`))
	r.Header.Set("Authorization", "Bearer acc")
	w := httptest.NewRecorder()
	newHandler(caller).LinkComplete(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["ticket"] != "tic-1" || req["guard"] != "raw-guard-value" || req["access_token"] != "acc" {
		t.Fatalf("link_complete body = %v", req)
	}
}

// TestSsoExchange_ForwardsGuard (Task 10R fix 1): same as LinkComplete
// above, but for the public /auth/sso/exchange route, which uses
// decodeRawBody (re-marshals the entire client body verbatim) rather than
// mergeBody.
func TestSsoExchange_ForwardsGuard(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"access_token":"a","refresh_token":"r"}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/sso/exchange",
		strings.NewReader(`{"ticket":"tic-1","guard":"raw-guard-value"}`))
	w := httptest.NewRecorder()
	newHandler(caller).SsoExchange(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if caller.gotQueue != queueSsoExchange {
		t.Fatalf("queue = %q", caller.gotQueue)
	}
	var req map[string]any
	_ = json.Unmarshal(caller.gotBody, &req)
	if req["ticket"] != "tic-1" || req["guard"] != "raw-guard-value" {
		t.Fatalf("sso_exchange body = %v", req)
	}
}

func TestRbacListSessions_ForwardsAllQuery(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"results":[],"total":0,"page":2,"per_page":25}}`)}
	r := httptest.NewRequest(http.MethodGet,
		"/api/v1/auth/rbac/sessions?page=2&per_page=25&sort=last_seen_at&order=desc&status=active", nil)
	r.Header.Set("Authorization", "Bearer acc")
	w := httptest.NewRecorder()
	newHandler(caller).RbacListSessions(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if caller.gotQueue != queueRbacListSessions {
		t.Fatalf("queue = %q", caller.gotQueue)
	}

	var req struct {
		AccessToken string              `json:"access_token"`
		Query       map[string][]string `json:"query"`
	}
	if err := json.Unmarshal(caller.gotBody, &req); err != nil {
		t.Fatal(err)
	}
	if req.AccessToken != "acc" {
		t.Fatalf("access_token = %q, want acc", req.AccessToken)
	}
	for key, want := range map[string]string{
		"page": "2", "per_page": "25", "sort": "last_seen_at", "order": "desc", "status": "active",
	} {
		got := req.Query[key]
		if len(got) != 1 || got[0] != want {
			t.Fatalf("query[%q] = %v, want [%q]", key, got, want)
		}
	}
}

func TestRbacListSessions_NoBearer(t *testing.T) {
	caller := &fakeCaller{}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/auth/rbac/sessions?page=1", nil)
	w := httptest.NewRecorder()
	newHandler(caller).RbacListSessions(w, r)

	if w.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", w.Code)
	}
	if caller.called {
		t.Fatal("RPC must not run without a bearer token")
	}
}

func TestClientMeta(t *testing.T) {
	// The trusted hop is the RIGHT-most X-Forwarded-For entry (nginx appends the
	// real peer via $proxy_add_x_forwarded_for); the left-most "9.9.9.9" is
	// client-supplied and must NOT be trusted.
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Forwarded-For", "9.9.9.9, 203.0.113.9")
	r.Header.Set("User-Agent", "Mozilla")
	ua, ip := clientMeta(r)
	if ua != "Mozilla" || ip != "203.0.113.9" {
		t.Fatalf("clientMeta = %q, %q, want \"Mozilla\", \"203.0.113.9\"", ua, ip)
	}

	// X-Real-IP (set by nginx to $remote_addr) wins over X-Forwarded-For.
	r = httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("X-Real-IP", "203.0.113.7")
	r.Header.Set("X-Forwarded-For", "9.9.9.9, 10.0.0.1")
	if _, ip = clientMeta(r); ip != "203.0.113.7" {
		t.Fatalf("clientMeta ip = %q, want \"203.0.113.7\"", ip)
	}

	// Spoofable vendor CDN headers are ignored (Cloudflare is not used).
	r = httptest.NewRequest(http.MethodGet, "/", nil)
	r.Header.Set("CF-Connecting-IP", "6.6.6.6")
	r.RemoteAddr = "192.0.2.5:5555"
	if _, ip = clientMeta(r); ip != "192.0.2.5" {
		t.Fatalf("clientMeta ip = %q, want \"192.0.2.5\"", ip)
	}
}

// The four bearer-authenticated helpers below never pass through
// edge.Dispatcher, so setClientMeta is the only thing that puts the caller's
// origin on their RPC bodies -- and these are exactly the routes writing the
// platform audit log's security rows. The key names are load-bearing:
// identity-svc reads data.get("ip_address")/data.get("user_agent"), so a
// synonym would silently drop the forensics.
func rpcClientMeta(t *testing.T, caller *fakeCaller) (userAgent, ip string) {
	t.Helper()
	var req struct {
		UserAgent string `json:"user_agent"`
		IPAddress string `json:"ip_address"`
	}
	if err := json.Unmarshal(caller.gotBody, &req); err != nil {
		t.Fatal(err)
	}
	return req.UserAgent, req.IPAddress
}

func TestAuthedFields_StampsClientMeta(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":null}`)}
	r := httptest.NewRequest(http.MethodDelete, "/api/v1/auth/player/unlink/7", nil)
	r.SetPathValue("player_id", "7")
	r.Header.Set("Authorization", "Bearer acc")
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Real-IP", "203.0.113.7")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).PlayerUnlink(w, r)

	if w.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", w.Code)
	}
	if ua, ip := rpcClientMeta(t, caller); ua != "UA/1" || ip != "203.0.113.7" {
		t.Fatalf("meta = %q/%q, want \"UA/1\"/\"203.0.113.7\"", ua, ip)
	}
	// The fixed path-param and the bearer must still ride along untouched.
	var req map[string]any
	if err := json.Unmarshal(caller.gotBody, &req); err != nil {
		t.Fatal(err)
	}
	if req["player_id"] != "7" || req["access_token"] != "acc" {
		t.Fatalf("rpc body lost its fields: %v", req)
	}
}

func TestPlayerRequestMerge_NamesThePlayerAndNeedsABearer(t *testing.T) {
	for bearer, status := range map[string]int{"Bearer acc": http.StatusOK, "": http.StatusUnauthorized} {
		caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"needs_confirmation":true}}`)}
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/player/merge-request/7?question_id=31", nil)
		r.SetPathValue("player_id", "7")
		r.Header.Set("Authorization", bearer)
		w := httptest.NewRecorder()
		newHandler(caller).PlayerRequestMerge(w, r)

		if w.Code != status {
			t.Fatalf("bearer %q: status = %d, want %d", bearer, w.Code, status)
		}
		if bearer == "" {
			if caller.gotQueue != "" {
				t.Fatalf("an anonymous call reached %s", caller.gotQueue)
			}
			continue
		}
		var req map[string]any
		if err := json.Unmarshal(caller.gotBody, &req); err != nil {
			t.Fatal(err)
		}
		if caller.gotQueue != queuePlayerRequestMerge || req["player_id"] != "7" || req["question_id"] != "31" || req["access_token"] != "acc" {
			t.Fatalf("rpc %s got %v", caller.gotQueue, req)
		}
	}
}

func TestAuthedAllQuery_StampsClientMetaOutsideQuery(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{"results":[],"total":0,"page":1,"per_page":25}}`)}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/auth/rbac/sessions?page=1", nil)
	r.Header.Set("Authorization", "Bearer acc")
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Real-IP", "203.0.113.7")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).RbacListSessions(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if ua, ip := rpcClientMeta(t, caller); ua != "UA/1" || ip != "203.0.113.7" {
		t.Fatalf("meta = %q/%q, want \"UA/1\"/\"203.0.113.7\"", ua, ip)
	}

	// The metadata must stay at the top level: build_query_model only ever
	// sees "query", and a stray key there would surface as a bogus filter.
	var req struct {
		Query map[string][]string `json:"query"`
	}
	if err := json.Unmarshal(caller.gotBody, &req); err != nil {
		t.Fatal(err)
	}
	if _, ok := req.Query["ip_address"]; ok {
		t.Fatalf("client metadata leaked into the query-params model: %v", req.Query)
	}
	if got := req.Query["page"]; len(got) != 1 || got[0] != "1" {
		t.Fatalf("query[page] = %v, want [\"1\"]", got)
	}
}

func TestAuthedMerge_ServerClientMetaOverridesBody(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{}}`)}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/player/link",
		strings.NewReader(`{"battle_tag":"x#1","ip_address":"6.6.6.6","user_agent":"forged"}`))
	r.Header.Set("Authorization", "Bearer acc")
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Real-IP", "203.0.113.7")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).PlayerLink(w, r)

	if w.Code != http.StatusCreated {
		t.Fatalf("status = %d, want 201", w.Code)
	}
	// A caller must never be able to forge the recorded origin of its own
	// mutation -- the server value overwrites the body's unconditionally.
	if ua, ip := rpcClientMeta(t, caller); ua != "UA/1" || ip != "203.0.113.7" {
		t.Fatalf("client-supplied metadata survived: %q/%q", ua, ip)
	}
	var req map[string]any
	if err := json.Unmarshal(caller.gotBody, &req); err != nil {
		t.Fatal(err)
	}
	if req["battle_tag"] != "x#1" {
		t.Fatalf("legitimate client field was dropped: %v", req)
	}
}

// DELETE /me carries the re-auth proof in an optional body: it reaches
// identity-svc next to the bearer's access token and the server-stamped client
// meta (neither forgeable from the body), and an empty body stays valid.
func TestDeleteMe_ForwardsOptionalBody(t *testing.T) {
	for name, body := range map[string]string{
		"password": `{"current_password":"hunter2","access_token":"forged","ip_address":"6.6.6.6"}`,
		"empty":    "",
	} {
		caller := &fakeCaller{resp: []byte(`{"ok":true,"data":null}`)}
		r := httptest.NewRequest(http.MethodDelete, "/api/v1/auth/me", strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer acc")
		r.RemoteAddr = "127.0.0.1:1234"
		r.Header.Set("X-Real-IP", "203.0.113.7")
		w := httptest.NewRecorder()
		newHandler(caller).DeleteMe(w, r)

		if w.Code != http.StatusNoContent || caller.gotQueue != queueDeleteMe {
			t.Fatalf("%s: status=%d queue=%q, want 204 to %s", name, w.Code, caller.gotQueue, queueDeleteMe)
		}
		var req map[string]any
		if err := json.Unmarshal(caller.gotBody, &req); err != nil {
			t.Fatal(err)
		}
		if req["access_token"] != "acc" || req["ip_address"] != "203.0.113.7" {
			t.Fatalf("%s: bearer/meta must win over the body, got %v", name, req)
		}
		if got, sent := req["current_password"]; (name == "password") != sent || (sent && got != "hunter2") {
			t.Fatalf("%s: current_password = %v (sent=%v)", name, got, sent)
		}
	}
}

func TestAuthedNoBody_StampsClientMeta(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":[]}`)}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/auth/player/linked", nil)
	r.Header.Set("Authorization", "Bearer acc")
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Real-IP", "203.0.113.7")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).PlayerLinked(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", w.Code)
	}
	if ua, ip := rpcClientMeta(t, caller); ua != "UA/1" || ip != "203.0.113.7" {
		t.Fatalf("meta = %q/%q, want \"UA/1\"/\"203.0.113.7\"", ua, ip)
	}
}

// TestAuthedHelpers_LeftmostForwardedHopNeverWins runs all four helpers with a
// client-forged left-most X-Forwarded-For entry present. The audited row must
// carry the nginx-set X-Real-IP, never the forgeable hop.
func TestAuthedHelpers_LeftmostForwardedHopNeverWins(t *testing.T) {
	cases := []struct {
		name   string
		resp   []byte
		newReq func() *http.Request
		invoke func(*Handler, http.ResponseWriter, *http.Request)
	}{
		{
			name: "authedFields",
			resp: []byte(`{"ok":true,"data":null}`),
			newReq: func() *http.Request {
				r := httptest.NewRequest(http.MethodDelete, "/api/v1/auth/player/unlink/7", nil)
				r.SetPathValue("player_id", "7")
				return r
			},
			invoke: (*Handler).PlayerUnlink,
		},
		{
			name: "authedAllQuery",
			resp: []byte(`{"ok":true,"data":{"results":[],"total":0,"page":1,"per_page":25}}`),
			newReq: func() *http.Request {
				return httptest.NewRequest(http.MethodGet, "/api/v1/auth/rbac/sessions?page=1", nil)
			},
			invoke: (*Handler).RbacListSessions,
		},
		{
			name: "authedMerge",
			resp: []byte(`{"ok":true,"data":{}}`),
			newReq: func() *http.Request {
				return httptest.NewRequest(http.MethodPost, "/api/v1/auth/player/link",
					strings.NewReader(`{"battle_tag":"x#1","ip_address":"9.9.9.9"}`))
			},
			invoke: (*Handler).PlayerLink,
		},
		{
			name:   "authedNoBody",
			resp:   []byte(`{"ok":true,"data":[]}`),
			newReq: func() *http.Request { return httptest.NewRequest(http.MethodGet, "/api/v1/auth/player/linked", nil) },
			invoke: (*Handler).PlayerLinked,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			caller := &fakeCaller{resp: tc.resp}
			r := tc.newReq()
			r.Header.Set("Authorization", "Bearer acc")
			r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
			r.Header.Set("X-Real-IP", "203.0.113.7")
			r.Header.Set("X-Forwarded-For", "9.9.9.9, 10.0.0.1")
			r.Header.Set("User-Agent", "UA/1")
			w := httptest.NewRecorder()
			tc.invoke(newHandler(caller), w, r)

			if !caller.called {
				t.Fatal("RPC did not run")
			}
			ua, ip := rpcClientMeta(t, caller)
			if ip != "203.0.113.7" {
				t.Fatalf("ip_address = %q, want the nginx-set \"203.0.113.7\"", ip)
			}
			if ua != "UA/1" {
				t.Fatalf("user_agent = %q, want \"UA/1\"", ua)
			}
		})
	}
}

// Without X-Real-IP the trusted value is the RIGHT-most X-Forwarded-For hop
// (appended by nginx), still never the client-supplied left-most one.
func TestAuthedFields_TrustsRightmostForwardedHop(t *testing.T) {
	caller := &fakeCaller{resp: []byte(`{"ok":true,"data":null}`)}
	r := httptest.NewRequest(http.MethodDelete, "/api/v1/auth/player/unlink/7", nil)
	r.SetPathValue("player_id", "7")
	r.Header.Set("Authorization", "Bearer acc")
	r.RemoteAddr = "127.0.0.1:1234" // a trusted proxy: forwarding headers from other peers are ignored
	r.Header.Set("X-Forwarded-For", "9.9.9.9, 203.0.113.9")
	r.Header.Set("User-Agent", "UA/1")
	w := httptest.NewRecorder()
	newHandler(caller).PlayerUnlink(w, r)

	if _, ip := rpcClientMeta(t, caller); ip != "203.0.113.9" {
		t.Fatalf("ip_address = %q, want \"203.0.113.9\"", ip)
	}
}

// A JSON `null` body decodes to a nil map: the merging helpers then panicked
// writing into it (bodyWithMeta: login/refresh/OAuth; mergeBody: the bearer
// routes), and decodeRawBody relayed a null RPC body. All are a plain 400.
func TestNullBody_Rejected(t *testing.T) {
	for _, tc := range []struct {
		name   string
		target string
		invoke func(*Handler, http.ResponseWriter, *http.Request)
	}{
		{"bodyWithMeta", "/api/v1/auth/login", (*Handler).Login},
		{"mergeBody", "/api/v1/auth/player/link", (*Handler).PlayerLink},
		{"decodeRawBody", "/api/v1/auth/register", (*Handler).Register},
	} {
		t.Run(tc.name, func(t *testing.T) {
			caller := &fakeCaller{}
			r := httptest.NewRequest(http.MethodPost, tc.target, strings.NewReader("null"))
			r.Header.Set("Authorization", "Bearer acc")
			w := httptest.NewRecorder()
			tc.invoke(newHandler(caller), w, r)
			if w.Code != http.StatusBadRequest || caller.called {
				t.Fatalf("code=%d called=%v, want 400 and no RPC", w.Code, caller.called)
			}
		})
	}
}

// TestBodyIsReadWhole: these bodies are decoded into maps, and some of the routes
// need no credential, so an oversized one is refused before it can fill the heap.
// A lone Decode stopped at the end of the object: the tail after it was neither
// counted nor refused.
func TestBodyIsReadWhole(t *testing.T) {
	sized := func(size int) string { return `{"a":"` + strings.Repeat("x", size-len(`{"a":""}`)) + `"}` }
	for name, serve := range map[string]func(*Handler) http.HandlerFunc{
		"decodeRawBody": func(h *Handler) http.HandlerFunc { return h.ServiceToken },
		"bodyWithMeta":  func(h *Handler) http.HandlerFunc { return h.Login },
		"mergeBody":     func(h *Handler) http.HandlerFunc { return h.UpdateMe },
	} {
		for _, tc := range []struct {
			name, body string
			status     int
		}{
			{"at the limit", sized(maxJSONBody), http.StatusOK},
			{"over the limit", sized(maxJSONBody + 1), http.StatusRequestEntityTooLarge},
			{"trailing newline", "{\"a\":1}\n", http.StatusOK},
			{"oversized whitespace tail", `{"a":1}` + strings.Repeat(" ", maxJSONBody), http.StatusRequestEntityTooLarge},
			{"second object", `{"a":1}{"b":2}`, http.StatusBadRequest},
			{"garbage tail", `{"a":1} x`, http.StatusBadRequest},
		} {
			t.Run(name+"/"+tc.name, func(t *testing.T) {
				caller := &fakeCaller{resp: []byte(`{"ok":true,"data":{}}`)}
				r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tc.body))
				r.Header.Set("Authorization", "Bearer acc")
				w := httptest.NewRecorder()
				serve(newHandler(caller))(w, r)
				if w.Code != tc.status || caller.called != (tc.status == http.StatusOK) {
					t.Errorf("code=%d relayed=%v, want %d", w.Code, caller.called, tc.status)
				}
			})
		}
	}
}
