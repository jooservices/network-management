import { api } from '@/api/client'

export type NodeStatus = 'online' | 'degraded' | 'offline' | 'unknown' | 'maintenance'
export type NodeType =
  | 'router'
  | 'switch'
  | 'nas'
  | 'server'
  | 'hypervisor'
  | 'vm'
  | 'ap'
  | 'ups'
  | 'printer'
  | 'workstation'
  | 'other'
  | string

export type NodeInterface = {
  name: string
  mac: string
  ips: string[]
  speed: string
  state: 'up' | 'down'
}

export type InventorySuggestion = {
  id: string
  field: string
  currentValue: string
  suggestedValue: string
  discoveredAt: string
}

export type CatalogModelIdentity = {
  id: string
  vendor: string
  series: string
  model: string
  platform: string
  source: string
  retired: boolean
}

// What GET /api/v1/catalog/models returns for each model (the parts the picker uses).
type CatalogModelEntry = {
  id: string
  name: string
  source: string
  retired: boolean
  vendor?: { name: string }
  series?: { name: string }
  platform?: { name: string }
}

export type NodeService = { port: number; protocol: string; name: string; state: 'open' | 'closed' }

export type InventoryNode = {
  id: string
  name: string
  type: NodeType
  zone: string
  status: NodeStatus
  ips: string[]
  primaryIp: string | null
  vendor: string
  model: string
  platform: string
  tags: string[]
  archived: boolean
  archivedAt?: string | null
  archivedBy?: string | null
  version: number
  lastSeen: string
  lastDiscovery: string | null
  lastDiscoveryRunId?: string | null
  identityLocked: boolean
  identitySource: string
  mac: string
  serial: string
  notes: string
  services: NodeService[]
  interfaces: NodeInterface[]
  customFields: Record<string, string>
  catalogIdentityId?: string | null
  fieldLocks?: Record<string, boolean>
  fieldProvenance?: Record<string, { source: string; at: string }>
  suggestions?: InventorySuggestion[]
}

export type InventoryFilters = {
  q: string
  zone: string
  type: string
  status: string
  tag: string
  archived: string
  sort: string
  dir: 'asc' | 'desc'
  view: string
  cursor: string
}

export type NodePage = {
  items: InventoryNode[]
  total: number
  next_cursor: string | null
  previous_cursor: string | null
  quick_views?: Array<{ id: string; label: string; status: NodeStatus; available: boolean }>
}

export type SavedView = {
  id: string
  name: string
  filters: Partial<InventoryFilters>
  is_default: boolean
}
export type NodeTypeDefinition = {
  id: string
  label: string
  fields: Array<{
    id: string
    label: string
    type: 'text' | 'number' | 'select'
    options?: string[]
  }>
}
export type VersionedNode = { node: InventoryNode; etag: string }

export const inventoryQueryKey = ['inventory', 'nodes'] as const
export const savedViewsKey = ['inventory', 'views'] as const
export const nodeTypesKey = ['inventory', 'node-types'] as const

type ServerNode = {
  id: string
  name: string
  type: string
  zone: string
  zone_id: string
  vendor: string
  model: string
  platform: string
  serial: string
  notes: string
  tags: string[] | null
  status: NodeStatus
  origin: string
  identity_locked: boolean
  provenance: Record<string, { source: string; at: string }> | null
  custom: Record<string, unknown> | null
  version: number
  archived: boolean
  archived_at: string | null
  archived_by: string
  first_seen_at: string
  last_seen_at: string | null
  ips: Array<{ ip: string; primary: boolean }> | null
  interfaces: Array<{ id: string; name: string; mac: string; speed: string; up: boolean }> | null
  services: Array<{ port: number; proto: string; name: string; state: string }> | null
}

/** The server's node (snake_case, addresses as objects) in the shape the screens use. Mock data already has that shape. */
export function normalizeNode(raw: InventoryNode | ServerNode): InventoryNode {
  if (!('zone_id' in raw)) return raw
  const ips = raw.ips ?? []
  const interfaces = raw.interfaces ?? []
  const discovered = Object.values(raw.provenance ?? {})
    .filter((entry) => entry.source === 'discovery')
    .map((entry) => entry.at)
    .sort()
  return {
    id: raw.id,
    name: raw.name,
    type: raw.type,
    zone: raw.zone,
    status: raw.status,
    ips: ips.map((item) => item.ip),
    primaryIp: ips.find((item) => item.primary)?.ip ?? ips[0]?.ip ?? null,
    vendor: raw.vendor,
    model: raw.model,
    platform: raw.platform,
    tags: raw.tags ?? [],
    archived: raw.archived,
    archivedAt: raw.archived_at,
    archivedBy: raw.archived_by || null,
    version: raw.version,
    lastSeen: raw.last_seen_at ?? raw.first_seen_at,
    lastDiscovery: discovered.length ? discovered[discovered.length - 1]! : null,
    identityLocked: raw.identity_locked,
    identitySource: raw.origin,
    mac: interfaces.find((item) => item.mac)?.mac ?? '',
    serial: raw.serial,
    notes: raw.notes,
    services: (raw.services ?? []).map((item) => ({
      port: item.port,
      protocol: item.proto,
      name: item.name,
      state: item.state === 'closed' ? 'closed' : 'open',
    })),
    interfaces: interfaces.map((item) => ({
      name: item.name,
      mac: item.mac,
      ips: [],
      speed: item.speed,
      state: item.up ? 'up' : 'down',
    })),
    customFields: Object.fromEntries(
      Object.entries(raw.custom ?? {}).map(([key, value]) => [key, String(value ?? '')]),
    ),
    fieldProvenance: raw.provenance ?? {},
  }
}

/** What the server accepts when a node is created or changed (only the fields that are set are sent). */
export function toNodeInput(
  node: Partial<InventoryNode>,
  current?: InventoryNode,
  fieldTypes: Record<string, string> = {},
): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const key of [
    'name',
    'type',
    'zone',
    'vendor',
    'model',
    'platform',
    'serial',
    'notes',
    'tags',
  ] as const)
    if (node[key] !== undefined) body[key] = node[key]
  if (node.ips !== undefined) body.ips = node.ips
  if (node.identityLocked !== undefined) body.identity_locked = node.identityLocked
  if (node.services !== undefined)
    body.services = node.services.map((item) => ({
      port: item.port,
      proto: item.protocol,
      name: item.name,
      state: item.state,
    }))
  if (node.customFields !== undefined)
    body.custom = Object.fromEntries(
      Object.entries(node.customFields)
        .filter(([, value]) => value !== '')
        .map(([key, value]) => [key, fieldTypes[key] === 'number' ? Number(value) : value]),
    )
  if (node.mac !== undefined) {
    const interfaces = (current?.interfaces ?? []).map((item) => ({
      name: item.name,
      mac: item.mac,
      speed: item.speed,
      up: item.state === 'up',
    }))
    if (interfaces.length) interfaces[0]!.mac = node.mac
    else if (node.mac) interfaces.push({ name: 'eth0', mac: node.mac, speed: '', up: true })
    if (interfaces.length || current) body.interfaces = interfaces
  }
  return body
}

/** The If-Match value for a node version (the server's ETag is the quoted version number). */
export function versionEtag(node: Pick<InventoryNode, 'version'>): string {
  return `"${node.version}"`
}

function normalizePage(raw: NodePage, offset: number, limit: number): NodePage {
  const items = (raw.items as Array<InventoryNode | ServerNode>).map(normalizeNode)
  return {
    ...raw,
    items,
    next_cursor: raw.next_cursor ? raw.next_cursor : null,
    previous_cursor:
      raw.previous_cursor !== undefined
        ? raw.previous_cursor
        : offset > 0
          ? String(Math.max(0, offset - limit))
          : null,
  }
}

export function fetchNodes(filters: InventoryFilters, limit = 20): Promise<NodePage> {
  const params = new URLSearchParams()
  for (const key of [
    'q',
    'zone',
    'type',
    'status',
    'tag',
    'archived',
    'sort',
    'dir',
    'cursor',
  ] as const) {
    const value =
      key === 'sort' && filters.sort === 'identity'
        ? 'vendor'
        : key === 'sort' && filters.sort === 'ips'
          ? 'ip'
          : filters[key]
    if (value) params.set(key, value)
  }
  params.set('limit', String(limit))
  const offset = Number(filters.cursor) || 0
  return api
    .request<NodePage>(`/api/v1/nodes?${params.toString()}`)
    .then((page) => normalizePage(page, offset, limit))
}

export async function fetchNode(id: string): Promise<VersionedNode> {
  const response = await api.requestWithMetadata<InventoryNode | ServerNode>(
    `/api/v1/nodes/${encodeURIComponent(id)}`,
  )
  const node = normalizeNode(response.data)
  return { node, etag: response.headers.get('ETag') ?? versionEtag(node) }
}

type StatusCheck = { name: string; status: string; detail: string }
type ServerStatus = {
  state: NodeStatus
  reason_text?: string
  since?: string
  checks: Array<{
    kind: string
    port: number
    last_ok: boolean | null
    last_latency_ms: number | null
    last_at: string | null
    disabled: boolean
  }>
}

export async function fetchNodeStatus(
  id: string,
): Promise<{ status: NodeStatus; reason?: string; checks: StatusCheck[] }> {
  const raw = await api.request<ServerStatus | { status: NodeStatus; checks: StatusCheck[] }>(
    `/api/v1/nodes/${encodeURIComponent(id)}/status`,
  )
  if ('status' in raw) return raw
  return {
    status: raw.state,
    reason: raw.reason_text || undefined,
    checks: raw.checks.map((check) => ({
      name: check.port ? `${check.kind.toUpperCase()} ${check.port}` : check.kind.toUpperCase(),
      status: check.disabled
        ? 'unknown'
        : check.last_ok === null
          ? 'unknown'
          : check.last_ok
            ? 'passing'
            : 'failing',
      detail: check.disabled
        ? 'Check turned off'
        : check.last_ok === null
          ? 'Not checked yet'
          : check.last_ok
            ? `Replied in ${check.last_latency_ms ?? 0} ms`
            : 'No reply',
    })),
  }
}

export type NodeHistory = { id: string; actor: string; action: string; detail: string; at: string }
type AuditEntry = {
  id: number
  at: string
  actor_name: string
  action: string
  detail: Record<string, unknown> | null
}
export async function fetchNodeHistory(id: string): Promise<{ items: NodeHistory[] }> {
  const raw = await api.request<{ items: Array<NodeHistory | AuditEntry> }>(
    `/api/v1/nodes/${encodeURIComponent(id)}/history`,
  )
  return {
    items: raw.items.map((item) =>
      'actor_name' in item
        ? {
            id: String(item.id),
            actor: item.actor_name,
            action: item.action,
            detail: Object.entries(item.detail ?? {})
              .map(
                ([key, value]) =>
                  `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`,
              )
              .join(', '),
            at: item.at,
          }
        : item,
    ),
  }
}

export type ZoneSummary = { id: string; name: string; node_count: number }
export const zonesKey = ['inventory', 'zones'] as const
export function fetchZones(): Promise<{ items: ZoneSummary[] }> {
  return api.request<{ items: ZoneSummary[] }>('/api/v1/zones')
}

export function fetchSavedViews(): Promise<{
  items: SavedView[]
  quick_views: NodePage['quick_views']
}> {
  return api.request<{ items: SavedView[]; quick_views: NodePage['quick_views'] }>('/api/v1/views')
}

type ServerNodeType = {
  id: string
  label: string
  fields: Array<{ key: string; label: string; type: string; options?: string[] }>
}
export async function fetchNodeTypes(): Promise<{ items: NodeTypeDefinition[] }> {
  const raw = await api.request<{ items: Array<NodeTypeDefinition | ServerNodeType> }>(
    '/api/v1/node-types',
  )
  return {
    items: raw.items.map((item) => ({
      id: item.id,
      label: item.label,
      fields: item.fields.map((field) =>
        'key' in field
          ? {
              id: field.key,
              label: field.label,
              type: field.type === 'number' || field.type === 'select' ? field.type : 'text',
              options: field.options,
            }
          : field,
      ),
    })),
  }
}

export async function searchCatalogModelIdentities(query: string): Promise<{
  items: CatalogModelIdentity[]
}> {
  const params = new URLSearchParams({ q: query, limit: '8' })
  const page = await api.request<{ items: CatalogModelEntry[] }>(
    `/api/v1/catalog/models?${params.toString()}`,
  )
  return {
    items: page.items.map((entry) => ({
      id: entry.id,
      vendor: entry.vendor?.name ?? '',
      series: entry.series?.name ?? '',
      model: entry.name,
      platform: entry.platform?.name ?? '',
      source: entry.source,
      retired: entry.retired,
    })),
  }
}

export async function exportNodes(filters: InventoryFilters, columns: string[]): Promise<void> {
  const params = new URLSearchParams()
  for (const key of ['q', 'zone', 'type', 'status', 'tag', 'archived', 'sort', 'dir'] as const) {
    const value = filters[key]
    if (value) params.set(key, value)
  }
  params.set('columns', columns.join(','))
  const { data, headers } = await api.requestBlob(`/api/v1/nodes/export.csv?${params.toString()}`)
  const url = URL.createObjectURL(data)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download =
    headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/)?.[1] ?? 'inventory.csv'
  anchor.click()
  URL.revokeObjectURL(url)
}

export type NodeNeighbour = {
  linkId: string
  nodeId: string
  name: string
  localPort: string
  remotePort: string
  speed: string
  down: boolean
}

type ServerLink = {
  id: string
  a: string
  b: string
  a_port: string
  b_port: string
  speed: string
  hidden: boolean
  down: boolean
}

/** The devices this one is linked to, with the port on each side. */
export async function fetchNodeNeighbours(id: string): Promise<{ items: NodeNeighbour[] }> {
  const links = await api.request<{ items: ServerLink[] }>('/api/v1/links')
  const mine = links.items.filter((link) => !link.hidden && (link.a === id || link.b === id))
  if (!mine.length) return { items: [] }
  const nodes = await api.request<{ items: Array<{ id: string; name: string }> }>(
    '/api/v1/nodes?limit=500',
  )
  const names = new Map(nodes.items.map((node) => [node.id, node.name]))
  return {
    items: mine.map((link) => {
      const outgoing = link.a === id
      const otherId = outgoing ? link.b : link.a
      return {
        linkId: link.id,
        nodeId: otherId,
        name: names.get(otherId) ?? otherId,
        localPort: outgoing ? link.a_port : link.b_port,
        remotePort: outgoing ? link.b_port : link.a_port,
        speed: link.speed,
        down: link.down,
      }
    }),
  }
}
