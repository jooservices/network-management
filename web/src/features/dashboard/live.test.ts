import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DashboardStatusPatchQueue, patchDashboardNode, patchDashboardSummary } from './live'
import { dashboardSummaryKey, type DashboardSummary } from './api'

const summary: DashboardSummary = {
  counts: {
    total: 2,
    online: 2,
    degraded: 0,
    offline: 0,
    maintenance: 0,
    unknown: 0,
    powered_off: 0,
    unreachable: 0,
  },
  problems: [],
  needs_attention: [],
  by_type: [],
  by_zone: [],
  activity: [],
  audit_highlights: [],
  review_queue: { unrecognised: 0, suggested_identities: 0, conflicts: 0, ignored: 0, total: 0 },
  tab_title: 'Dashboard',
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('coalesces status updates for a node into one cache write per animation frame', async () => {
  const queryClient = new QueryClient()
  queryClient.setQueryData(dashboardSummaryKey, summary)
  const write = vi.spyOn(queryClient, 'setQueryData')
  const queue = new DashboardStatusPatchQueue(queryClient)
  queue.enqueue({
    type: 'event',
    topic: 'status.node.edge-1',
    seq: 1,
    at: '2026-11-02T00:00:00Z',
    data: { node_id: 'edge-1', previous_status: 'online', status: 'offline' },
  })
  queue.enqueue({
    type: 'event',
    topic: 'status.node.edge-1',
    seq: 2,
    at: '2026-11-02T00:00:01Z',
    data: {
      node_id: 'edge-1',
      previous_status: 'online',
      status: 'offline',
      problem: {
        node_id: 'edge-1',
        node_name: 'edge-1',
        severity: 'critical',
        message: 'Status checks stopped answering.',
        duration_seconds: 60,
        status: 'offline',
      },
    },
  })

  await vi.advanceTimersByTimeAsync(20)

  expect(write).toHaveBeenCalledTimes(1)
  expect(queryClient.getQueryData<DashboardSummary>(dashboardSummaryKey)?.counts).toMatchObject({
    online: 1,
    offline: 1,
  })
  expect(
    queryClient.getQueryData<DashboardSummary>(dashboardSummaryKey)?.needs_attention,
  ).toHaveLength(1)
  queue.dispose()
})

it('patches summary counts and derives the title from offline devices excluding powered off nodes', () => {
  const patched = patchDashboardSummary(summary, {
    counts: { offline: 2, powered_off: 1 },
  })

  expect(patched?.tab_title).toBe('(1) Dashboard')
})

it('preserves an existing problem when a node status event omits problem details', () => {
  const problem = {
    node_id: 'edge-1',
    node_name: 'edge-1',
    severity: 'critical' as const,
    message: 'Connection checks stopped answering.',
    duration_seconds: 300,
    status: 'offline' as const,
  }
  const withProblem: DashboardSummary = {
    ...summary,
    counts: { ...summary.counts, online: 1, offline: 1 },
    problems: [problem],
    needs_attention: [problem],
  }

  const patched = patchDashboardNode(withProblem, 'edge-1', {
    node_id: 'edge-1',
    previous_status: 'offline',
    status: 'offline',
  })

  expect(patched?.problems).toEqual([problem])
  expect(patched?.needs_attention).toEqual([problem])
})
