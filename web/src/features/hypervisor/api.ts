import { api } from '@/api/client'

const base = '/api/v1/hypervisor/connections'

export type ConnectionType = 'esxi' | 'vcenter' | 'truenas' | 'synology' | 'virtualbox' | 'lab'
export const connectionTypes: readonly Exclude<ConnectionType, 'lab'>[] = [
  'esxi',
  'vcenter',
  'truenas',
  'synology',
  'virtualbox',
]

export type Connection = {
  id: string
  name: string
  type: ConnectionType | string
  endpoint: string
  credential_id: string | null
  tls_mode: 'verify' | 'pin' | 'skip' | string
  tls_pin?: string
  interval_minutes: number
  enabled: boolean
  host_node_id: string | null
  last_sync_at: string | null
  last_status: 'never' | 'ok' | 'failed' | string
  last_duration_ms: number
  last_vm_count: number
  last_error: string
  version: number
  created_at: string
  vms_missing: number
}

export type ConnectionInput = {
  name?: string
  type?: string
  endpoint?: string
  credential_id?: string | null
  tls_mode?: string
  tls_pin?: string
  interval_minutes?: number
  enabled?: boolean
  host_node_id?: string | null
}

export type TestResult = {
  version: string
  host_name: string
  vm_count: number
  missing_permissions: string[]
  // Not returned by the server today; shown and confirmed when it is (VirtualBox SSH host key).
  fingerprint?: string
}

export type SyncRun = {
  started_at: string | null
  finished_at: string | null
  status: string
  vms_seen: number
  created: number
  updated: number
  missing: number
  error: string
  trigger: string
}

export type SyncResult = {
  status: string
  vms_seen: number
  created: number
  updated: number
  missing: number
  duration_ms: number
  error?: string
}

export type CredentialRow = { id: string; label: string; kind: string; node_name?: string }

export const keys = {
  list: ['hypervisor', 'connections'] as const,
  history: (id: string) => ['hypervisor', 'connections', id, 'syncs'] as const,
  credentials: ['hypervisor', 'credentials'] as const,
}

const json = { 'Content-Type': 'application/json' }

export const fetchConnections = () => api.request<{ items: Connection[]; types: string[] }>(base)
export const testConnection = (input: ConnectionInput) =>
  api.request<TestResult>(`${base}/test`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify(input),
  })
export const createConnection = (input: ConnectionInput) =>
  api.request<Connection>(base, { method: 'POST', headers: json, body: JSON.stringify(input) })
export const updateConnection = (c: Connection, input: ConnectionInput) =>
  api.request<Connection>(`${base}/${c.id}`, {
    method: 'PATCH',
    headers: { ...json, 'If-Match': `"${c.version}"` },
    body: JSON.stringify(input),
  })
export const deleteConnection = (id: string, vms: 'keep' | 'archive') =>
  api.request<void>(`${base}/${id}?vms=${vms}`, { method: 'DELETE' })
export const syncNow = (id: string) =>
  api.request<SyncResult>(`${base}/${id}/sync`, { method: 'POST' })
export const fetchHistory = (id: string) =>
  api.request<{ items: SyncRun[] }>(`${base}/${id}/syncs`).then((r) => r.items)
export const fetchCredentials = () =>
  api.request<{ items: CredentialRow[] }>('/api/v1/vault/credentials').then((r) => r.items)
