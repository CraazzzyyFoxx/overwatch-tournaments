package analytics

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

type recordingCaller struct{ body []byte }

func (c *recordingCaller) Call(_ context.Context, _ string, body []byte) ([]byte, error) {
	c.body = body
	return []byte(`{"ok":true,"data":{}}`), nil
}

// The tournament read hands the worker its viewer (the worker decides who gets
// the players' flags), and that viewer never changes which workspace is read.
func TestTournamentReadCarriesViewerButNotTheirWorkspace(t *testing.T) {
	for _, signedIn := range []bool{false, true} {
		caller := &recordingCaller{}
		identity := func(*http.Request) (edge.Identity, bool, error) {
			return edge.Identity{Payload: json.RawMessage(`{"user_id":1}`), SoleWorkspaceID: 7}, signedIn, nil
		}
		mux := http.NewServeMux()
		edge.NewRaw(caller, slog.New(slog.NewTextHandler(io.Discard, nil)), identity).Register(mux, ReadRoutes)

		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/analytics?tournament_id=1&algorithm=2", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("signedIn=%v: code=%d body=%s", signedIn, w.Code, w.Body.String())
		}
		var sent struct {
			Identity json.RawMessage     `json:"identity"`
			Query    map[string][]string `json:"query"`
		}
		if err := json.Unmarshal(caller.body, &sent); err != nil {
			t.Fatal(err)
		}
		if got := sent.Identity != nil; got != signedIn {
			t.Errorf("signedIn=%v: identity forwarded = %v", signedIn, got)
		}
		if got, ok := sent.Query["workspace_id"]; ok {
			t.Errorf("signedIn=%v: the read was scoped to the viewer's own workspace %v", signedIn, got)
		}
	}
}
