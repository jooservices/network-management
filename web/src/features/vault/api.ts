import { ApiError, api } from '@/api/client'

export type CredentialKind = 'ssh' | 'web' | 'snmp-v3' | 'snmp-v2c' | 'snmp-v1' | 'api'
export type CredentialHealth = 'weak' | 'reused' | 'expired'

export const kindNameKeys = {
  ssh: 'kindNames.ssh',
  web: 'kindNames.web',
  'snmp-v3': 'kindNames.snmp-v3',
  'snmp-v2c': 'kindNames.snmp-v2c',
  'snmp-v1': 'kindNames.snmp-v1',
  api: 'kindNames.api',
  'hypervisor-api': 'kindNames.hypervisor-api',
} as const

export type CredentialMetadata = {
  id: string
  node_id: string
  node_name: string
  zone_id: string
  service: string
  label: string
  kind: CredentialKind
  username: string
  version: number
  age_days: number
  updated_at: string
  rotation_overdue: boolean
  last_revealed_by: string | null
  last_revealed_at: string | null
  health: CredentialHealth[]
}

export type CredentialVersion = {
  version: number
  created_at: string
  created_by: string
  note?: string
  current: boolean
}

export type CredentialProfile = {
  id: string
  name: string
  protocol: string
  scope_summary: string
  priority: number
  enabled: boolean
  last_success_at: string | null
  success_count: number
  pinned_nodes: string[]
  failing: boolean
  username: string
  auth_protocol: string
  privacy_protocol: string
  scope: { subnets: string[]; zones: string[]; tags: string[] }
}

export type VaultFilters = {
  kind?: string
  zoneId?: string
  health?: string
  nodeId?: string
}

export type CredentialInput = {
  label: string
  kind: CredentialKind
  username: string
  service?: string
  password?: string
  private_key?: string
  auth_secret?: string
  privacy_secret?: string
  auth_protocol?: string
  privacy_protocol?: string
  api_key?: string
  notes?: string
}

export type ProfileInput = {
  name: string
  protocol: string
  username: string
  auth_protocol: string
  privacy_protocol: string
  scope: { subnets: string[]; zones: string[]; tags: string[] }
  enabled: boolean
  secret?: string
  auth_secret?: string
  privacy_secret?: string
  secret_kind?: 'password' | 'private_key'
}

export type VaultStatus = { unlocked: boolean; vaultLocked?: boolean }

export type RevealResult = { secret: string; hide_after_seconds?: number }

export type VaultNode = {
  id: string
  name: string
  zone_id: string
  services?: string[]
}

export const vaultKeys = {
  nodeCredentials: (nodeId: string) => ['vault', 'node-credentials', nodeId] as const,
  status: ['vault', 'status'] as const,
  credentials: (filters: VaultFilters) => ['vault', 'credentials', filters] as const,
  profiles: ['vault', 'profiles'] as const,
  versions: (credentialId: string) => ['vault', 'versions', credentialId] as const,
  nodes: ['vault', 'nodes'] as const,
  node: (nodeId: string) => ['vault', 'node', nodeId] as const,
  revealReasons: ['vault', 'reveal-reasons'] as const,
}

function queryString(filters: VaultFilters): string {
  const query = new URLSearchParams()
  for (const key of ['kind', 'zoneId', 'nodeId', 'health'] as const) {
    const value = filters[key]
    if (value) query.set(key, value)
  }
  const value = query.toString()
  return value ? `?${value}` : ''
}

export function fetchNodeCredentials(nodeId: string): Promise<CredentialMetadata[]> {
  return api.request(`/api/v1/nodes/${encodeURIComponent(nodeId)}/credentials`)
}

export function fetchVaultStatus(): Promise<VaultStatus> {
  return api.request('/api/v1/vault/status')
}

export function unlockVault(code: string): Promise<VaultStatus> {
  return api.request('/api/v1/vault/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
}

export function lockVault(): Promise<void> {
  return api.request('/api/v1/vault/lock', { method: 'POST' })
}

export function fetchVaultCredentials(filters: VaultFilters): Promise<CredentialMetadata[]> {
  return api.request(`/api/v1/vault/credentials${queryString(filters)}`)
}

export function fetchCredentialProfiles(): Promise<CredentialProfile[]> {
  return api.request('/api/v1/vault/profiles')
}

export function fetchCredentialVersions(credentialId: string): Promise<CredentialVersion[]> {
  return api.request(`/api/v1/credentials/${encodeURIComponent(credentialId)}/versions`)
}

export function fetchVaultNodes(): Promise<VaultNode[]> {
  return api
    .request<VaultNode[] | { items: VaultNode[] }>('/api/v1/nodes')
    .then((result) => (Array.isArray(result) ? result : result.items))
}

export function fetchVaultNode(nodeId: string): Promise<VaultNode> {
  return api.request(`/api/v1/nodes/${encodeURIComponent(nodeId)}`)
}

export function fetchRevealReasons(): Promise<string[]> {
  return api.request('/api/v1/me/reveal-reasons')
}

export function revealCredential(
  credentialId: string,
  field: string,
  reason: string,
  authenticatorCode?: string,
): Promise<RevealResult> {
  return api.request(`/api/v1/credentials/${encodeURIComponent(credentialId)}/reveal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ field, reason, authenticator_code: authenticatorCode }),
  })
}

export function isVaultLockedError(error: unknown): boolean {
  return error instanceof ApiError && (error.vaultLocked || error.code === 'vault_locked')
}

export function isVaultSessionLocked(error: unknown): boolean {
  return error instanceof ApiError && error.status === 423 && error.code === 'vault_locked'
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined
}

export function rateLimitMinutes(error: unknown): number {
  if (!(error instanceof ApiError)) return 1
  const seconds = Number(error.retryAfter)
  return Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.ceil(seconds / 60)) : 1
}
