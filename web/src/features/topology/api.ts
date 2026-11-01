import { api } from '@/api/client'
import type { NodeStatus } from '@/features/dashboard/api'

export type { NodeStatus }

export type TopoPosition = { x: number; y: number }

export type TopoNode = {
  id: string
  name: string
  type: string
  zone: string
  status: NodeStatus
  flags: string[]
  position: TopoPosition | null
  group: string
}

export type TopoLink = {
  id: string
  a: string
  b: string
  a_port: string
  b_port: string
  kind: string
  speed: string
  confidence: number
  down: boolean
  hidden: boolean
  confirmed: boolean
  locked: boolean
  // Not returned by the current backend; the detail mock and later API versions set it.
  conflict?: boolean
}

export type TopoGraph = { nodes: TopoNode[]; links: TopoLink[] }

export type GroupBy = 'zone' | 'location' | 'none'

export type TopoLayout = {
  id: string
  name: string
  positions: Record<string, TopoPosition>
  created_by: string
  created_at: string
}

export type TopoPath = { nodes: string[]; links: string[] }

export type NeighbourGraph = { root: string; depth: number; nodes: TopoNode[]; links: TopoLink[] }

export type NodeInterface = { id: string; name: string; mac: string; speed: string; up: boolean }

export type NodeDetail = {
  id: string
  name: string
  type: string
  zone: string
  vendor: string
  model: string
  status: NodeStatus
  flags: string[]
  ips: { ip: string; primary: boolean }[]
  interfaces: NodeInterface[]
  last_seen_at: string | null
}

export type SearchHit = {
  id: string
  name: string
  type: string
  zone: string
  status: NodeStatus
  ips?: { ip: string; primary: boolean }[]
}

export type LinkEvidence = { source: string; text: string; detail?: string; observedAt: string }

export type LinkDetail = {
  id: string
  evidence: LinkEvidence[]
  conflict: boolean
  first_seen_at: string | null
  last_seen_at: string | null
  stale: boolean
}

export type LinkPatch = { confirmed?: boolean; locked?: boolean; hidden?: boolean; speed?: string }

export type NewLink = { a: string; b: string; a_port: string; b_port: string; speed: string }

export const graphKey = (group: GroupBy, hidden: boolean) =>
  ['topology', 'graph', group, hidden] as const
export const graphKeyRoot = ['topology', 'graph'] as const
export const layoutsKey = ['topology', 'layouts'] as const

export function fetchGraph(group: GroupBy, includeHidden: boolean): Promise<TopoGraph> {
  const query = new URLSearchParams({ group })
  if (includeHidden) query.set('include_hidden', 'true')
  return api.request<TopoGraph>(`/api/v1/topology/graph?${query.toString()}`)
}

export function fetchNeighbours(id: string, depth: number): Promise<NeighbourGraph> {
  return api.request<NeighbourGraph>(
    `/api/v1/topology/neighbours/${encodeURIComponent(id)}?depth=${depth}`,
  )
}

export function fetchPath(from: string, to: string): Promise<TopoPath & { message?: string }> {
  const query = new URLSearchParams({ from, to })
  return api.request(`/api/v1/topology/path?${query.toString()}`)
}

export async function fetchLayouts(): Promise<TopoLayout[]> {
  const body = await api.request<{ items: TopoLayout[] }>('/api/v1/topology/layouts')
  return body.items
}

const json = { 'Content-Type': 'application/json' }

export function saveLayout(
  name: string,
  positions: Record<string, TopoPosition>,
): Promise<TopoLayout> {
  return api.request<TopoLayout>('/api/v1/topology/layouts', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ name, positions }),
  })
}

export function deleteLayout(id: string): Promise<void> {
  return api.request<void>(`/api/v1/topology/layouts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function applyLayout(id: string): Promise<{ layout_id: string; updated_nodes: number }> {
  return api.request(`/api/v1/topology/layouts/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
  })
}

export function setNodePosition(id: string, position: TopoPosition): Promise<void> {
  return api.request<void>(`/api/v1/nodes/${encodeURIComponent(id)}/position`, {
    method: 'PUT',
    headers: json,
    body: JSON.stringify(position),
  })
}

export async function searchNodes(q: string): Promise<SearchHit[]> {
  const query = new URLSearchParams({ q, limit: '8' })
  const body = await api.request<{ items: SearchHit[] }>(`/api/v1/nodes?${query.toString()}`)
  return body.items
}

export function fetchNode(id: string): Promise<NodeDetail> {
  return api.request<NodeDetail>(`/api/v1/nodes/${encodeURIComponent(id)}`)
}

export function fetchLinkDetail(id: string): Promise<LinkDetail> {
  return api.request<LinkDetail>(`/api/v1/topology/links/${encodeURIComponent(id)}`)
}

export function createLink(link: NewLink): Promise<TopoLink> {
  return api.request<TopoLink>('/api/v1/links', {
    method: 'POST',
    headers: json,
    body: JSON.stringify(link),
  })
}

export function patchLink(id: string, patch: LinkPatch): Promise<TopoLink> {
  return api.request<TopoLink>(`/api/v1/links/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: json,
    body: JSON.stringify(patch),
  })
}

export function deleteLink(id: string): Promise<void> {
  return api.request<void>(`/api/v1/links/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export type NewPlaceholder = { name: string; zone: string; notes: string }

// A placeholder is an inventory device of type "other" that has no address yet; the notes travel with it.
export async function createPlaceholder(input: NewPlaceholder): Promise<TopoNode> {
  const created = await api.request<{ id: string; name: string; type: string; zone: string }>(
    '/api/v1/nodes',
    {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        name: input.name,
        type: 'other',
        zone: input.zone,
        notes: input.notes,
      }),
    },
  )
  return {
    id: created.id,
    name: created.name,
    type: created.type,
    zone: created.zone,
    status: 'unknown',
    flags: [],
    position: null,
    group: created.zone,
  }
}
