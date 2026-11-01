/// <reference lib="webworker" />
import ELK, { type ElkNode } from 'elkjs/lib/elk.bundled.js'
import type { LayoutRequest, LayoutResponse } from './protocol'

const elk = new ELK()
const NODE_W = 176
const NODE_H = 52
const PAD = 28
const HEAD = 40

async function layoutGroup(
  request: LayoutRequest,
  ids: string[],
  edges: { id: string; a: string; b: string }[],
): Promise<ElkNode> {
  const layered = request.preset === 'layered'
  return elk.layout({
    id: 'group',
    layoutOptions: layered
      ? {
          'elk.algorithm': 'layered',
          'elk.direction': 'DOWN',
          'elk.spacing.nodeNode': '28',
          'elk.layered.spacing.nodeNodeBetweenLayers': '56',
        }
      : { 'elk.algorithm': 'force', 'elk.spacing.nodeNode': '48', 'elk.force.iterations': '120' },
    children: ids.map((id) => ({ id, width: NODE_W, height: NODE_H })),
    edges: edges.map((edge) => ({ id: edge.id, sources: [edge.a], targets: [edge.b] })),
  })
}

// Two phases keep zones from interleaving: lay out each group on its own, then pack the group boxes.
async function compute(request: LayoutRequest): Promise<Record<string, { x: number; y: number }>> {
  const groups = new Map<string, string[]>()
  const groupOf = new Map<string, string>()
  request.nodes.forEach((node) => {
    groupOf.set(node.id, node.group)
    const list = groups.get(node.group)
    if (list) list.push(node.id)
    else groups.set(node.group, [node.id])
  })
  const inner = new Map<string, ElkNode>()
  for (const [name, ids] of groups) {
    const edges = request.edges.filter(
      (edge) => groupOf.get(edge.a) === name && groupOf.get(edge.b) === name,
    )
    inner.set(name, await layoutGroup(request, ids, edges))
  }
  const packed = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'rectpacking',
      'elk.aspectRatio': '1.8',
      'elk.spacing.nodeNode': '60',
    },
    children: [...inner].map(([name, graph]) => ({
      id: name,
      width: (graph.width ?? NODE_W) + PAD * 2,
      height: (graph.height ?? NODE_H) + HEAD + PAD,
    })),
  })
  const out: Record<string, { x: number; y: number }> = {}
  for (const box of packed.children ?? []) {
    const graph = inner.get(box.id)
    for (const child of graph?.children ?? []) {
      out[child.id] = {
        x: (box.x ?? 0) + PAD + (child.x ?? 0),
        y: (box.y ?? 0) + HEAD + (child.y ?? 0),
      }
    }
  }
  return out
}

self.onmessage = (event: MessageEvent<LayoutRequest>) => {
  const request = event.data
  compute(request).then(
    (positions) => {
      const response: LayoutResponse = { id: request.id, positions }
      self.postMessage(response)
    },
    (error: unknown) => {
      const response: LayoutResponse = { id: request.id, error: String(error) }
      self.postMessage(response)
    },
  )
}
