package http

import (
	"net/http"
	"testing"
)

func TestTheServerHasReadAndIdleTimeoutsAndNoWriteTimeout(t *testing.T) {
	s := newServer(":0", http.NotFoundHandler())
	if s.ReadHeaderTimeout <= 0 || s.ReadTimeout <= 0 || s.IdleTimeout <= 0 {
		t.Fatalf("read header, read and idle timeouts must be set: %+v", s)
	}
	if s.WriteTimeout != 0 {
		t.Fatal("a write timeout would cut exports and the WebSocket upgrade")
	}
}
