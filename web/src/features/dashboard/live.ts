import type { QueryClient } from '@tanstack/react-query'
import {
  dashboardSummaryKey,
  type DashboardProblem,
  type DashboardSummary,
  type NodeStatus,
} from './api'
import type { RealtimeEvent } from '@/realtime/protocol'

export type StatusNodeEvent = {
  node_id?: string
  node_name?: string
  status?: NodeStatus
  previous_status?: NodeStatus
  powered_off?: boolean
  counts?: Partial<DashboardSummary['counts']>
  problem?: DashboardProblem | null
  tab_title?: string
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNodeStatus(value: unknown): value is NodeStatus {
  return (
    value === 'online' ||
    value === 'degraded' ||
    value === 'offline' ||
    value === 'maintenance' ||
    value === 'unknown'
  )
}

export function patchDashboardSummary(
  current: DashboardSummary | undefined,
  data: unknown,
): DashboardSummary | undefined {
  if (!current || !isRecord(data)) {
    return current
  }
  const patch = isRecord(data.summary) ? data.summary : data
  const counts = isRecord(patch.counts)
    ? patch.counts
    : isRecord(patch.totals)
      ? patch.totals
      : undefined
  const problems = Array.isArray(patch.problems) ? patch.problems : undefined
  const needsAttention = Array.isArray(patch.needs_attention) ? patch.needs_attention : undefined
  const byType = Array.isArray(patch.by_type) ? patch.by_type : undefined
  const byZone = Array.isArray(patch.by_zone) ? patch.by_zone : undefined
  const tabTitle = typeof patch.tab_title === 'string' ? patch.tab_title : undefined
  if (!counts && !problems && !needsAttention && !byType && !byZone && !tabTitle) {
    return current
  }
  const nextCounts = counts
    ? ({ ...current.counts, ...counts } as DashboardSummary['counts'])
    : current.counts
  const nextTitle =
    tabTitle ??
    (counts
      ? nextCounts.offline - nextCounts.powered_off > 0
        ? `(${nextCounts.offline - nextCounts.powered_off}) Dashboard`
        : 'Dashboard'
      : undefined)
  return {
    ...current,
    ...(counts ? { counts: nextCounts } : {}),
    ...(problems ? { problems: problems as DashboardProblem[] } : {}),
    ...(needsAttention ? { needs_attention: needsAttention as DashboardProblem[] } : {}),
    ...(byType ? { by_type: byType as DashboardSummary['by_type'] } : {}),
    ...(byZone ? { by_zone: byZone as DashboardSummary['by_zone'] } : {}),
    ...(nextTitle ? { tab_title: nextTitle } : {}),
  }
}

export function patchDashboardNode(
  current: DashboardSummary | undefined,
  nodeId: string,
  event: StatusNodeEvent,
): DashboardSummary | undefined {
  if (!current) {
    return current
  }
  const counts = event.counts ? { ...current.counts, ...event.counts } : current.counts
  let updatedCounts = counts
  if (!event.counts && isNodeStatus(event.previous_status) && isNodeStatus(event.status)) {
    updatedCounts = { ...counts }
    updatedCounts[event.previous_status] = Math.max(0, updatedCounts[event.previous_status] - 1)
    updatedCounts[event.status] += 1
  }
  const previousProblem = current.problems.find((problem) => problem.node_id === nodeId)
  const nextStatus = event.status ?? event.problem?.status
  const retainPreviousProblem =
    event.problem === undefined &&
    event.powered_off !== true &&
    (nextStatus === undefined || nextStatus === 'offline' || nextStatus === 'degraded')
  const problemSource =
    event.problem === undefined ? (retainPreviousProblem ? previousProblem : null) : event.problem
  const nextProblems = retainPreviousProblem
    ? current.problems.slice()
    : current.problems.filter((problem) => problem.node_id !== nodeId)
  const nextNeedsAttention = retainPreviousProblem
    ? (current.needs_attention ?? current.problems).slice()
    : (current.needs_attention ?? current.problems).filter((problem) => problem.node_id !== nodeId)
  if (
    problemSource &&
    (nextStatus === 'offline' || nextStatus === 'degraded') &&
    !event.powered_off
  ) {
    if (!retainPreviousProblem) {
      nextProblems.push(problemSource)
      nextNeedsAttention.push(problemSource)
    }
  }
  const sortLongestFirst = (problems: DashboardProblem[]) =>
    problems.sort((left, right) => right.duration_seconds - left.duration_seconds)
  const offlineCount = Math.max(0, updatedCounts.offline - updatedCounts.powered_off)
  const tabTitle =
    event.tab_title ?? (offlineCount > 0 ? `(${offlineCount}) Dashboard` : 'Dashboard')
  return {
    ...current,
    counts: updatedCounts,
    problems: sortLongestFirst(nextProblems),
    needs_attention: sortLongestFirst(nextNeedsAttention),
    tab_title: tabTitle,
  }
}

export class DashboardStatusPatchQueue {
  private readonly pending = new Map<string, StatusNodeEvent>()
  private frame: number | ReturnType<typeof setTimeout> | null = null
  private readonly requestFrame: (callback: FrameRequestCallback) => number
  private readonly cancelFrame: (handle: number) => void
  private readonly queryClient: QueryClient

  constructor(queryClient: QueryClient) {
    this.queryClient = queryClient
    this.requestFrame =
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame.bind(window)
        : (callback) => window.setTimeout(() => callback(0), 16)
    this.cancelFrame =
      typeof window.cancelAnimationFrame === 'function'
        ? window.cancelAnimationFrame.bind(window)
        : (handle) => window.clearTimeout(handle)
  }

  enqueue(event: RealtimeEvent<StatusNodeEvent>): void {
    const nodeId = event.data.node_id ?? event.topic.slice('status.node.'.length)
    if (!nodeId || nodeId === '*') {
      return
    }
    const existing = this.pending.get(nodeId)
    this.pending.set(nodeId, { ...existing, ...event.data })
    if (this.frame === null) {
      this.frame = this.requestFrame(() => this.flush())
    }
  }

  dispose(): void {
    if (this.frame !== null) {
      this.cancelFrame(this.frame as number)
      this.frame = null
    }
    this.pending.clear()
  }

  private flush(): void {
    this.frame = null
    const patches = [...this.pending.entries()]
    this.pending.clear()
    for (const [nodeId, event] of patches) {
      this.queryClient.setQueryData<DashboardSummary>(dashboardSummaryKey, (current) =>
        patchDashboardNode(current, nodeId, event),
      )
    }
  }
}
