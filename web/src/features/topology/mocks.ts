import { http, HttpResponse } from 'msw'
import { personaByName } from '@/mocks/personas'
import type {
  LinkDetail,
  NodeDetail,
  NodeStatus,
  TopoGraph,
  TopoLayout,
  TopoLink,
  TopoNode,
  TopoPath,
} from './api'
import { makeFixtureGraph } from './model'

// Mock backend for the topology screen. State lives in localStorage so a page reload keeps edits, like the real server.
// Headers: x-nm-persona (owner|operator|viewer), x-nm-topology (empty|500|large|2000).
const storeKey = 'nm-mock-topology'

type Store = {
  links: Record<string, Partial<TopoLink>>
  extraLinks: TopoLink[]
  deletedLinks: string[]
  positions: Record<string, { x: number; y: number }>
  layouts: TopoLayout[]
  extraNodes: TopoNode[]
}

const empty = (): Store => ({
  links: {},
  extraLinks: [],
  deletedLinks: [],
  positions: {},
  layouts: [],
  extraNodes: [],
})

function load(): Store {
  try {
    const raw = localStorage.getItem(storeKey)
    return raw ? { ...empty(), ...(JSON.parse(raw) as Store) } : empty()
  } catch {
    return empty()
  }
}

function save(store: Store): void {
  try {
    localStorage.setItem(storeKey, JSON.stringify(store))
  } catch {
    // The mock still answers from memory for the current request.
  }
}

const rows: [string, string, string, NodeStatus, string[]][] = [
  ['gw-core', 'router', 'Core', 'online', []],
  ['sw-core', 'switch', 'Core', 'online', []],
  ['ups-01', 'ups', 'Core', 'maintenance', []],
  ['sw-office', 'switch', 'Office', 'online', []],
  ['ap-office', 'ap', 'Office', 'online', []],
  ['pc-01', 'workstation', 'Office', 'online', []],
  ['pc-02', 'workstation', 'Office', 'unknown', []],
  ['printer-01', 'printer', 'Office', 'degraded', ['flapping']],
  ['esxi-01', 'hypervisor', 'Servers', 'online', []],
  ['vm-web', 'vm', 'Servers', 'online', []],
  ['vm-db', 'vm', 'Servers', 'degraded', []],
  ['nas-01', 'nas', 'Servers', 'offline', []],
  ['pi-jump', 'server', 'Servers', 'unknown', []],
]

export const sampleNodes: TopoNode[] = rows.map(([name, type, zone, status, flags], index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  name,
  type,
  zone,
  status,
  flags,
  position: null,
  group: zone,
}))

const idOf = (name: string) => sampleNodes.find((node) => node.name === name)?.id ?? name

function link(
  n: number,
  a: string,
  b: string,
  aPort: string,
  bPort: string,
  kind: string,
  extra: Partial<TopoLink> = {},
): TopoLink {
  return {
    id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    a: idOf(a),
    b: idOf(b),
    a_port: aPort,
    b_port: bPort,
    kind,
    speed: '1 Gbps',
    confidence: 0.98,
    down: false,
    hidden: false,
    confirmed: kind !== 'fdb',
    locked: false,
    ...extra,
  }
}

export const sampleLinks: TopoLink[] = [
  link(1, 'gw-core', 'sw-core', 'eth1', 'Gi1/0/1', 'lldp', { speed: '10 Gbps' }),
  link(2, 'sw-core', 'ups-01', 'Gi1/0/2', 'snmp0', 'lldp'),
  link(3, 'sw-core', 'sw-office', 'Gi1/0/24', 'Gi0/1', 'lldp', { locked: true }),
  link(4, 'sw-office', 'ap-office', 'Gi0/2', 'eth0', 'lldp'),
  link(5, 'sw-office', 'pc-01', 'Gi0/3', 'enp3s0', 'fdb', { confidence: 0.55 }),
  link(6, 'sw-office', 'pc-02', 'Gi0/4', 'eth0', 'fdb', { confidence: 0.6, conflict: true }),
  link(7, 'sw-office', 'printer-01', 'Gi0/5', 'eth0', 'manual', { speed: '100 Mbps' }),
  link(8, 'sw-core', 'esxi-01', 'Gi1/0/10', 'vmnic0', 'lldp', { speed: '10 Gbps' }),
  link(9, 'esxi-01', 'vm-web', 'vSwitch0', 'eth0', 'hypervisor', { speed: 'virtual' }),
  link(10, 'esxi-01', 'vm-db', 'vSwitch0', 'eth0', 'hypervisor', { speed: 'virtual' }),
  link(11, 'sw-core', 'nas-01', 'Gi1/0/12', 'eth0', 'lldp', { down: true }),
  link(12, 'sw-core', 'pi-jump', 'Gi1/0/14', 'eth0', 'fdb', { confidence: 0.5, hidden: true }),
]

function interfacesFor(name: string) {
  if (name === 'pi-jump') return []
  return [
    { id: `${name}-1`, name: 'eth0', mac: '02:00:00:00:00:01', speed: '1 Gbps', up: true },
    { id: `${name}-2`, name: 'eth1', mac: '02:00:00:00:00:02', speed: '1 Gbps', up: false },
  ]
}

function permissionsOf(request: Request): string[] {
  return personaByName(request.headers.get('x-nm-persona')).permissions
}

function problem(status: number, code: string, title: string, detail: string) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `topo-${status}` },
    },
  )
}

function denied(request: Request, permission: string) {
  return permissionsOf(request).includes(permission)
    ? null
    : problem(403, 'forbidden', 'Forbidden', 'Your role does not allow this.')
}

function baseGraph(request: Request): TopoGraph | 'error' {
  const mode = request.headers.get('x-nm-topology')
  if (mode === '500') return 'error'
  if (mode === 'empty') return { nodes: [], links: [] }
  if (mode === 'large') return makeFixtureGraph(500)
  if (mode === '2000') return makeFixtureGraph(2000)
  return { nodes: sampleNodes, links: sampleLinks }
}

function currentGraph(request: Request): TopoGraph | 'error' {
  const base = baseGraph(request)
  if (base === 'error') return base
  const store = load()
  const group = new URL(request.url).searchParams.get('group') ?? 'zone'
  const locations: Record<string, string> = { Core: 'Rack A', Office: 'Floor 2', Servers: 'Rack B' }
  const custom = request.headers.get('x-nm-topology') === null
  const nodes = [...base.nodes, ...(custom ? store.extraNodes : [])].map((node) => ({
    ...node,
    position: store.positions[node.id] ?? node.position,
    group: group === 'none' ? '' : group === 'location' ? (locations[node.zone] ?? '') : node.zone,
  }))
  const links = [...base.links, ...(custom ? store.extraLinks : [])]
    .filter((item) => !store.deletedLinks.includes(item.id))
    .map((item) => ({ ...item, ...store.links[item.id] }))
  return { nodes, links }
}

function shapeOf(request: Request) {
  const graph = currentGraph(request)
  if (graph === 'error') return graph
  const includeHidden = new URL(request.url).searchParams.get('include_hidden') === 'true'
  return { ...graph, links: graph.links.filter((item) => includeHidden || !item.hidden) }
}

function usable(graph: TopoGraph) {
  const adjacency = new Map<string, { to: string; link: TopoLink }[]>()
  for (const item of graph.links) {
    if (item.down || item.hidden) continue
    adjacency.set(item.a, [...(adjacency.get(item.a) ?? []), { to: item.b, link: item }])
    adjacency.set(item.b, [...(adjacency.get(item.b) ?? []), { to: item.a, link: item }])
  }
  return adjacency
}

function shortest(graph: TopoGraph, from: string, to: string): TopoPath {
  const adjacency = usable(graph)
  const previous = new Map<string, { from: string; link: string }>()
  const seen = new Set([from])
  const queue = [from]
  while (queue.length > 0) {
    const current = queue.shift() ?? ''
    if (current === to) break
    for (const edge of adjacency.get(current) ?? []) {
      if (seen.has(edge.to)) continue
      seen.add(edge.to)
      previous.set(edge.to, { from: current, link: edge.link.id })
      queue.push(edge.to)
    }
  }
  if (!seen.has(to)) return { nodes: [], links: [] }
  const nodes = [to]
  const links: string[] = []
  for (let at = to; at !== from;) {
    const step = previous.get(at)
    if (!step) break
    links.unshift(step.link)
    nodes.unshift(step.from)
    at = step.from
  }
  return { nodes, links }
}

function detailOf(request: Request, id: string): NodeDetail | null {
  const graph = currentGraph(request)
  if (graph === 'error') return null
  const node = graph.nodes.find((item) => item.id === id)
  if (!node) return null
  return {
    id: node.id,
    name: node.name,
    type: node.type,
    zone: node.zone,
    vendor: 'Example',
    model: 'Model 1',
    status: node.status,
    flags: node.flags,
    ips: [{ ip: `192.0.2.${(graph.nodes.indexOf(node) % 200) + 10}`, primary: true }],
    interfaces: interfacesFor(node.name),
    last_seen_at: '2026-11-01T09:30:00Z',
  }
}

export const topologyHandlers = [
  http.get('/api/v1/topology/graph', ({ request }) => {
    const refused = denied(request, 'node.read')
    if (refused) return refused
    const graph = shapeOf(request)
    if (graph === 'error') {
      return problem(500, 'internal_error', 'Server error', 'graph failure detail stays hidden')
    }
    return HttpResponse.json(graph)
  }),
  http.get('/api/v1/topology/neighbours/:id', ({ request, params }) => {
    const graph = shapeOf(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const root = String(params.id)
    if (!graph.nodes.some((node) => node.id === root)) {
      return problem(404, 'not_found', 'Not found', 'No such device.')
    }
    const depth = Number(new URL(request.url).searchParams.get('depth'))
    if (!(depth >= 1 && depth <= 3)) {
      return problem(422, 'field_invalid', 'Invalid depth', 'Depth must be between 1 and 3.')
    }
    const adjacency = usable(graph)
    const distance = new Map([[root, 0]])
    let frontier = [root]
    for (let step = 1; step <= depth; step += 1) {
      const next: string[] = []
      for (const id of frontier) {
        for (const edge of adjacency.get(id) ?? []) {
          if (distance.has(edge.to)) continue
          distance.set(edge.to, step)
          next.push(edge.to)
        }
      }
      frontier = next
    }
    return HttpResponse.json({
      root,
      depth,
      nodes: graph.nodes.filter((node) => distance.has(node.id)),
      links: graph.links.filter((item) => distance.has(item.a) && distance.has(item.b)),
    })
  }),
  http.get('/api/v1/topology/path', ({ request }) => {
    const graph = shapeOf(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const query = new URL(request.url).searchParams
    const from = query.get('from') ?? ''
    const to = query.get('to') ?? ''
    if (!graph.nodes.some((n) => n.id === from) || !graph.nodes.some((n) => n.id === to)) {
      return problem(404, 'not_found', 'Not found', 'No such device.')
    }
    return HttpResponse.json(shortest(graph, from, to))
  }),
  http.get('/api/v1/topology/layouts', ({ request }) => {
    const refused = denied(request, 'node.read')
    if (refused) return refused
    return HttpResponse.json({ items: load().layouts })
  }),
  http.post('/api/v1/topology/layouts', async ({ request }) => {
    const body = (await request.json()) as { name: string; positions: TopoLayout['positions'] }
    const store = load()
    if (!body.name?.trim()) {
      return problem(422, 'field_required', 'Invalid layout', 'Enter a name.')
    }
    if (store.layouts.some((item) => item.name.toLowerCase() === body.name.trim().toLowerCase())) {
      return problem(409, 'layout_name_taken', 'Conflict', 'Name already used.')
    }
    const layout: TopoLayout = {
      id: `20000000-0000-4000-8000-${String(store.layouts.length + 1).padStart(12, '0')}`,
      name: body.name.trim(),
      positions: body.positions,
      created_by: 'user-1',
      created_at: '2026-11-01T10:00:00Z',
    }
    save({ ...store, layouts: [layout, ...store.layouts] })
    return HttpResponse.json(layout, { status: 201 })
  }),
  http.delete('/api/v1/topology/layouts/:id', ({ params }) => {
    const store = load()
    if (!store.layouts.some((item) => item.id === params.id)) {
      return problem(404, 'not_found', 'Not found', 'No such layout.')
    }
    save({ ...store, layouts: store.layouts.filter((item) => item.id !== params.id) })
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/topology/layouts/:id/apply', ({ request, params }) => {
    const refused = denied(request, 'node.write')
    if (refused) return refused
    const store = load()
    const layout = store.layouts.find((item) => item.id === params.id)
    if (!layout) return problem(404, 'not_found', 'Not found', 'No such layout.')
    save({ ...store, positions: { ...store.positions, ...layout.positions } })
    return HttpResponse.json({
      layout_id: layout.id,
      updated_nodes: Object.keys(layout.positions).length,
    })
  }),
  http.put('/api/v1/nodes/:id/position', async ({ request, params }) => {
    const refused = denied(request, 'node.write')
    if (refused) return refused
    const body = (await request.json()) as { x: number; y: number }
    const store = load()
    save({ ...store, positions: { ...store.positions, [String(params.id)]: body } })
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/nodes', ({ request }) => {
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase()
    if (q === 'boom') return problem(500, 'internal_error', 'Server error', 'hidden')
    const items = graph.nodes
      .map((node) => detailOf(request, node.id))
      .filter((node): node is NodeDetail => node !== null)
      .filter(
        (node) =>
          !q || node.name.toLowerCase().includes(q) || node.ips.some((ip) => ip.ip.includes(q)),
      )
      .slice(0, 8)
    return HttpResponse.json({ items, total: items.length, next_cursor: '' })
  }),
  http.get('/api/v1/nodes/:id', ({ request, params }) => {
    const detail = detailOf(request, String(params.id))
    if (!detail) return problem(404, 'not_found', 'Not found', 'No such device.')
    return HttpResponse.json(detail)
  }),
  http.post('/api/v1/links', async ({ request }) => {
    const refused = denied(request, 'link.write')
    if (refused) return refused
    const body = (await request.json()) as {
      a: string
      b: string
      a_port: string
      b_port: string
      speed: string
    }
    if (body.a === body.b) {
      return problem(422, 'link_self', 'Invalid link', 'A device cannot be linked to itself.')
    }
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    if (
      graph.links.some(
        (item) =>
          ((item.a === body.a && item.b === body.b) || (item.a === body.b && item.b === body.a)) &&
          item.a_port === body.a_port &&
          item.b_port === body.b_port,
      )
    ) {
      return problem(
        409,
        'link_exists',
        'This link already exists',
        'These two ports are already linked.',
      )
    }
    const store = load()
    const created: TopoLink = {
      id: `10000000-0000-4000-8000-${String(100 + store.extraLinks.length).padStart(12, '0')}`,
      ...body,
      kind: 'manual',
      confidence: 1,
      down: false,
      hidden: false,
      confirmed: true,
      locked: false,
    }
    save({ ...store, extraLinks: [...store.extraLinks, created] })
    return HttpResponse.json(created, { status: 201 })
  }),
  http.patch('/api/v1/links/:id', async ({ request, params }) => {
    const refused = denied(request, 'link.write')
    if (refused) return refused
    const patch = (await request.json()) as Partial<TopoLink>
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const existing = graph.links.find((item) => item.id === params.id)
    if (!existing) return problem(404, 'not_found', 'Not found', 'No such link.')
    if (patch.hidden && existing.locked && patch.locked !== false) {
      return problem(409, 'link_locked', 'The link is locked', 'Unlock it before hiding it.')
    }
    const store = load()
    const next: Partial<TopoLink> = { ...store.links[existing.id], ...patch }
    if (patch.confirmed) next.confidence = 1
    save({ ...store, links: { ...store.links, [existing.id]: next } })
    return HttpResponse.json({ ...existing, ...next })
  }),
  // Not in the Go server yet: the screen needs it for "Delete" on manual links.
  http.delete('/api/v1/links/:id', ({ request, params }) => {
    const refused = denied(request, 'link.write')
    if (refused) return refused
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const existing = graph.links.find((item) => item.id === params.id)
    if (!existing) return problem(404, 'not_found', 'Not found', 'No such link.')
    if (existing.kind !== 'manual') {
      return problem(409, 'link_not_manual', 'Not a manual link', 'Hide this link instead.')
    }
    const store = load()
    save({ ...store, deletedLinks: [...store.deletedLinks, existing.id] })
    return new HttpResponse(null, { status: 204 })
  }),
  // Not in the Go server yet (JOONETM-497 BE).
  http.get('/api/v1/topology/links/:id', ({ request, params }) => {
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    const existing = graph.links.find((item) => item.id === params.id)
    if (!existing) return problem(404, 'link_not_found', 'Not found', 'No such link.')
    const detail: LinkDetail = {
      id: existing.id,
      conflict: existing.conflict === true,
      stale: existing.kind === 'fdb',
      first_seen_at: '2026-10-20T08:00:00Z',
      last_seen_at: '2026-11-01T09:00:00Z',
      evidence:
        existing.kind === 'manual'
          ? [{ source: 'manual', text: 'Added by a person', observedAt: '2026-10-21T08:00:00Z' }]
          : existing.kind === 'fdb'
            ? [
                {
                  source: 'fdb',
                  text: `MAC aa:bb:cc:00:11:22 on port ${existing.a_port}`,
                  observedAt: '2026-11-01T09:00:00Z',
                },
              ]
            : [
                {
                  source: 'lldp',
                  text: `LLDP from switch port ${existing.a_port}`,
                  observedAt: '2026-11-01T09:00:00Z',
                },
              ],
    }
    return HttpResponse.json(detail)
  }),
  // A placeholder is an ordinary inventory device of type "other".
  http.post('/api/v1/nodes', async ({ request }) => {
    const refused = denied(request, 'link.write')
    if (refused) return refused
    const body = (await request.json()) as { name: string; zone: string; notes: string }
    const graph = currentGraph(request)
    if (graph === 'error') return problem(500, 'internal_error', 'Server error', 'hidden')
    if (
      graph.nodes.some(
        (n) => n.name.toLowerCase() === body.name.toLowerCase() && n.zone === body.zone,
      )
    ) {
      return problem(409, 'node_name_taken', 'Name in use', 'Choose another name.')
    }
    const store = load()
    const node: TopoNode = {
      id: `00000000-0000-4000-9000-${String(store.extraNodes.length + 1).padStart(12, '0')}`,
      name: body.name,
      type: 'other',
      zone: body.zone,
      status: 'unknown',
      flags: [],
      position: null,
      group: body.zone,
    }
    save({ ...store, extraNodes: [...store.extraNodes, node] })
    return HttpResponse.json(node, { status: 201 })
  }),
]
