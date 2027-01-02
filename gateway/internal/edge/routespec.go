// Package edge is a reusable, data-driven HTTP→RPC dispatcher shared by every
// service handler on the gateway. A service declares a []RouteSpec table and the
// generic Dispatcher translates each request into an RPC call (building the body
// from path/query/JSON params + the gateway-injected identity) and maps the
// {ok,data,error} envelope back to an HTTP response.
package edge

import (
	"net/http"
	"time"
)

// AuthMode declares a route's identity requirement.
type AuthMode int

const (
	// authUnset is the zero value: a route that names no mode. Handler and
	// Subtree panic on it, so a forgotten Auth never becomes a public route.
	authUnset AuthMode = iota
	// AuthNone forwards no identity (public, unauthenticated).
	AuthNone
	// AuthOptional injects identity when present, but allows anonymous.
	AuthOptional
	// AuthRequired rejects the request with 401 when no identity is present.
	AuthRequired
)

// RouteSpec declares one HTTP route and how to translate it into an RPC call.
type RouteSpec struct {
	Method          string        // "GET" | "POST" | "PATCH" | "PUT" | "DELETE"
	Pattern         string        // ServeMux pattern, e.g. "/api/v1/tournaments/{id}"
	Queue           string        // RPC queue, e.g. "rpc.tournament.get_tournament" or "rpc.tournament.admin.update"
	Entity          string        // generic-CRUD entity -> data["entity"] ("" for a typed method)
	Action          string        // generic-CRUD action -> data["action"] ("" for a typed method)
	IDParam         string        // path param copied to data["id"]
	Path            []string      // path params copied verbatim into the body (by name)
	Query           []string      // query params copied into data["query"]
	AllQuery        bool          // forward ALL query params into data["query"] (for pagination/filter routes)
	NoWorkspaceFill bool          // AuthOptional public read: the identity must not scope it to the credential's sole workspace
	Body            bool          // merge the JSON request body into data["payload"]
	BodyOptional    bool          // documentation only: the JSON body may be omitted (OpenAPI requestBody not required)
	Auth            AuthMode      // identity requirement; mandatory (an unset one panics at registration)
	SessionOnly     bool          // the worker authorizes by account id, which an API key's scopes do not bound: a key is 403 (RefuseAPIKey)
	Success         int           // success HTTP status (0 -> 200)
	Timeout         time.Duration // per-route RPC timeout (0 -> the 120s edge default)
	MaxBody         int64         // JSON body cap in bytes (0 -> the 12 MiB edge default)
	Media           Media         // documentation only: the non-JSON wire format of a bespoke handler
}

// Media describes, for the OpenAPI generator, a route whose wire format is not
// JSON — the multipart uploads and the raw-bytes download served by bespoke
// handlers. The dispatcher ignores it. The zero value means JSON.
type Media struct {
	Files    []string // multipart/form-data file parts; a name ending in "[]" may repeat
	Fields   []string // multipart/form-data text parts
	Response string   // success media type when the body is raw bytes, e.g. "application/octet-stream"
}

// mustDeclareAuth panics at startup on a route registered without an Auth mode.
func (s RouteSpec) mustDeclareAuth() {
	if s.Auth == authUnset {
		panic("edge: " + s.Method + " " + s.Pattern + " declares no Auth mode")
	}
}

func (s RouteSpec) successStatus() int {
	if s.Success == 0 {
		return http.StatusOK
	}
	return s.Success
}

// bodyLimit returns the JSON body cap for this route: the per-route override
// when set, otherwise the edge default. The whole body is relayed to the worker
// before it can validate anything, so a route with small bodies caps them here.
func (s RouteSpec) bodyLimit() int64 {
	if s.MaxBody <= 0 {
		return maxBody
	}
	return s.MaxBody
}

// callTimeout returns the RPC timeout for this route: the per-route override
// when set, otherwise the blanket edge default. The value drives both the
// gateway-side context deadline and, through it, the AMQP per-message TTL +
// x-deadline-ms header (see rpc/deadline.go), so cheap reads stop occupying
// worker prefetch slots for up to 120s during incidents.
func (s RouteSpec) callTimeout() time.Duration {
	if s.Timeout <= 0 {
		return defaultRPCTimeout
	}
	return s.Timeout
}
