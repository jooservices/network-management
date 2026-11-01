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

// The vault stores one secret per credential. SNMP v3 packs its two passphrases and protocols into one JSON document.
export type CredentialInput = {
  label: string
  kind: CredentialKind
  username: string
  secret: string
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

// What the server sends for a credential (internal/vault.Credential); the page types add a few derived fields.
type WireCredential = {
  id: string
  node_id: string
  node_name: string
  label: string
  kind: CredentialKind
  username: string
  version: number
  rotated_at: string
  age_days: number
  rotation_overdue: boolean
  last_revealed_at: string | null
  last_revealed_by: string
  health: CredentialHealth[] | null
}

function fromWire(item: WireCredential, zoneByNode?: Map<string, string>): CredentialMetadata {
  return {
    id: item.id,
    node_id: item.node_id,
    node_name: item.node_name,
    zone_id: zoneByNode?.get(item.node_id) ?? '',
    service: '',
    label: item.label,
    kind: item.kind,
    username: item.username,
    version: item.version,
    age_days: item.age_days,
    updated_at: item.rotated_at,
    rotation_overdue: item.rotation_overdue,
    last_revealed_by: item.last_revealed_by || null,
    last_revealed_at: item.last_revealed_at,
    health: item.health ?? [],
  }
}

export async function fetchNodeCredentials(nodeId: string): Promise<CredentialMetadata[]> {
  const result = await api.request<{ items: WireCredential[] }>(
    `/api/v1/nodes/${encodeURIComponent(nodeId)}/credentials`,
  )
  return result.items.map((item) => fromWire(item))
}

export function fetchVaultStatus(): Promise<VaultStatus> {
  return api.request('/api/v1/vault/status')
}

export function unlockVault(code: string): Promise<VaultStatus> {
  return api.request('/api/v1/vault/unlock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ totp_code: code }),
  })
}

export function lockVault(): Promise<void> {
  return api.request('/api/v1/vault/lock', { method: 'POST' })
}

// The server lists every credential the person may read; the filters are applied here, on metadata only.
export async function fetchVaultCredentials(filters: VaultFilters): Promise<CredentialMetadata[]> {
  const [result, nodes] = await Promise.all([
    api.request<{ items: WireCredential[] }>('/api/v1/vault/credentials'),
    filters.zoneId ? fetchVaultNodes() : Promise.resolve([] as VaultNode[]),
  ])
  const zoneByNode = new Map(nodes.map((node) => [node.id, node.zone_id]))
  return result.items
    .map((item) => fromWire(item, zoneByNode))
    .filter(
      (item) =>
        (!filters.kind || item.kind === filters.kind) &&
        (!filters.nodeId || item.node_id === filters.nodeId) &&
        (!filters.zoneId || item.zone_id === filters.zoneId) &&
        (!filters.health || item.health.includes(filters.health as CredentialHealth)),
    )
}

type WireProfile = {
  id: string
  name: string
  kind: string
  zone_scope: string
  priority: number
  username: string
  params: Record<string, unknown> | null
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []

function profileFromWire(item: WireProfile): CredentialProfile {
  const params = item.params ?? {}
  const zones = item.zone_scope ? [item.zone_scope] : []
  const subnets = strings(params.subnets)
  const tags = strings(params.tags)
  return {
    id: item.id,
    name: item.name,
    protocol: item.kind,
    scope_summary: [
      ...subnets,
      ...zones.map((zone) => `Zone: ${zone}`),
      ...tags.map((tag) => `#${tag}`),
    ].join(', '),
    priority: item.priority,
    enabled: params.enabled !== false,
    last_success_at: null,
    success_count: 0,
    pinned_nodes: [],
    failing: false,
    username: item.username,
    auth_protocol: typeof params.auth_protocol === 'string' ? params.auth_protocol : '',
    privacy_protocol: typeof params.privacy_protocol === 'string' ? params.privacy_protocol : '',
    scope: { subnets, zones, tags },
  }
}

export async function fetchCredentialProfiles(): Promise<CredentialProfile[]> {
  const result = await api.request<{ items: WireProfile[] }>('/api/v1/vault/profiles')
  return result.items.map(profileFromWire)
}

// The server keeps one zone per profile plus free-form params; subnets, tags and the on/off switch live in params.
function profileBody(input: Partial<ProfileInput>, current?: CredentialProfile) {
  const body: Record<string, unknown> = {}
  if (input.name !== undefined) body.name = input.name
  if (input.username !== undefined) body.username = input.username
  const scope = input.scope ?? current?.scope
  if (scope) body.zone_scope = scope.zones[0] ?? ''
  if (input.scope || input.enabled !== undefined || input.auth_protocol !== undefined) {
    body.params = {
      enabled: input.enabled ?? current?.enabled ?? true,
      subnets: scope?.subnets ?? [],
      tags: scope?.tags ?? [],
      auth_protocol: input.auth_protocol ?? current?.auth_protocol ?? '',
      privacy_protocol: input.privacy_protocol ?? current?.privacy_protocol ?? '',
    }
  }
  if (input.secret) body.secret = input.secret
  return body
}

export function createProfile(input: ProfileInput): Promise<unknown> {
  return api.request('/api/v1/vault/profiles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...profileBody(input), kind: input.protocol }),
  })
}

export async function updateProfile(
  current: CredentialProfile,
  input: Partial<ProfileInput>,
): Promise<CredentialProfile> {
  const result = await api.request<WireProfile>(
    `/api/v1/vault/profiles/${encodeURIComponent(current.id)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profileBody(input, current)),
    },
  )
  return profileFromWire(result)
}

export async function fetchCredentialVersions(credentialId: string): Promise<CredentialVersion[]> {
  const result = await api.request<{ items: CredentialVersion[] }>(
    `/api/v1/credentials/${encodeURIComponent(credentialId)}/versions`,
  )
  return result.items
}

export async function fetchVaultNodes(): Promise<VaultNode[]> {
  const result = await api.request<{ items: VaultNode[] }>('/api/v1/nodes?limit=500')
  return result.items
}

export function fetchVaultNode(nodeId: string): Promise<VaultNode> {
  return api.request(`/api/v1/nodes/${encodeURIComponent(nodeId)}`)
}

export async function fetchRevealReasons(): Promise<string[]> {
  return (await api.request<{ items: string[] }>('/api/v1/me/reveal-reasons')).items
}

export function revealCredential(
  credentialId: string,
  _field: string, // one secret per credential today; kept so callers name what they reveal
  reason: string,
  authenticatorCode?: string,
): Promise<RevealResult> {
  return api.request(`/api/v1/credentials/${encodeURIComponent(credentialId)}/reveal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason, totp_code: authenticatorCode }),
  })
}

// The key file is missing on the server (503). A person who has not yet unlocked the page gets 423 instead.
export function isVaultLockedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.vaultLocked || (error.code === 'vault_locked' && error.status !== 423))
  )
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
