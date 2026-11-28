package http

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	generated "github.com/jooservices/network-management/internal/platform/http/api"
)

// Options configures NewRouter.
type Options struct {
	Log       *slog.Logger
	Readiness *Readiness
	// Mount adds the routes of the modules under /api/v1. It may be nil.
	Mount func(r chi.Router)
	// Middleware wraps every request after the built-in ones (metrics use it). It may be nil.
	Middleware []func(http.Handler) http.Handler
	// Web serves the built single-page app for every path that is not under /api. It may be nil.
	Web fs.FS
}

// NewRouter builds the router: middleware, health, version, the module routes and the web app.
func NewRouter(o Options) http.Handler {
	if o.Readiness == nil {
		o.Readiness = NewReadiness()
	}
	r := chi.NewRouter()
	r.Use(RequestID, SecurityHeaders, Recoverer(o.Log), AccessLog(o.Log))
	for _, mw := range o.Middleware {
		r.Use(mw)
	}
	r.NotFound(NotFound)
	r.MethodNotAllowed(MethodNotAllowed)
	r.Route("/api/v1", func(api chi.Router) {
		platform := generated.ServerInterfaceWrapper{Handler: platformAPI{ready: o.Readiness}, ErrorHandlerFunc: badRequest}
		api.Get("/health/live", platform.HealthLive)
		api.Get("/health/ready", platform.HealthReady)
		api.Get("/version", platform.GetVersion)
		if o.Mount != nil {
			o.Mount(api)
		}
		api.NotFound(NotFound)
	})
	if o.Web != nil {
		r.NotFound(spa(o.Web))
	}
	return r
}

// badRequest answers a request that the generated wrapper could not bind (a malformed parameter) with a problem.
func badRequest(w http.ResponseWriter, _ *http.Request, err error) {
	WriteProblem(w, http.StatusBadRequest, "invalid_request", "The request is not valid", err.Error())
}

// spa serves files from the built web app and falls back to index.html so client-side routes work on reload.
func spa(web fs.FS) http.HandlerFunc {
	files := http.FileServerFS(web)
	return func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			NotFound(w, r)
			return
		}
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if f, err := web.Open(p); err == nil {
				_ = f.Close()
				files.ServeHTTP(w, r)
				return
			}
		}
		r.URL.Path = "/"
		files.ServeHTTP(w, r)
	}
}

// newServer builds the http.Server with its timeouts. There is no write timeout: exports and the WebSocket upgrade stream, and
// the handlers are bounded by their request context and by the database statement timeout.
func newServer(addr string, h http.Handler) *http.Server {
	return &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second, IdleTimeout: 120 * time.Second}
}

// Serve runs the server until ctx is cancelled, then stops accepting requests and waits up to timeout for running ones.
func Serve(ctx context.Context, addr string, h http.Handler, timeout time.Duration, log *slog.Logger) error {
	srv := newServer(addr, h)
	errc := make(chan error, 1)
	go func() { errc <- srv.ListenAndServe() }()
	log.Info("http server listening", "addr", addr)
	select {
	case err := <-errc:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-ctx.Done():
		log.Info("shutting down", "timeout", timeout.String())
		sctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		if err := srv.Shutdown(sctx); err != nil {
			_ = srv.Close()
			return err
		}
		return nil
	}
}
