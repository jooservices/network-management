//go:build race

package topology_test

// The race detector slows code about threefold, so timing budgets get that much room under it.
const timingFactor = 4
