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

// boardsWorker answers like stats-service about the lists: a hidden workspace's
// are empty, with a 200, without an identity. calls counts what reached it.
type boardsWorker struct{ calls int }

func (w *boardsWorker) Call(_ context.Context, _ string, body []byte) ([]byte, error) {
	w.calls++
	var req struct {
		Identity json.RawMessage     `json:"identity"`
		Query    map[string][]string `json:"query"`
	}
	_ = json.Unmarshal(body, &req)
	scope := strings.Join(req.Query["workspace_id"], ",")
	if scope == "2" && req.Identity != nil {
		return []byte(`{"ok":true,"data":"members"}`), nil
	}
	return []byte(`{"ok":true,"data":"scope:` + scope + `"}`), nil
}

// A hidden workspace's lists answer outsiders an empty 200, which the cache
// may keep: it must never reach a member, nor a member's answer anyone else.
// Signed-in viewers still share the boards of every workspace.
func TestListsOfHiddenWorkspaceStayWithItsMembers(t *testing.T) {
	// A viewer of one workspace: no workspace_id still means every workspace.
	identity := func(r *http.Request) (edge.Identity, bool, error) {
		if r.Header.Get("Authorization") == "" {
			return edge.Identity{}, false, nil
		}
		return edge.Identity{Payload: json.RawMessage(`{"user_id":7}`), SoleWorkspaceID: 2}, true, nil
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	worker := &boardsWorker{}
	mux := http.NewServeMux()
	respcache.RegisterCached(mux, edge.NewRaw(worker, log, identity), PublicReadRoutes, PublicCacheableReads, respcache.New(time.Minute, log))
	get := func(target string, member bool) string {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		if member {
			r.Header.Set("Authorization", "Bearer member")
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return strings.TrimSpace(w.Body.String())
	}
	boards := []string{"/api/v1/statistics/champion", "/api/v1/statistics/winrate"}
	lists := append([]string{"/api/v1/achievements", "/api/v1/users/overview", "/api/v1/users/overview/stats", "/api/v1/users/overview/catalog"}, boards...)
	for _, path := range lists {
		for i, member := range []bool{false, true, false, true} {
			want := `"scope:2"`
			if member {
				want = `"members"`
			}
			if got := get(path+"?workspace_id=2", member); got != want {
				t.Errorf("%s request %d (member %v) = %s, want %s", path, i, member, got, want)
			}
		}
	}
	for _, path := range append([]string{"/api/v1/achievements"}, boards...) {
		if got := get(path, true); got != `"scope:"` {
			t.Errorf("%s without a workspace, signed in = %s, want every workspace", path, got)
		}
	}
	for _, path := range boards {
		worker.calls = 0
		get(path+"?workspace_id=all", false)
		get(path+"?workspace_id=all", true)
		if worker.calls != 1 {
			t.Errorf("%s of every workspace reached the worker %d times, want 1", path, worker.calls)
		}
	}
}
