package stats

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

type recapCaller struct {
	queue string
	body  map[string]any
}

func (c *recapCaller) Call(_ context.Context, queue string, body []byte) ([]byte, error) {
	c.queue = queue
	c.body = nil
	_ = json.Unmarshal(body, &c.body)
	return []byte(`{"ok":true,"data":{}}`), nil
}

func recapMux(c *recapCaller, authed bool) *http.ServeMux {
	identity := func(*http.Request) (edge.Identity, bool, error) {
		if !authed {
			return edge.Identity{}, false, nil
		}
		return edge.Identity{Payload: json.RawMessage(`{"user_id":7}`)}, true, nil
	}
	d := edge.NewRaw(c, slog.New(slog.NewTextHandler(io.Discard, nil)), identity)
	mux := http.NewServeMux()
	h := d.Subtree(RecapRoutes)
	mux.Handle("/api/v1/recap", h)
	mux.Handle("/api/v1/recap/", h)
	return mux
}

func TestRecapRoutesDispatch(t *testing.T) {
	for _, tc := range []struct {
		method, target, queue string
		authed                bool
		wantID                bool
		path                  map[string]string
		query                 map[string]any
	}{
		{"GET", "/api/v1/recap", "rpc.stats.recap.catalog", false, false, nil, nil},
		{"GET", "/api/v1/recap/cards/Ab-_9", "rpc.stats.recap.card", false, false, map[string]string{"token": "Ab-_9"}, nil},
		// The literal token segment must not be swallowed by {year}/story|community.
		{"GET", "/api/v1/recap/cards/story", "rpc.stats.recap.card", false, false, map[string]string{"token": "story"}, nil},
		{"GET", "/api/v1/recap/2026/story?scope=all&player_id=599", "rpc.stats.recap.story", true, true,
			map[string]string{"year": "2026"}, map[string]any{"scope": []any{"all"}, "player_id": []any{"599"}}},
		{"GET", "/api/v1/recap/2026/community?scope=1", "rpc.stats.recap.community", false, false,
			map[string]string{"year": "2026"}, map[string]any{"scope": []any{"1"}}},
		{"POST", "/api/v1/recap/2026/cards?scope=all&kind=personal&junk=1", "rpc.stats.recap.publish", true, true,
			map[string]string{"year": "2026"}, map[string]any{"scope": []any{"all"}, "kind": []any{"personal"}}},
		{"DELETE", "/api/v1/recap/2026/cards?scope=all&kind=personal", "rpc.stats.recap.revoke", true, true,
			map[string]string{"year": "2026"}, map[string]any{"scope": []any{"all"}, "kind": []any{"personal"}}},
	} {
		t.Run(tc.method+" "+tc.target, func(t *testing.T) {
			c := &recapCaller{}
			w := httptest.NewRecorder()
			recapMux(c, tc.authed).ServeHTTP(w, httptest.NewRequest(tc.method, tc.target, nil))
			if w.Code != http.StatusOK || c.queue != tc.queue {
				t.Fatalf("code=%d queue=%q, want 200 %q", w.Code, c.queue, tc.queue)
			}
			if _, has := c.body["identity"]; has != tc.wantID {
				t.Errorf("identity forwarded=%v, want %v", has, tc.wantID)
			}
			for k, v := range tc.path {
				if c.body[k] != v {
					t.Errorf("path %s=%v, want %q", k, c.body[k], v)
				}
			}
			q, _ := c.body["query"].(map[string]any)
			if !reflect.DeepEqual(q, tc.query) {
				t.Errorf("query=%v, want %v", q, tc.query)
			}
		})
	}
}

// Anonymous callers are refused at the edge on every authenticated route, before
// any RPC; the share-token read and the catalog stay open.
func TestRecapRoutesAuthRequired(t *testing.T) {
	for _, tc := range []struct{ method, target string }{
		{"GET", "/api/v1/recap/2026/story"},
		{"POST", "/api/v1/recap/2026/cards?scope=all&kind=personal"},
		{"DELETE", "/api/v1/recap/2026/cards?scope=all&kind=personal"},
	} {
		c := &recapCaller{}
		w := httptest.NewRecorder()
		recapMux(c, false).ServeHTTP(w, httptest.NewRequest(tc.method, tc.target, nil))
		if w.Code != http.StatusUnauthorized || c.queue != "" {
			t.Errorf("%s %s: code=%d rpc=%q, want 401 without an RPC", tc.method, tc.target, w.Code, c.queue)
		}
	}
}

func TestRecapRoutesUnknownIs404(t *testing.T) {
	for _, tc := range []struct{ method, target string }{
		{"POST", "/api/v1/recap"},
		{"GET", "/api/v1/recap/2026/cards"},
		{"GET", "/api/v1/recap/2026"},
		{"PUT", "/api/v1/recap/2026/story"},
		{"POST", "/api/v1/recap/2026/invitation"},
	} {
		c := &recapCaller{}
		w := httptest.NewRecorder()
		recapMux(c, true).ServeHTTP(w, httptest.NewRequest(tc.method, tc.target, nil))
		if w.Code != http.StatusNotFound || c.queue != "" {
			t.Errorf("%s %s: code=%d rpc=%q, want 404", tc.method, tc.target, w.Code, c.queue)
		}
	}
}

// The recap carries per-viewer data: it must never enter the shared response cache.
func TestRecapRoutesNotCacheable(t *testing.T) {
	for _, r := range RecapRoutes {
		if _, ok := PublicCacheableReads[r.Pattern]; ok {
			t.Errorf("%s is in PublicCacheableReads", r.Pattern)
		}
	}
}
