//go:build !testfail

package http

// forcedNotReady is always false in a normal build: there is no way to make /health/ready fail on purpose.
func forcedNotReady() bool { return false }
