//go:build testfail

package http_test

import (
	"testing"

	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

func TestATestfailBuildAnswers503WhenForced(t *testing.T) {
	h := router(t, nhttp.Options{})
	if rec := get(h, "/api/v1/health/ready"); rec.Code != 200 {
		t.Fatalf("not forced: want 200 got %d", rec.Code)
	}
	t.Setenv("NETMGMT_TEST_FAIL_READY", "1")
	if rec := get(h, "/api/v1/health/ready"); rec.Code != 503 {
		t.Fatalf("forced: want 503 got %d", rec.Code)
	}
}
