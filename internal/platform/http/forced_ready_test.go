//go:build !testfail

package http_test

import (
	"testing"

	nhttp "github.com/jooservices/network-management/internal/platform/http"
)

func TestANormalBuildCannotBeForcedNotReady(t *testing.T) {
	t.Setenv("NETMGMT_TEST_FAIL_READY", "1")
	if rec := get(router(t, nhttp.Options{}), "/api/v1/health/ready"); rec.Code != 200 {
		t.Fatalf("only a build with the tag testfail reads NETMGMT_TEST_FAIL_READY: %d", rec.Code)
	}
}
