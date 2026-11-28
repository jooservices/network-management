//go:build testfail

package http

import "os"

// forcedNotReady lets the rollback tests of the deploy workflow (JOONETM-311) make /health/ready answer 503 on purpose.
// It exists only in a binary built with the Go build tag testfail (make image-testfail).
func forcedNotReady() bool { return os.Getenv("NETMGMT_TEST_FAIL_READY") == "1" }
