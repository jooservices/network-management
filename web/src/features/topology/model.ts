import type { Edge, Node } from '@xyflow/react'
import type { NodeStatus, TopoGraph, TopoLink, TopoNode, TopoPosition } from './api'
import { nodeTypes, type NodeType } from '@/ui/display/NodeTypeIcon'

export const NODE_W = 176
export const NODE_H = 52
export const GROUP_W = 220
export const GROUP_H = 84
export const GROUP_PAD = 28
export const GROUP_HEAD = 40
export const LOW_DETAIL_ZOOM = 0.5
// Above this many devices every group starts collapsed so the first paint stays fast.
export const COLLAPSE_ABOVE = 500

export const statusOrder: readonly NodeStatus[] = [
  'offline',
  'degraded',
  'unknown',
  'maintenance',
  'online',
]

export function worstStatus(statuses: Iterable<NodeStatus>): NodeStatus {
  let best = statusOrder.length - 1
  for (const status of statuses) {
    const rank = statusOrder.indexOf(status)
    if (rank >= 0 && rank < best) best = rank
  }
  return statusOrder[best] ?? 'online'
}

export function knownType(type: string): NodeType {
  return (nodeTypes as readonly string[]).includes(type) ? (type as NodeType) : 'other'
}

export function groupId(name: string): string {
  return `group:${name}`
}

export type LinkStyle = 'physical' | 'stale' | 'virtual' | 'manual' | 'down'

export function isLowConfidence(link: TopoLink): boolean {
  return !link.confirmed && link.confidence < 0.7
}

export function linkStyle(link: TopoLink): LinkStyle {
  if (link.down) return 'down'
  if (link.kind === 'hypervisor') return 'virtual'
  if (link.kind === 'manual') return 'manual'
  if (isLowConfidence(link) || link.kind === 'fdb') return 'stale'
  return 'physical'
}

export type DeviceData = {
  node: TopoNode
  dim: boolean
  onPath: boolean
  found: boolean
  linkFrom: boolean
  selected: boolean
  connectable: boolean
}

export type GroupData = {
  name: string
  members: number
  counts: Record<NodeStatus, number>
  worst: NodeStatus
  collapsed: boolean
  dim: boolean
}

export type LinkEdgeData = {
  link: TopoLink | null
  count: number
  dim: boolean
  onPath: boolean
  selected: boolean
  fromName: string
  toName: string
}

export type FlowNode = Node<DeviceData | GroupData>
export type FlowEdge = Edge<LinkEdgeData>

export type Highlight = { nodes: ReadonlySet<string>; links: ReadonlySet<string> }

export type FlowInput = {
  graph: TopoGraph
  positions: Readonly<Record<string, TopoPosition>>
  collapsed: ReadonlySet<string>
  highlight: Highlight | null
  selectedNode: string | null
  selectedLink: string | null
  foundId: string | null
  linkFrom: string | null
  grouped: boolean
  connectable: boolean
}

function emptyCounts(): Record<NodeStatus, number> {
  return { online: 0, degraded: 0, offline: 0, unknown: 0, maintenance: 0 }
}

export function groupNames(graph: TopoGraph): string[] {
  return [...new Set(graph.nodes.map((node) => node.group))].sort((left, right) =>
    left.localeCompare(right),
  )
}

export function initialCollapsed(graph: TopoGraph, grouped: boolean): Set<string> {
  return grouped && graph.nodes.length > COLLAPSE_ABOVE ? new Set(groupNames(graph)) : new Set()
}

function fallbackPosition(index: number): TopoPosition {
  return { x: (index % 8) * (NODE_W + 24), y: Math.floor(index / 8) * (NODE_H + 24) }
}

export function buildFlow(input: FlowInput): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const { graph, positions, collapsed, highlight } = input
  const hasHighlight = highlight !== null
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]))
  const byGroup = new Map<string, TopoNode[]>()
  graph.nodes.forEach((node) => {
    const list = byGroup.get(node.group)
    if (list) list.push(node)
    else byGroup.set(node.group, [node])
  })

  const flowNodes: FlowNode[] = []
  const owner = new Map<string, string>()
  let index = 0
  for (const [name, members] of byGroup) {
    const isCollapsed = input.grouped && collapsed.has(name)
    const points = members.map((node) => positions[node.id] ?? fallbackPosition(index++))
    if (input.grouped) {
      const counts = emptyCounts()
      members.forEach((node) => (counts[node.status] += 1))
      const minX = Math.min(...points.map((point) => point.x))
      const minY = Math.min(...points.map((point) => point.y))
      const maxX = Math.max(...points.map((point) => point.x)) + NODE_W
      const maxY = Math.max(...points.map((point) => point.y)) + NODE_H
      const dim = hasHighlight && !members.some((node) => highlight.nodes.has(node.id))
      const data: GroupData = {
        name,
        members: members.length,
        counts,
        worst: worstStatus(members.map((node) => node.status)),
        collapsed: isCollapsed,
        dim,
      }
      flowNodes.push(
        isCollapsed
          ? {
              id: groupId(name),
              type: 'zone',
              position: { x: minX, y: minY },
              data,
              draggable: false,
              selectable: false,
              focusable: false,
              initialWidth: GROUP_W,
              initialHeight: GROUP_H,
              style: { width: GROUP_W, height: GROUP_H },
            }
          : {
              id: groupId(name),
              type: 'zone',
              position: { x: minX - GROUP_PAD, y: minY - GROUP_HEAD },
              data,
              draggable: false,
              selectable: false,
              focusable: false,
              zIndex: -1,
              initialWidth: maxX - minX + GROUP_PAD * 2,
              initialHeight: maxY - minY + GROUP_HEAD + GROUP_PAD,
              style: {
                width: maxX - minX + GROUP_PAD * 2,
                height: maxY - minY + GROUP_HEAD + GROUP_PAD,
              },
            },
      )
    }
    if (isCollapsed) {
      members.forEach((node) => owner.set(node.id, groupId(name)))
      continue
    }
    members.forEach((node, i) => {
      owner.set(node.id, node.id)
      const point = points[i] ?? fallbackPosition(i)
      flowNodes.push({
        id: node.id,
        type: 'device',
        position: point,
        initialWidth: NODE_W,
        initialHeight: NODE_H,
        style: { width: NODE_W, height: NODE_H },
        selected: input.selectedNode === node.id,
        ariaLabel: `${node.name}, ${node.type}, ${node.status}`,
        data: {
          node,
          dim: hasHighlight && !highlight.nodes.has(node.id),
          onPath: hasHighlight && highlight.nodes.has(node.id),
          found: input.foundId === node.id,
          linkFrom: input.linkFrom === node.id,
          selected: input.selectedNode === node.id,
          connectable: input.connectable,
        },
      })
    })
  }

  const flowEdges: FlowEdge[] = []
  const aggregated = new Map<string, FlowEdge>()
  for (const link of graph.links) {
    const source = owner.get(link.a)
    const target = owner.get(link.b)
    if (!source || !target || source === target) continue
    const onPath = hasHighlight && highlight.links.has(link.id)
    const common = {
      dim: hasHighlight && !onPath,
      onPath,
      fromName: names.get(link.a) ?? '',
      toName: names.get(link.b) ?? '',
    }
    if (source === link.a && target === link.b) {
      flowEdges.push({
        id: link.id,
        source,
        target,
        type: 'link',
        focusable: true,
        selectable: false,
        ariaLabel: `${common.fromName} ${link.a_port} to ${common.toName} ${link.b_port}`,
        data: { link, count: 1, selected: input.selectedLink === link.id, ...common },
      })
      continue
    }
    const key = `${source}|${target}`
    const existing = aggregated.get(key)
    if (existing?.data) {
      existing.data = {
        ...existing.data,
        count: existing.data.count + 1,
        dim: existing.data.dim && common.dim,
        onPath: existing.data.onPath || onPath,
      }
    } else {
      aggregated.set(key, {
        id: `agg:${key}`,
        source,
        target,
        type: 'link',
        focusable: false,
        selectable: false,
        data: { link: null, count: 1, selected: false, ...common },
      })
    }
  }
  flowEdges.push(...aggregated.values())
  // Tab follows reading order of the layout: top to bottom, then left to right.
  flowNodes.sort((left, right) =>
    left.type === 'zone' || right.type === 'zone'
      ? left.type === 'zone' && right.type !== 'zone'
        ? -1
        : right.type === 'zone' && left.type !== 'zone'
          ? 1
          : 0
      : left.position.y - right.position.y || left.position.x - right.position.x,
  )
  return { nodes: flowNodes, edges: flowEdges }
}

/** Fallback used when a web worker is unavailable (tests, very old browsers): groups in rows, devices in a grid. */
export function gridLayout(
  nodes: readonly { id: string; group: string }[],
): Record<string, TopoPosition> {
  const groups = new Map<string, string[]>()
  nodes.forEach((node) => {
    const list = groups.get(node.group)
    if (list) list.push(node.id)
    else groups.set(node.group, [node.id])
  })
  const out: Record<string, TopoPosition> = {}
  let offsetX = 0
  let offsetY = 0
  let rowHeight = 0
  const rowWidth = 4200
  for (const ids of groups.values()) {
    const columns = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(ids.length))))
    const rows = Math.ceil(ids.length / columns)
    const width = columns * (NODE_W + 24) + GROUP_PAD * 2
    const height = rows * (NODE_H + 24) + GROUP_HEAD + GROUP_PAD
    if (offsetX > 0 && offsetX + width > rowWidth) {
      offsetX = 0
      offsetY += rowHeight + 60
      rowHeight = 0
    }
    ids.forEach((id, i) => {
      out[id] = {
        x: offsetX + GROUP_PAD + (i % columns) * (NODE_W + 24),
        y: offsetY + GROUP_HEAD + Math.floor(i / columns) * (NODE_H + 24),
      }
    })
    offsetX += width + 60
    rowHeight = Math.max(rowHeight, height)
  }
  return out
}

/** Saved positions win; devices without one take the automatic layout. */
export function resolvePositions(
  graph: TopoGraph,
  overrides: Readonly<Record<string, TopoPosition>>,
  auto: Readonly<Record<string, TopoPosition>>,
): Record<string, TopoPosition> {
  const out: Record<string, TopoPosition> = {}
  graph.nodes.forEach((node, i) => {
    out[node.id] = overrides[node.id] ?? node.position ?? auto[node.id] ?? fallbackPosition(i)
  })
  return out
}

export function patchNodeStatus(
  graph: TopoGraph | undefined,
  updates: ReadonlyMap<string, { status?: NodeStatus; flags?: string[] }>,
): TopoGraph | undefined {
  if (!graph || updates.size === 0) return graph
  let changed = false
  const nodes = graph.nodes.map((node) => {
    const update = updates.get(node.id)
    if (!update) return node
    const status = update.status ?? node.status
    const flags = update.flags ?? node.flags
    if (status === node.status && flags === node.flags) return node
    changed = true
    return { ...node, status, flags }
  })
  return changed ? { ...graph, nodes } : graph
}

/** Deterministic graph used by tests and the large-graph mock: ~25 devices per zone, a tree of links plus cross links. */
export function makeFixtureGraph(count: number): TopoGraph {
  const statuses: NodeStatus[] = ['online', 'online', 'online', 'online', 'degraded', 'offline']
  const types: NodeType[] = ['switch', 'server', 'workstation', 'ap', 'vm', 'nas']
  const nodes: TopoNode[] = []
  for (let i = 0; i < count; i += 1) {
    const zone = `Zone ${String(Math.floor(i / 25) + 1).padStart(2, '0')}`
    nodes.push({
      id: `n${String(i).padStart(5, '0')}`,
      name: `device-${String(i).padStart(4, '0')}`,
      type: i % 25 === 0 ? 'router' : (types[i % types.length] ?? 'other'),
      zone,
      status: i % 25 === 0 ? 'online' : (statuses[(i * 7) % statuses.length] ?? 'online'),
      flags: [],
      position: null,
      group: zone,
    })
  }
  const links: TopoLink[] = []
  nodes.forEach((node, i) => {
    if (i === 0) return
    const parent = i % 25 === 0 ? 0 : i - (i % 25)
    const kind = node.type === 'vm' ? 'hypervisor' : i % 11 === 0 ? 'fdb' : 'lldp'
    links.push({
      id: `l${String(i).padStart(5, '0')}`,
      a: nodes[parent]?.id ?? '',
      b: node.id,
      a_port: `Gi1/0/${(i % 48) + 1}`,
      b_port: 'eth0',
      kind,
      speed: kind === 'hypervisor' ? 'virtual' : '1 Gbps',
      confidence: kind === 'fdb' ? 0.55 : 0.98,
      down: node.status === 'offline',
      hidden: false,
      confirmed: kind === 'lldp',
      locked: i % 40 === 0,
    })
  })
  return { nodes, links }
}
