package stream

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/textproto"
	"strings"
	"testing"
	"time"

	"github.com/CraazzzyyFoxx/anak-tournaments/gateway/internal/edge"
)

type capturingCaller struct {
	queue string
	body  []byte
}

func (c *capturingCaller) Call(_ context.Context, queue string, body []byte) ([]byte, error) {
	c.queue, c.body = queue, bytes.Clone(body)
	return []byte(`{"ok":true,"data":{"id":1}}`), nil
}

func anonymous(*http.Request) (map[string]any, bool, error) { return nil, false, nil }

func authed(*http.Request) (map[string]any, bool, error) {
	return map[string]any{"user_id": float64(8)}, true, nil
}

func castServer(c *capturingCaller, identity edge.IdentityResolver) http.Handler {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	mux := http.NewServeMux()
	d := edge.New(c, log, identity)
	d.Register(mux, CastPublicRoutes)
	d.Register(mux, CastAdminRoutes)
	mux.HandleFunc("POST /api/v1/streams/cast/{workspace_id}/assets", NewBinary(c, identity, log).CastAssetUpload)
	return mux
}

func assetRequest(t *testing.T, content string) *http.Request {
	t.Helper()
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	part, err := mw.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="Title.woff2"`},
		"Content-Type":        {"font/woff2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, _ = part.Write([]byte(content))
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/streams/cast/5/assets", &buf)
	r.Header.Set("Content-Type", mw.FormDataContentType())
	return r
}

func TestCastRoutes(t *testing.T) {
	const base = "/api/v1/streams/cast/5"
	for _, tc := range []struct {
		method, path, queue string
		public              bool
		status              int
	}{
		{"GET", "", "rpc.stream.cast_state", true, 200},
		{"GET", "/style", "rpc.stream.cast_current_style", true, 200},
		{"POST", "/obs", "rpc.stream.cast_obs", true, 204},
		{"GET", "/control", "rpc.stream.cast_control", false, 200},
		{"PATCH", "/control", "rpc.stream.cast_update", false, 200},
		{"GET", "/matches/70/invite", "rpc.stream.cast_invite", false, 200},
		{"POST", "/matches/70/live", "rpc.stream.cast_live", false, 204},
		{"GET", "/styles", "rpc.stream.cast_styles", false, 200},
		{"POST", "/styles", "rpc.stream.cast_style_create", false, 201},
		{"GET", "/styles/7", "rpc.stream.cast_style", false, 200},
		{"PUT", "/styles/7", "rpc.stream.cast_style_update", false, 200},
		{"DELETE", "/styles/7", "rpc.stream.cast_style_delete", false, 204},
		{"GET", "/assets", "rpc.stream.cast_assets", false, 200},
		{"DELETE", "/assets/7", "rpc.stream.cast_asset_delete", false, 204},
		{"GET", "/tournaments/7/style", "rpc.stream.cast_tournament_style", false, 200},
		{"PUT", "/tournaments/7/style", "rpc.stream.cast_tournament_style_set", false, 200},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			request := func(identity edge.IdentityResolver) (*capturingCaller, int) {
				c := &capturingCaller{}
				w := httptest.NewRecorder()
				castServer(c, identity).ServeHTTP(w, httptest.NewRequest(tc.method, base+tc.path, strings.NewReader(`{"name":"x"}`)))
				return c, w.Code
			}

			c, code := request(authed)
			if code != tc.status || c.queue != tc.queue {
				t.Fatalf("signed in: status=%d queue=%q, want %d %q", code, c.queue, tc.status, tc.queue)
			}
			var msg map[string]any
			if err := json.Unmarshal(c.body, &msg); err != nil {
				t.Fatal(err)
			}
			if msg["workspace_id"] != "5" {
				t.Errorf("workspace_id=%v, want the path's", msg["workspace_id"])
			}
			if _, sent := msg["payload"]; sent != (tc.method != "GET" && tc.method != "DELETE") {
				t.Errorf("payload forwarded=%v for a %s", sent, tc.method)
			}

			want := http.StatusUnauthorized
			if tc.public {
				want = tc.status
			}
			c, code = request(anonymous)
			if code != want || (c.body != nil) != tc.public {
				t.Fatalf("anonymous: status=%d relayed=%v, want %d", code, c.body != nil, want)
			}
		})
	}
}

// A layer pinned to a tournament draws that tournament's style, not the one on air.
func TestCastStyleForwardsTheTournament(t *testing.T) {
	for query, want := range map[string]string{"": "null", "?tournament_id=9&x=1": `{"tournament_id":["9"]}`} {
		c := &capturingCaller{}
		castServer(c, anonymous).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/v1/streams/cast/5/style"+query, nil))
		var msg struct{ Query json.RawMessage }
		if err := json.Unmarshal(c.body, &msg); err != nil {
			t.Fatal(err)
		}
		if got := string(msg.Query); got != want && !(want == "null" && got == "") {
			t.Errorf("%q: query=%s, want %s", query, got, want)
		}
	}
}

// The whole body reaches the worker before it can check anything, so each write
// is capped at what it can legitimately carry.
func TestCastBodyLimits(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		limit        int
	}{
		{"POST", "/obs", 4 << 10},
		{"PATCH", "/control", 4 << 10},
		{"POST", "/matches/70/live", 4 << 10},
		{"PUT", "/tournaments/7/style", 4 << 10},
		{"POST", "/styles", 512 << 10},
		{"PUT", "/styles/7", 512 << 10},
	} {
		for _, over := range []int{0, 1} {
			body := `{"a":"` + strings.Repeat("x", tc.limit+over-len(`{"a":""}`)) + `"}`
			c := &capturingCaller{}
			w := httptest.NewRecorder()
			castServer(c, authed).ServeHTTP(w, httptest.NewRequest(tc.method, "/api/v1/streams/cast/5"+tc.path, strings.NewReader(body)))
			refused := w.Code == http.StatusRequestEntityTooLarge && c.body == nil
			if refused != (over == 1) {
				t.Errorf("%s %s with limit%+d bytes: code=%d relayed=%v", tc.method, tc.path, over, w.Code, c.body != nil)
			}
		}
	}
}

func TestCastAssetUploadForwardsTheFile(t *testing.T) {
	content := "wOF2\x00<&>" + strings.Repeat("f", 2048)
	c := &capturingCaller{}
	w := httptest.NewRecorder()
	castServer(c, authed).ServeHTTP(w, assetRequest(t, content))
	if w.Code != http.StatusCreated || c.queue != "rpc.stream.cast_asset_upload" {
		t.Fatalf("code=%d queue=%q body=%s", w.Code, c.queue, w.Body)
	}
	want, _ := json.Marshal(map[string]any{
		"workspace_id": "5",
		"identity":     map[string]any{"user_id": float64(8)},
		"content_b64":  base64.StdEncoding.EncodeToString([]byte(content)),
		"content_type": "font/woff2",
		"filename":     "Title.woff2",
	})
	if !bytes.Equal(c.body, want) {
		t.Fatalf("rpc body:\n got %.300s\nwant %.300s", c.body, want)
	}
}

func TestCastAssetUploadRefusesAnonymous(t *testing.T) {
	c := &capturingCaller{}
	w := httptest.NewRecorder()
	castServer(c, anonymous).ServeHTTP(w, assetRequest(t, "x"))
	if w.Code != http.StatusUnauthorized || c.body != nil {
		t.Fatalf("code=%d relayed=%v, want 401 and no RPC", w.Code, c.body != nil)
	}
}

// The worker's own 10 MB limit must stay reachable (its error names the limit),
// while a body past the gateway's cap never becomes an RPC.
func TestCastAssetUploadBodyLimit(t *testing.T) {
	c := &capturingCaller{}
	w := httptest.NewRecorder()
	castServer(c, authed).ServeHTTP(w, assetRequest(t, strings.Repeat("f", 10<<20)))
	if w.Code != http.StatusCreated {
		t.Fatalf("a 10 MiB file was refused: code=%d body=%.200s", w.Code, w.Body)
	}

	c = &capturingCaller{}
	w = httptest.NewRecorder()
	castServer(c, authed).ServeHTTP(w, assetRequest(t, strings.Repeat("f", maxUpload)))
	if w.Code != http.StatusBadRequest || c.body != nil {
		t.Fatalf("an oversized body was not refused: code=%d relayed=%v", w.Code, c.body != nil)
	}
}

// stream-service takes a report that falls behind for a late one only for 60
// seconds (LIVE_LATE_S). The deadline is what drops a report still queued after
// the browser has given up on it, so it must be well below that.
func TestLiveReportExpiresBeforeItCountsAsAReplay(t *testing.T) {
	for _, r := range CastAdminRoutes {
		if r.Queue == "rpc.stream.cast_live" {
			if r.Timeout <= 0 || r.Timeout > 30*time.Second {
				t.Errorf("cast_live timeout = %v, want at most 30s", r.Timeout)
			}
			return
		}
	}
	t.Fatal("no cast_live route")
}
