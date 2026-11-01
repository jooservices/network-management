import { api } from '@/api/client'

export type AuditEntry = {
  id: number
  at: string
  actor_type: string
  actor_id: string
  actor_name: string
  action: string
  target_type: string
  target_id: string
  target_name: string
  detail: Record<string, unknown> | null
}

export type AuditPage = { items: AuditEntry[]; next_cursor: string }

export type AuditFilters = {
  range: string
  from: string
  to: string
  actor: string
  action: string
  target_type: string
  q: string
}

export const emptyFilters: AuditFilters = {
  range: '',
  from: '',
  to: '',
  actor: '',
  action: '',
  target_type: '',
  q: '',
}

export const filterKeys = Object.keys(emptyFilters)

const HOUR = 3_600_000
const spans: Record<string, number> = {
  '24h': 24 * HOUR,
  '7d': 7 * 24 * HOUR,
  '30d': 30 * 24 * HOUR,
}

// The URL carries `range` (24h is the default and is left out); the request carries RFC 3339 times.
export function auditQuery(filters: AuditFilters, cursor?: string, now = Date.now()): string {
  const params = new URLSearchParams()
  const range = filters.range || '24h'
  if (range === 'custom') {
    if (filters.from) params.set('from', `${filters.from}T00:00:00Z`)
    if (filters.to) params.set('to', `${filters.to}T23:59:59Z`)
  } else if (range !== 'all') {
    params.set('from', new Date(now - (spans[range] ?? spans['24h']!)).toISOString())
  }
  if (filters.actor.trim()) params.set('actor', filters.actor.trim())
  if (filters.action.trim()) params.set('action', filters.action.trim())
  if (filters.target_type) params.set('target_type', filters.target_type)
  if (filters.q.trim()) params.set('q', filters.q.trim())
  if (cursor) params.set('cursor', cursor)
  const text = params.toString()
  return text ? `?${text}` : ''
}

export function fetchAudit(filters: AuditFilters, cursor?: string): Promise<AuditPage> {
  return api.request<AuditPage>(`/api/v1/audit${auditQuery(filters, cursor)}`)
}

export function fetchNodeHistory(nodeId: string, cursor?: string): Promise<AuditPage> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''
  return api.request<AuditPage>(`/api/v1/nodes/${encodeURIComponent(nodeId)}/history${query}`)
}

export function verifyAudit(): Promise<{ intact: boolean; first_bad_id: number }> {
  return api.request('/api/v1/audit/verify')
}

export function exportUrl(filters: AuditFilters): string {
  return `/api/v1/audit/export.csv${auditQuery(filters)}`
}

// A short sentence from the detail map: "role: Viewer, scope: all".
export function summarize(detail: AuditEntry['detail']): string {
  if (!detail) return ''
  const parts: string[] = []
  for (const [key, value] of Object.entries(detail)) {
    if (key === 'before' || key === 'after' || key === 'reason') continue
    if (value === null || value === undefined || value === '') continue
    parts.push(`${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
  }
  if (typeof detail.reason === 'string') parts.unshift(detail.reason)
  const text = parts.join(', ')
  return text.length > 120 ? `${text.slice(0, 117)}…` : text
}

export const REDACTED = '[redacted]'
