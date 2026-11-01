import { api } from '@/api/client'

export const dashboardSummaryKey = ['dashboard', 'summary'] as const

export type NodeStatus = 'online' | 'degraded' | 'offline' | 'maintenance' | 'unknown'
export type ProblemSeverity = 'critical' | 'warning' | 'info'

export type DashboardCounts = {
  total: number
  online: number
  degraded: number
  offline: number
  maintenance: number
  unknown: number
  powered_off: number
  unreachable: number
}

export type DashboardProblem = {
  node_id: string
  node_name: string
  severity: ProblemSeverity
  message: string
  duration_seconds: number
  status?: NodeStatus
}

export type DashboardBreakdown = {
  label: string
  count: number
}

export type DashboardActivity = {
  id: string
  kind: 'discovery' | 'hypervisor_sync' | 'audit'
  actor: string
  message: string
  at: string
}

export type DashboardAuditHighlight = {
  id: string
  actor: string
  message: string
  at: string
}

export type ReviewQueueCounts = {
  unrecognised: number
  suggested_identities: number
  conflicts: number
  ignored: number
  total: number
}

export type DashboardSummary = {
  counts: DashboardCounts
  problems: DashboardProblem[]
  needs_attention?: DashboardProblem[]
  by_type: DashboardBreakdown[]
  by_zone: DashboardBreakdown[]
  activity: DashboardActivity[]
  audit_highlights: DashboardAuditHighlight[]
  review_queue: ReviewQueueCounts
  tab_title: string
}

export function fetchDashboardSummary(): Promise<DashboardSummary> {
  return api.request<DashboardSummary>('/api/v1/dashboard/summary')
}

export function getDashboardProblems(summary: DashboardSummary): DashboardProblem[] {
  const source = summary.needs_attention ?? summary.problems
  return [...source]
    .sort((left, right) => right.duration_seconds - left.duration_seconds)
    .slice(0, 7)
}

export function tabTitleForSummary(summary: DashboardSummary): string {
  const offlineExcludingPoweredOff = Math.max(
    0,
    summary.counts.offline - summary.counts.powered_off,
  )
  return (
    summary.tab_title ||
    (offlineExcludingPoweredOff > 0 ? `(${offlineExcludingPoweredOff}) Dashboard` : 'Dashboard')
  )
}
