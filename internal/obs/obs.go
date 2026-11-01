// Package obs is observability: Prometheus metrics on an internal port, and the system information the operator pages read.
package obs

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Metrics holds the registry and the HTTP instruments.
type Metrics struct {
	Registry *prometheus.Registry
	requests *prometheus.CounterVec
	latency  *prometheus.HistogramVec
}

// New builds the registry: Go runtime and process metrics, HTTP request metrics, and gauges read from the database on each scrape
// (devices by status, queued jobs, checker lag).
func New(pool *pgxpool.Pool) *Metrics {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	m := &Metrics{
		Registry: reg,
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{Name: "nm_http_requests_total", Help: "HTTP requests by method, route and status class."}, []string{"method", "route", "code"}),
		latency:  prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "nm_http_request_seconds", Help: "HTTP request duration.", Buckets: []float64{.005, .01, .025, .05, .1, .25, .5, 1, 2.5, 5}}, []string{"method", "route"}),
	}
	reg.MustRegister(m.requests, m.latency)
	if pool != nil {
		reg.MustRegister(&dbCollector{pool: pool})
	}
	return m
}

type statusWriter struct {
	http.ResponseWriter
	code int
}

func (s *statusWriter) WriteHeader(c int) { s.code = c; s.ResponseWriter.WriteHeader(c) }

// Unwrap lets WebSocket upgrades reach the real writer.
func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }

// Middleware records every request. The route label is the matched pattern (never the raw path), so ids do not explode the labels.
func (m *Metrics) Middleware(routePattern func(*http.Request) string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			sw := &statusWriter{ResponseWriter: w, code: http.StatusOK}
			next.ServeHTTP(sw, r)
			route := routePattern(r)
			if route == "" {
				route = "unmatched"
			}
			m.requests.WithLabelValues(r.Method, route, strconv.Itoa(sw.code/100)+"xx").Inc()
			m.latency.WithLabelValues(r.Method, route).Observe(time.Since(start).Seconds())
		})
	}
}

// Handler serves the metrics in the Prometheus text format.
func (m *Metrics) Handler() http.Handler {
	return promhttp.HandlerFor(m.Registry, promhttp.HandlerOpts{})
}

// Serve runs the internal metrics listener until ctx ends. An empty addr turns it off. It is a separate port so /metrics is never
// reachable through the public listener.
func (m *Metrics) Serve(ctx context.Context, addr string) error {
	if addr == "" {
		return nil
	}
	mux := http.NewServeMux()
	mux.Handle("/metrics", m.Handler())
	srv := &http.Server{Addr: addr, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() {
		<-ctx.Done()
		sc, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(sc)
	}()
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

var (
	nodesDesc   = prometheus.NewDesc("nm_nodes", "Devices by shown status.", []string{"status"}, nil)
	jobsDesc    = prometheus.NewDesc("nm_jobs", "Background jobs by state.", []string{"state"}, nil)
	lagDesc     = prometheus.NewDesc("nm_checker_lag_seconds", "How late the most overdue status check is.", nil, nil)
	dbConnsDesc = prometheus.NewDesc("nm_db_connections", "Database pool connections by state.", []string{"state"}, nil)
	dbSizeDesc  = prometheus.NewDesc("nm_db_size_bytes", "Size of the application database.", nil, nil)
)

type dbCollector struct{ pool *pgxpool.Pool }

func (c *dbCollector) Describe(ch chan<- *prometheus.Desc) {
	ch <- nodesDesc
	ch <- jobsDesc
	ch <- lagDesc
	ch <- dbConnsDesc
	ch <- dbSizeDesc
}

func (c *dbCollector) Collect(ch chan<- prometheus.Metric) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	count := func(desc *prometheus.Desc, sql string) {
		rows, err := c.pool.Query(ctx, sql)
		if err != nil {
			return
		}
		defer rows.Close()
		for rows.Next() {
			var label string
			var n float64
			if rows.Scan(&label, &n) == nil {
				ch <- prometheus.MustNewConstMetric(desc, prometheus.GaugeValue, n, label)
			}
		}
	}
	count(nodesDesc, `SELECT status, count(*) FROM nodes WHERE archived_at IS NULL GROUP BY 1`)
	count(jobsDesc, `SELECT state, count(*) FROM jobs GROUP BY 1`)
	var lag *float64
	if c.pool.QueryRow(ctx, `SELECT extract(epoch FROM greatest(now() - min(next_check_at), interval '0')) FROM node_status WHERE next_check_at < now()`).Scan(&lag) == nil && lag != nil {
		ch <- prometheus.MustNewConstMetric(lagDesc, prometheus.GaugeValue, *lag)
	} else {
		ch <- prometheus.MustNewConstMetric(lagDesc, prometheus.GaugeValue, 0)
	}
	st := c.pool.Stat()
	ch <- prometheus.MustNewConstMetric(dbConnsDesc, prometheus.GaugeValue, float64(st.AcquiredConns()), "in_use")
	ch <- prometheus.MustNewConstMetric(dbConnsDesc, prometheus.GaugeValue, float64(st.IdleConns()), "idle")
	var size float64
	if c.pool.QueryRow(ctx, `SELECT pg_database_size(current_database())`).Scan(&size) == nil {
		ch <- prometheus.MustNewConstMetric(dbSizeDesc, prometheus.GaugeValue, size)
	}
}
