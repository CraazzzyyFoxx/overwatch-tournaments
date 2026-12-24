package metrics

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandlerExposesGatewayMetrics(t *testing.T) {
	m := New()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ping", func(http.ResponseWriter, *http.Request) {})
	h := m.Middleware(mux, nil, nil)

	// One request so the request collectors have at least one child series.
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/ping", nil))

	rec := httptest.NewRecorder()
	m.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("/metrics status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	for _, want := range []string{
		"gateway_http_requests_total",
		"gateway_http_request_duration_seconds",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("/metrics output missing %q", want)
		}
	}
}

func TestCacheResultCounter(t *testing.T) {
	m := New()
	m.CacheResult("GET /api/v1/workspaces/{id}", "hit")

	rec := httptest.NewRecorder()
	m.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))

	want := `gateway_response_cache_total{result="hit",route="/api/v1/workspaces/{id}"} 1`
	if !strings.Contains(rec.Body.String(), want) {
		t.Fatalf("metrics output missing %q", want)
	}
}

func TestRPCShedCounter(t *testing.T) {
	m := New()
	m.RPCShed("rpc.app.users.list")
	m.RPCShed("rpc.app.users.list")

	req := httptest.NewRequest("GET", "/metrics", nil)
	rec := httptest.NewRecorder()
	m.Handler().ServeHTTP(rec, req)

	body := rec.Body.String()
	want := `gateway_rpc_shed_total{queue="rpc.app.users.list"} 2`
	if !strings.Contains(body, want) {
		t.Fatalf("metrics output missing %q", want)
	}
}
