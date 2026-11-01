import { api } from '@/api/client'

export type CheckKind = 'icmp' | 'tcp' | 'snmp'

export type NodeCheck = {
  kind: CheckKind
  port: number
  critical: boolean
  disabled: boolean
  interval_seconds: number | null
  last_ok: boolean | null
  last_latency_ms: number | null
  last_reason?: string
  last_at: string | null
}

export type NodeStatusDetail = {
  node_id: string
  state: string
  flags: string[]
  reason: string
  reason_text: string
  since: string
  last_check_at: string | null
  checks: NodeCheck[]
}

export type StatusEvent = {
  state: string
  flags: string[]
  reason: string
  reason_text: string
  started_at: string
  ended_at: string | null
  duration_seconds: number
}

export type LatencyPoint = {
  t: string
  avgMs: number | null
  maxMs: number | null
  lossPct: number
}

export type UptimeRange = '24h' | '7d' | '30d'
export type UptimeMap = Record<string, Record<UptimeRange, number | null>>

export type MaintenanceWindow = {
  id: string
  scope_type: 'node' | 'tag' | 'zone'
  scope_value: string
  kind: 'once' | 'recurring'
  starts_at: string | null
  ends_at: string | null
  cron?: string
  duration_minutes?: number
  note: string
  created_by: string
  state: 'scheduled' | 'active' | 'ended'
}

export type MaintenanceInput = {
  scope_type: 'node' | 'tag' | 'zone'
  scope_value: string
  kind: 'once' | 'recurring'
  starts_at?: string
  ends_at?: string
  cron?: string
  duration_minutes?: number
  note: string
}

export const statusKey = (nodeId: string) => ['status', 'node', nodeId] as const
export const maintenanceKey = ['status', 'maintenance'] as const

const id = encodeURIComponent

export function fetchNodeStatusDetail(nodeId: string): Promise<NodeStatusDetail> {
  return api.request(`/api/v1/nodes/${id(nodeId)}/status`)
}

export function fetchStatusHistory(nodeId: string, from: Date, to: Date) {
  const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
  return api.request<{ items: StatusEvent[] }>(`/api/v1/nodes/${id(nodeId)}/status/history?${q}`)
}

export function fetchLatency(nodeId: string, from: Date, to: Date) {
  const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
  return api.request<{ items: LatencyPoint[] }>(`/api/v1/nodes/${id(nodeId)}/status/latency?${q}`)
}

export function fetchUptime(nodeIds: string[]) {
  return api.request<{ items: UptimeMap }>(
    `/api/v1/status/uptime?nodeIds=${nodeIds.map(id).join(',')}`,
  )
}

export type CheckChange = { critical?: boolean; disabled?: boolean; interval_seconds?: number }

export function updateCheck(
  nodeId: string,
  kind: string,
  port: number,
  change: CheckChange,
): Promise<NodeStatusDetail> {
  return api.request(`/api/v1/nodes/${id(nodeId)}/checks/${id(kind)}/${port}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  })
}

export function fetchMaintenance() {
  return api.request<{ items: MaintenanceWindow[] }>('/api/v1/maintenance')
}

export function createMaintenance(input: MaintenanceInput): Promise<MaintenanceWindow> {
  return api.request('/api/v1/maintenance', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function endMaintenance(windowId: string): Promise<MaintenanceWindow> {
  return api.request(`/api/v1/maintenance/${id(windowId)}/end`, { method: 'POST' })
}

export function deleteMaintenance(windowId: string): Promise<void> {
  return api.request(`/api/v1/maintenance/${id(windowId)}`, { method: 'DELETE' })
}

export function fetchZoneNames(): Promise<{ items: Array<{ name: string }> }> {
  return api.request('/api/v1/zones')
}
