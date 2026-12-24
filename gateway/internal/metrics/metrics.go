// Package metrics exposes Prometheus usage metrics for the gateway: per-route
// request counts/latency (top endpoints), live WebSocket connections, and
// unique active users (DAU/WAU/MAU). It is served on a dedicated port so the
// metrics endpoint is never reachable through the public edge.
package metrics

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics owns a private registry and the gateway's metric collectors.
type Metrics struct {
	reg           *prometheus.Registry
	requests      *prometheus.CounterVec
	duration      *prometheus.HistogramVec
	activeUsers   *prometheus.GaugeVec
	wsConns       *prometheus.GaugeVec
	rpcShed       *prometheus.CounterVec
	rateLimited   *prometheus.CounterVec
	quotaFallback prometheus.Counter
	cacheResults  *prometheus.CounterVec
}

// New builds the collectors and registers them (plus Go/process runtime
// metrics) on a private registry.
func New() *Metrics {
	reg := prometheus.NewRegistry()
	reg.MustRegister(
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
	)
	m := &Metrics{
		reg: reg,
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gateway_http_requests_total",
			Help: "Total HTTP requests handled by the gateway, by route template, method (non-standard ones as OTHER) and status code.",
		}, []string{"route", "method", "code"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "gateway_http_request_duration_seconds",
			Help: "HTTP request latency in seconds, by route template and method.",
			// Wide buckets: some gateway requests legitimately run up to ~120s
			// (cold-cache reads, balancer jobs).
			Buckets: []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120},
		}, []string{"route", "method"}),
		activeUsers: prometheus.NewGaugeVec(prometheus.GaugeOpts{
			Name: "gateway_active_users",
			Help: "Unique active users over a rolling window (window=1d|7d|30d).",
		}, []string{"window"}),
		wsConns: prometheus.NewGaugeVec(prometheus.GaugeOpts{
			Name: "gateway_ws_connections",
			Help: "Live WebSocket connections (state=total|authenticated).",
		}, []string{"state"}),
		rpcShed: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gateway_rpc_shed_total",
			Help: "RPC requests rejected by the per-queue in-flight cap (bulkhead), by queue.",
		}, []string{"queue"}),
		rateLimited: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gateway_rate_limit_rejected_total",
			Help: "Requests refused with 429 by a gateway rate limiter, by layer (anon|api_key|auth).",
		}, []string{"layer"}),
		quotaFallback: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "gateway_rate_limit_redis_fallback_total",
			Help: "API-key requests left unmetered because the shared Redis counter was unreachable (fail-open).",
		}),
		cacheResults: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "gateway_response_cache_total",
			Help: "Requests to routes with a response cache, by route template and result (hit|coalesced|miss|bypass); miss and bypass reached the service.",
		}, []string{"route", "result"}),
	}
	reg.MustRegister(m.requests, m.duration, m.activeUsers, m.wsConns, m.rpcShed, m.rateLimited, m.quotaFallback, m.cacheResults)
	return m
}

// Handler returns the /metrics HTTP handler for this registry.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.reg, promhttp.HandlerOpts{})
}

// RPCShed records one RPC request rejected by the per-queue in-flight cap.
func (m *Metrics) RPCShed(queue string) { m.rpcShed.WithLabelValues(queue).Inc() }

// RateLimited records one request refused by the rate limiter at the given
// layer (ratelimit passes anon|api_key|auth).
func (m *Metrics) RateLimited(layer string) { m.rateLimited.WithLabelValues(layer).Inc() }

// RateLimitRedisFallback records one API-key request the shared Redis counter
// could not judge. A non-zero rate means the per-key limits are currently
// advisory, which is exactly the thing an operator must be paged about.
func (m *Metrics) RateLimitRedisFallback() { m.quotaFallback.Inc() }

// CacheResult records how the response cache answered one request (respcache
// passes hit|coalesced|miss|bypass). pattern is the matched mux pattern, so the
// route label equals the one on gateway_http_requests_total.
func (m *Metrics) CacheResult(pattern, result string) {
	m.cacheResults.WithLabelValues(routeLabel(pattern), result).Inc()
}

// Serve runs a dedicated metrics HTTP server until ctx is cancelled. It blocks,
// so run it in a goroutine.
func (m *Metrics) Serve(ctx context.Context, addr string, logger *slog.Logger) error {
	mux := http.NewServeMux()
	mux.Handle("/metrics", m.Handler())
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	logger.Info("metrics server listening", "addr", addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
