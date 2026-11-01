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
  model: string
  platform: string
  source: string
  updatedAt: string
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
  return api.request<NodePage>(`/api/v1/nodes?${params.toString()}`)
}

export async function fetchNode(id: string): Promise<VersionedNode> {
  const response = await api.requestWithMetadata<InventoryNode>(
    `/api/v1/nodes/${encodeURIComponent(id)}`,
  )
  return {
    node: response.data,
    etag: response.headers.get('ETag') ?? `"${response.data.id}-v${response.data.version}"`,
  }
}

export function fetchNodeStatus(id: string): Promise<{
  status: NodeStatus
  checks: Array<{ name: string; status: string; detail: string }>
}> {
  return api.request<{
    status: NodeStatus
    checks: Array<{ name: string; status: string; detail: string }>
  }>(`/api/v1/nodes/${encodeURIComponent(id)}/status`)
}

export type NodeHistory = { id: string; actor: string; action: string; detail: string; at: string }
export function fetchNodeHistory(id: string): Promise<{ items: NodeHistory[] }> {
  return api.request<{ items: NodeHistory[] }>(`/api/v1/nodes/${encodeURIComponent(id)}/history`)
}

export function fetchSavedViews(): Promise<{
  items: SavedView[]
  quick_views: NodePage['quick_views']
}> {
  return api.request<{ items: SavedView[]; quick_views: NodePage['quick_views'] }>('/api/v1/views')
}

export function fetchNodeTypes(): Promise<{ items: NodeTypeDefinition[] }> {
  return api.request<{ items: NodeTypeDefinition[] }>('/api/v1/node-types')
}

export function searchCatalogModelIdentities(query: string): Promise<{
  items: CatalogModelIdentity[]
}> {
  const params = new URLSearchParams({ q: query, limit: '8' })
  return api.request<{ items: CatalogModelIdentity[] }>(
    `/api/v1/catalog/models?${params.toString()}`,
  )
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
