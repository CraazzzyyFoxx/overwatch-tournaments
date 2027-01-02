package main

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/apidocs"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/app"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/balancer"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/identity"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stats"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/stream"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/tournament"
)

type okCaller struct{}

func (okCaller) Call(context.Context, string, []byte) ([]byte, error) {
	return []byte(`{"ok":true,"data":{}}`), nil
}

var handRegistered = regexp.MustCompile(`mux\.HandleFunc\("([A-Z]+) (/api/v1/[^"]+)", (?:authLimiter\.\w+\()?(\w+(?:Handler|Binary))\.(\w+)\)`)

// TestHandRegisteredRoutesHonourSessionOnly: the dispatcher enforces SessionOnly
// for the route tables, but a handler main.go registers by hand must do it itself,
// while its flag sits in a documentation table. Each such handler is called with an
// API key and with a session: only a flagged one may refuse, and only the key.
func TestHandRegisteredRoutesHonourSessionOnly(t *testing.T) {
	log := slog.New(slog.DiscardHandler)
	caller := func(*http.Request) (map[string]any, bool, error) { return map[string]any{"user_id": 7}, true, nil }
	h := identity.NewHandler(okCaller{}, log)
	handlers := map[string]any{
		"identityHandler":  h,
		"identityBinary":   identity.NewBinary(h, caller),
		"tournamentBinary": tournament.NewBinary(okCaller{}, caller, log),
		"statsBinary":      stats.NewBinary(okCaller{}, caller, log),
		"appBinary":        app.NewBinary(okCaller{}, caller, caller, log),
		"balancerBinary":   balancer.NewBinary(okCaller{}, caller, log),
		"streamBinary":     stream.NewBinary(okCaller{}, caller, log),
	}
	flags := map[string]bool{}
	public, admin := apidocs.Groups()
	for _, g := range append(public, admin...) {
		for _, r := range g.Routes {
			flags[r.Method+" "+r.Pattern] = r.SessionOnly
		}
	}

	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	routes := handRegistered.FindAllStringSubmatch(string(src), -1)
	if len(routes) < 75 {
		t.Fatalf("found %d hand-registered routes in main.go, want the 78 of today or more", len(routes))
	}
	for _, m := range routes {
		route := m[1] + " " + m[2]
		sessionOnly, documented := flags[route]
		if !documented || handlers[m[3]] == nil {
			t.Errorf("%s: documented=%v, handler set %s known=%v", route, documented, m[3], handlers[m[3]] != nil)
			continue
		}
		serve := reflect.ValueOf(handlers[m[3]]).MethodByName(m[4]).Interface().(func(http.ResponseWriter, *http.Request))
		for token, refused := range map[string]bool{"owt_sk_pub_secret": sessionOnly, "session.jwt": false} {
			r := httptest.NewRequest(m[1], "/", strings.NewReader(`{}`))
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			serve(w, r)
			if got := w.Code == http.StatusForbidden && strings.Contains(w.Body.String(), "session_required"); got != refused {
				t.Errorf("%s with %s: status %d, refused=%v, want %v", route, token, w.Code, got, refused)
			}
		}
	}
}
