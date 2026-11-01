import type { TopoGraph, TopoPosition } from '../api'
import { gridLayout } from '../model'
import type { LayoutPreset, LayoutRequest, LayoutResponse } from './protocol'

type Pending = {
  resolve: (positions: Record<string, TopoPosition>) => void
  fallback: () => Record<string, TopoPosition>
}

let worker: Worker | null = null
let sequence = 0
const pending = new Map<number, Pending>()

function failAll(): void {
  for (const entry of pending.values()) entry.resolve(entry.fallback())
  pending.clear()
  worker?.terminate()
  worker = null
}

function ensureWorker(): Worker | null {
  if (worker) return worker
  if (typeof Worker === 'undefined') return null
  try {
    const created = new Worker(new URL('./elk.worker.ts', import.meta.url), { type: 'module' })
    created.onmessage = (event: MessageEvent<LayoutResponse>) => {
      const entry = pending.get(event.data.id)
      if (!entry) return
      pending.delete(event.data.id)
      entry.resolve(event.data.positions ?? entry.fallback())
    }
    created.onerror = failAll
    worker = created
    return created
  } catch {
    return null
  }
}

/** ELK runs in a web worker; if it cannot start or fails, a plain grid keeps the map usable. */
export function computeLayout(
  graph: TopoGraph,
  preset: LayoutPreset,
): Promise<Record<string, TopoPosition>> {
  const nodes = graph.nodes.map((node) => ({ id: node.id, group: node.group }))
  const fallback = () => gridLayout(nodes)
  const active = ensureWorker()
  if (!active) return Promise.resolve(fallback())
  sequence += 1
  const id = sequence
  const request: LayoutRequest = {
    id,
    preset,
    nodes,
    edges: graph.links.map((link) => ({ id: link.id, a: link.a, b: link.b })),
  }
  return new Promise((resolve) => {
    pending.set(id, { resolve, fallback })
    active.postMessage(request)
  })
}
