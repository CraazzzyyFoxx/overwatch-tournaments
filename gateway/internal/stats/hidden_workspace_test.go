package stats

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/respcache"
)

// hiddenWorkspaceWorker answers like stats-service about hidden workspace 2: a
// 404 without an identity, the data with one.
type hiddenWorkspaceWorker struct{}

func (hiddenWorkspaceWorker) Call(_ context.Context, _ string, body []byte) ([]byte, error) {
	var req struct {
		Identity json.RawMessage `json:"identity"`
	}
	_ = json.Unmarshal(body, &req)
	if req.Identity == nil {
		return []byte(`{"ok":false,"error":{"code":"not_found","message":"Workspace not found"}}`), nil
	}
	return []byte(`{"ok":true,"data":{"members":"only"}}`), nil
}

// A hidden workspace's player reads reach its members and nobody else, whoever
// asks first: the cache neither keeps a member's answer for anonymous clients
// nor hands a member the anonymous 404.
func TestPlayerReadsOfHiddenWorkspaceStayWithItsMembers(t *testing.T) {
	identity := func(r *http.Request) (edge.Identity, bool, error) {
		if r.Header.Get("Authorization") == "" {
			return edge.Identity{}, false, nil
		}
		return edge.Identity{Payload: json.RawMessage(`{"user_id":7}`)}, true, nil
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mux := http.NewServeMux()
	respcache.RegisterCached(mux, edge.NewRaw(hiddenWorkspaceWorker{}, log, identity), PublicReadRoutes, PublicCacheableReads, respcache.New(time.Minute, log))

	get := func(target, bearer string) int {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		if bearer != "" {
			r.Header.Set("Authorization", "Bearer "+bearer)
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w.Code
	}
	checked := 0
	for _, route := range PublicReadRoutes {
		if !strings.HasPrefix(route.Pattern, "/api/v1/users/{id}/") {
			continue
		}
		checked++
		target := strings.NewReplacer("{id}", "899", "{tournament_id}", "5").Replace(route.Pattern) + "?workspace_id=2"
		for i, want := range []struct {
			bearer string
			code   int
		}{{"", http.StatusNotFound}, {"member", http.StatusOK}, {"", http.StatusNotFound}, {"member", http.StatusOK}} {
			if got := get(target, want.bearer); got != want.code {
				t.Errorf("%s request %d (bearer %q) = %d, want %d", route.Pattern, i, want.bearer, got, want.code)
			}
		}
	}
	if checked == 0 {
		t.Fatal("no player routes checked")
	}
}
