import { api } from '@/api/client'

export type MetricsRow = {
  node_id: string
  name: string
  zone: string
  type: string
  state: 'online' | 'degraded' | 'offline' | 'maintenance' | 'unknown'
  latency_ms: number | null
  avg_ms: number | null
  max_ms: number | null
  loss_pct: number
  uptime_24h: number | null
  samples: number
  spark: Array<number | null>
  last_check_at: string | null
}

export type MetricsPage = { items: MetricsRow[]; total: number; next_cursor: string }

export type MetricsFilters = { q: string; zone: string; status: string }

export function fetchMetrics(filters: MetricsFilters, cursor: string): Promise<MetricsPage> {
  const query = new URLSearchParams({ limit: '50' })
  if (filters.q) query.set('q', filters.q)
  if (filters.zone) query.set('zone', filters.zone)
  if (filters.status) query.set('status', filters.status)
  if (cursor) query.set('cursor', cursor)
  return api.request<MetricsPage>(`/api/v1/metrics/overview?${query.toString()}`)
}

export function fetchZoneNames(): Promise<{ items: Array<{ id: string; name: string }> }> {
  return api.request('/api/v1/zones')
}
