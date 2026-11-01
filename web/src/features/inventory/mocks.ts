import { http, HttpResponse } from 'msw'
import type {
  CatalogModelIdentity,
  InventoryFilters,
  InventoryNode,
  NodeStatus,
  NodeTypeDefinition,
  SavedView,
} from './api'
import { resetInventoryFixtures } from './fixtures'

let nodes = resetInventoryFixtures()
let views: SavedView[] = [
  {
    id: 'view-lab',
    name: 'Lab core',
    filters: { zone: 'Lab LAN', tag: 'core' },
    is_default: false,
  },
]
let nextViewId = 1
let nextNodeId = 1

const quickViews: Array<{ id: string; label: string; status: NodeStatus; available: boolean }> = [
  { id: 'online', label: 'Online', status: 'online', available: true },
  { id: 'degraded', label: 'Degraded', status: 'degraded', available: true },
  { id: 'offline', label: 'Offline', status: 'offline', available: true },
  { id: 'unknown', label: 'Unknown', status: 'unknown', available: false },
  { id: 'maintenance', label: 'Maintenance', status: 'maintenance', available: true },
]

const nodeTypes: NodeTypeDefinition[] = [
  {
    id: 'router',
    label: 'Router / firewall',
    fields: [
      { id: 'firmware', label: 'Firmware', type: 'text' },
      {
        id: 'routingProtocol',
        label: 'Routing protocol',
        type: 'select',
        options: ['BGP', 'OSPF', 'Static'],
      },
    ],
  },
  {
    id: 'hypervisor',
    label: 'Hypervisor host',
    fields: [
      { id: 'managementVersion', label: 'Management version', type: 'text' },
      { id: 'cluster', label: 'Cluster', type: 'text' },
    ],
  },
  {
    id: 'nas',
    label: 'NAS / storage',
    fields: [{ id: 'pool', label: 'Storage pool', type: 'text' }],
  },
  {
    id: 'server',
    label: 'Server',
    fields: [{ id: 'operatingSystem', label: 'Operating system', type: 'text' }],
  },
]

const catalogModels: CatalogModelIdentity[] = [
  {
    id: 'draytek-vigor-3912s',
    vendor: 'DrayTek',
    model: 'Vigor 3912S',
    platform: 'Router firmware 4.4.2',
    source: 'pack',
    updatedAt: '2026-10-25T09:00:00.000Z',
  },
  {
    id: 'synology-ds925-plus',
    vendor: 'Synology',
    model: 'DiskStation DS925+',
    platform: 'DSM 7.2',
    source: 'pack',
    updatedAt: '2026-10-25T09:00:00.000Z',
  },
  {
    id: 'vmware-esxi-8',
    vendor: 'VMware',
    model: 'ESXi 8.0',
    platform: 'VMware ESXi',
    source: 'pack',
    updatedAt: '2026-10-25T09:00:00.000Z',
  },
  {
    id: 'cambium-ex2028p',
    vendor: 'Cambium',
    model: 'cnMatrix EX2028-P',
    platform: 'cnMatrix',
    source: 'pack',
    updatedAt: '2026-10-25T09:00:00.000Z',
  },
]

const history: Record<
  string,
  Array<{ id: string; actor: string; action: string; detail: string; at: string }>
> = {}

function responseProblem(status: number, code: string, title: string, detail: string) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code },
    {
      status,
      headers: {
        'content-type': 'application/problem+json',
        'X-Request-ID': `inventory-${status}`,
      },
    },
  )
}

/** The server's request body (snake_case, services with proto, custom values) read into the shape the mock keeps. */
function readInput(body: Record<string, unknown>): Partial<InventoryNode> {
  const out: Partial<InventoryNode> = {}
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
    'ips',
  ] as const)
    if (body[key] !== undefined) (out as Record<string, unknown>)[key] = body[key]
  if (Array.isArray(body.ips)) out.primaryIp = (body.ips[0] as string | undefined) ?? null
  if (body.identity_locked !== undefined) out.identityLocked = body.identity_locked as boolean
  if (Array.isArray(body.services))
    out.services = (
      body.services as Array<{
        port: number
        proto: string
        name: string
        state: 'open' | 'closed'
      }>
    ).map((item) => ({
      port: item.port,
      protocol: item.proto,
      name: item.name,
      state: item.state,
    }))
  if (body.custom) out.customFields = body.custom as Record<string, string>
  if (Array.isArray(body.interfaces))
    out.mac = (body.interfaces as Array<{ mac: string }>)[0]?.mac ?? ''
  return out
}

function etag(node: InventoryNode): string {
  return `"${node.version}"`
}

function cloneNode(node: InventoryNode): InventoryNode {
  return {
    ...node,
    ips: [...node.ips],
    tags: [...node.tags],
    interfaces: [...node.interfaces],
    services: [...node.services],
    customFields: { ...node.customFields },
    fieldLocks: { ...node.fieldLocks },
    fieldProvenance: Object.fromEntries(
      Object.entries(node.fieldProvenance ?? {}).map(([key, value]) => [key, { ...value }]),
    ),
    suggestions: node.suggestions?.map((suggestion) => ({ ...suggestion })),
  }
}

function personaNodes(request: Request): InventoryNode[] {
  const persona = request.headers.get('x-nm-persona')
  if (persona === 'empty') return []
  if (persona === 'operator')
    return nodes.filter((node) => node.zone === 'Servers' || node.zone === 'Lab LAN')
  return nodes
}

function filteredNodes(request: Request): InventoryNode[] {
  const url = new URL(request.url)
  const params = url.searchParams
  const archived = params.get('archived') === 'true'
  const q = (params.get('q') ?? '').trim().toLocaleLowerCase()
  const filters: Partial<InventoryFilters> = Object.fromEntries(
    params.entries(),
  ) as Partial<InventoryFilters>
  const query = personaNodes(request).filter((node) => {
    const text = [
      node.name,
      node.ips.join(' '),
      node.mac,
      node.vendor,
      node.model,
      node.platform,
      node.zone,
      node.serial,
      node.tags.join(' '),
    ]
      .join(' ')
      .toLocaleLowerCase()
    return (
      node.archived === archived &&
      (!q || text.includes(q)) &&
      (!filters.zone || node.zone === filters.zone) &&
      (!filters.type || node.type === filters.type) &&
      (!filters.status || node.status === filters.status) &&
      (!filters.tag || node.tags.includes(filters.tag))
    )
  })
  const key = params.get('sort') ?? 'name'
  const direction = params.get('dir') === 'desc' ? -1 : 1
  return query.sort((left, right) => {
    const value = (node: InventoryNode): string =>
      key === 'status'
        ? node.status
        : key === 'type'
          ? node.type
          : key === 'zone'
            ? node.zone
            : key === 'ip'
              ? (node.primaryIp ?? '')
              : key === 'vendor'
                ? `${node.vendor} ${node.model}`
                : key === 'tags'
                  ? node.tags.join(' ')
                  : node.name
    return value(left).localeCompare(value(right)) * direction
  })
}

function readConflictSetting(): string | null {
  try {
    const value = localStorage.getItem('nm-mock-inventory-conflict')
    if (value) localStorage.removeItem('nm-mock-inventory-conflict')
    return value
  } catch {
    return null
  }
}

function saveHistory(node: InventoryNode, actor: string, action: string, detail: string): void {
  const rows = history[node.id] ?? []
  rows.unshift({
    id: `${node.id}-${rows.length + 1}`,
    actor,
    action,
    detail,
    at: new Date().toISOString(),
  })
  history[node.id] = rows
}

export function resetInventoryMocks(): void {
  nodes = resetInventoryFixtures()
  views = [
    {
      id: 'view-lab',
      name: 'Lab core',
      filters: { zone: 'Lab LAN', tag: 'core' },
      is_default: false,
    },
  ]
  nextViewId = 1
  nextNodeId = 1
  for (const key of Object.keys(history)) delete history[key]
}

export const inventoryHandlers = [
  http.get('/api/v1/nodes', ({ request }) => {
    const result = filteredNodes(request)
    const params = new URL(request.url).searchParams
    const limit = Math.min(100, Math.max(1, Number(params.get('limit') ?? 20)))
    const cursor = Math.max(0, Number(params.get('cursor') ?? 0))
    const items = result.slice(cursor, cursor + limit).map(cloneNode)
    const availableQuickViews = quickViews.map((item) => ({
      ...item,
      available:
        item.available &&
        personaNodes(request).some((node) => !node.archived && node.status === item.status),
    }))
    return HttpResponse.json({
      items,
      total: result.length,
      next_cursor: cursor + limit < result.length ? String(cursor + limit) : null,
      previous_cursor: cursor > 0 ? String(Math.max(0, cursor - limit)) : null,
      quick_views: availableQuickViews,
    })
  }),
  http.get('/api/v1/nodes/export.csv', ({ request }) => {
    const rows = filteredNodes(request)
    const selected = new URL(request.url).searchParams.get('columns')?.split(',') ?? [
      'name',
      'type',
      'zone',
      'status',
      'ip',
      'identity',
      'tags',
    ]
    const columns: Record<string, (node: InventoryNode) => string> = {
      name: (node) => node.name,
      type: (node) => node.type,
      zone: (node) => node.zone,
      status: (node) => node.status,
      ip: (node) => node.ips.join('; '),
      identity: (node) => `${node.vendor} ${node.model}`.trim(),
      tags: (node) => node.tags.join('; '),
    }
    const escape = (value: string) => `"${value.replaceAll('"', '""')}"`
    const csv = [
      selected.map((key) => escape(key)).join(','),
      ...rows.map((node) => selected.map((key) => escape(columns[key]?.(node) ?? '')).join(',')),
    ].join('\r\n')
    return new HttpResponse(csv, {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="inventory.csv"',
      },
    })
  }),
  http.get('/api/v1/links', () => HttpResponse.json({ items: [] })),
  http.get('/api/v1/zones', () =>
    HttpResponse.json({
      items: ['Lab LAN', 'Servers', 'Workstations', 'Remote', 'Unassigned'].map((name) => ({
        id: name,
        name,
        node_count: nodes.filter((node) => node.zone === name).length,
      })),
    }),
  ),
  http.get('/api/v1/nodes/:id', ({ params }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    return HttpResponse.json(cloneNode(node), { headers: { ETag: etag(node) } })
  }),
  http.get('/api/v1/nodes/:id/status', ({ params }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    return HttpResponse.json({
      node_id: node.id,
      state: node.status,
      flags: [],
      reason: node.status === 'online' ? '' : 'no_reply',
      reason_text: node.status === 'online' ? '' : 'No reply to ping',
      since: '2026-11-01T08:00:00Z',
      last_check_at: '2026-11-02T08:00:00Z',
      checks: [
        {
          kind: 'icmp',
          port: 0,
          critical: true,
          disabled: false,
          interval_seconds: null,
          last_ok: node.status === 'online',
          last_latency_ms: 1.4,
          last_at: '2026-11-02T08:00:00Z',
        },
        ...node.services.map((service) => ({
          kind: 'tcp',
          port: service.port,
          critical: false,
          disabled: false,
          interval_seconds: null,
          last_ok: service.state === 'open',
          last_latency_ms: null,
          last_at: null,
        })),
      ],
    })
  }),
  http.get('/api/v1/nodes/:id/history', ({ params, request }) => {
    if (['viewer', 'empty'].includes(request.headers.get('x-nm-persona') ?? ''))
      return responseProblem(
        403,
        'permission_denied',
        'Forbidden',
        'You do not have permission to read the change history.',
      )
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    return HttpResponse.json({
      items: history[node.id] ?? [
        {
          id: 'created',
          actor: 'Viet Vu',
          action: 'node.created',
          detail: 'Added to the sample lab inventory',
          at: '2026-10-30T10:00:00.000Z',
        },
      ],
    })
  }),
  http.post('/api/v1/nodes', async ({ request }) => {
    const body = readInput((await request.json()) as Record<string, unknown>)
    const name = body.name?.trim() ?? ''
    if (!name)
      return responseProblem(422, 'validation_failed', 'Invalid device', 'Enter a device name.')
    const duplicate = nodes.find(
      (node) => node.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    )
    if (duplicate)
      return responseProblem(
        409,
        'name_taken',
        'Name already in use',
        `A node named ${name} already exists in zone ${duplicate.zone}.`,
      )
    const id = `created-${nextNodeId++}`
    const node: InventoryNode = {
      id,
      name,
      type: body.type ?? 'other',
      zone: body.zone ?? 'Unassigned',
      status: 'unknown',
      ips: body.ips ?? (body.primaryIp ? [body.primaryIp] : []),
      primaryIp: body.primaryIp ?? body.ips?.[0] ?? null,
      vendor: body.vendor ?? '',
      model: body.model ?? '',
      platform: body.platform ?? '',
      tags: body.tags ?? [],
      archived: false,
      version: 1,
      lastSeen: new Date().toISOString(),
      lastDiscovery: null,
      identityLocked: body.identityLocked ?? false,
      identitySource: 'manual',
      mac: body.mac ?? '',
      serial: body.serial ?? '',
      notes: body.notes ?? '',
      services: body.services ?? [],
      interfaces: body.interfaces ?? [],
      customFields: body.customFields ?? {},
      catalogIdentityId: body.catalogIdentityId ?? null,
      fieldLocks: body.fieldLocks ?? {},
      fieldProvenance: body.fieldProvenance ?? {},
    }
    nodes.unshift(node)
    saveHistory(node, 'Viet Vu', 'node.created', 'Added to inventory')
    return HttpResponse.json(cloneNode(node), { status: 201, headers: { ETag: etag(node) } })
  }),
  http.patch('/api/v1/nodes/:id', async ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    const conflict = readConflictSetting()
    if (conflict === '412')
      return responseProblem(
        412,
        'version_conflict',
        'Changes conflict',
        'Someone else changed this node. Reload to see their changes.',
      )
    if (!request.headers.get('If-Match'))
      return responseProblem(
        428,
        'precondition_required',
        'Reload required',
        'Reload this node before saving changes.',
      )
    if (request.headers.get('If-Match') !== etag(node))
      return responseProblem(
        412,
        'version_conflict',
        'Changes conflict',
        'Someone else changed this node. Reload to see their changes.',
      )
    const body = readInput((await request.json()) as Record<string, unknown>)
    const name = body.name?.trim()
    if (
      name &&
      nodes.some(
        (candidate) =>
          candidate.id !== node.id &&
          candidate.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
      )
    )
      return responseProblem(
        409,
        'name_taken',
        'Name already in use',
        `A node named ${name} already exists in zone ${nodes.find((candidate) => candidate.name.toLocaleLowerCase() === name.toLocaleLowerCase())?.zone ?? 'this zone'}.`,
      )
    Object.assign(node, body, { version: node.version + 1 })
    saveHistory(node, 'Viet Vu', 'node.updated', 'Node details updated')
    return HttpResponse.json(cloneNode(node), { headers: { ETag: etag(node) } })
  }),
  http.post('/api/v1/nodes/:id/archive', ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    if (!request.headers.get('If-Match'))
      return responseProblem(
        428,
        'precondition_required',
        'Reload required',
        'Reload this node before saving changes.',
      )
    if (request.headers.get('If-Match') !== etag(node))
      return responseProblem(
        412,
        'version_conflict',
        'Changes conflict',
        'Someone else changed this node. Reload to see their changes.',
      )
    node.archived = true
    node.archivedAt = new Date().toISOString()
    node.archivedBy = 'Viet Vu'
    node.version += 1
    saveHistory(node, 'Viet Vu', 'node.archived', 'Node archived')
    return HttpResponse.json(cloneNode(node), { headers: { ETag: etag(node) } })
  }),
  http.post('/api/v1/nodes/:id/restore', ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    if (!request.headers.get('If-Match'))
      return responseProblem(
        428,
        'precondition_required',
        'Reload required',
        'Reload this node before saving changes.',
      )
    if (request.headers.get('If-Match') !== etag(node))
      return responseProblem(
        412,
        'version_conflict',
        'Changes conflict',
        'Someone else changed this node. Reload to see their changes.',
      )
    node.archived = false
    node.archivedAt = null
    node.archivedBy = null
    node.version += 1
    saveHistory(node, 'Viet Vu', 'node.restored', 'Node restored')
    return HttpResponse.json(cloneNode(node), { headers: { ETag: etag(node) } })
  }),
  http.post('/api/v1/nodes/:id/suggestions/:suggestionId', async ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    const suggestion = node.suggestions?.find((item) => item.id === params.suggestionId)
    if (!suggestion)
      return responseProblem(
        404,
        'suggestion_not_found',
        'Not found',
        'This suggestion is no longer available.',
      )
    const body = (await request.json()) as { decision: 'accept' | 'dismiss' }
    if (body.decision === 'accept') {
      node.customFields[suggestion.field] = suggestion.suggestedValue
      saveHistory(
        node,
        'Viet Vu',
        'node.suggestion.accepted',
        `${suggestion.field} updated from discovery`,
      )
    } else {
      saveHistory(
        node,
        'Viet Vu',
        'node.suggestion.dismissed',
        `${suggestion.field} suggestion dismissed`,
      )
    }
    node.suggestions = (node.suggestions ?? []).filter((item) => item.id !== suggestion.id)
    node.version += 1
    return HttpResponse.json(cloneNode(node), { headers: { ETag: etag(node) } })
  }),
  http.get('/api/v1/nodes/:id/delete-preview', ({ params }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    return HttpResponse.json({
      credentials: 0,
      interfaces: node.interfaces.length,
      services: node.services.length,
      history: (history[node.id] ?? []).length,
    })
  }),
  http.post('/api/v1/nodes/:id/purge', ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    if (!node.archived || (node.type !== 'vm' && node.type !== 'container'))
      return responseProblem(
        409,
        'purge_not_available',
        'Purge unavailable',
        'Only archived virtual machines and containers can be purged here.',
      )
    if (new URL(request.url).searchParams.get('confirm_name') !== node.name)
      return responseProblem(
        422,
        'confirmation_required',
        'Confirmation required',
        'Enter the device name to confirm permanent deletion.',
      )
    nodes = nodes.filter((item) => item.id !== node.id)
    return new HttpResponse(null, { status: 204 })
  }),
  http.delete('/api/v1/nodes/:id', ({ params, request }) => {
    const node = nodes.find((item) => item.id === params.id)
    if (!node)
      return responseProblem(404, 'node_not_found', 'Not found', 'This device could not be found.')
    if (new URL(request.url).searchParams.get('confirm_name') !== node.name)
      return responseProblem(
        422,
        'confirmation_required',
        'Confirmation required',
        'Enter the device name to confirm permanent deletion.',
      )
    nodes = nodes.filter((item) => item.id !== node.id)
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/catalog/models', ({ request }) => {
    const query = (new URL(request.url).searchParams.get('q') ?? '').toLocaleLowerCase()
    const items = catalogModels.filter((item) =>
      `${item.vendor} ${item.model} ${item.platform}`.toLocaleLowerCase().includes(query),
    )
    return HttpResponse.json({ items })
  }),
  http.get('/api/v1/node-types', () => HttpResponse.json({ items: nodeTypes })),
  http.get('/api/v1/views', () => HttpResponse.json({ items: views, quick_views: quickViews })),
  http.post('/api/v1/views', async ({ request }) => {
    const body = (await request.json()) as {
      name: string
      filters: Partial<InventoryFilters>
      is_default?: boolean
    }
    if (body.is_default) views = views.map((view) => ({ ...view, is_default: false }))
    const view: SavedView = {
      id: `view-${nextViewId++}`,
      name: body.name.trim(),
      filters: body.filters,
      is_default: Boolean(body.is_default),
    }
    views.push(view)
    return HttpResponse.json(view, { status: 201 })
  }),
  http.post('/api/v1/views/:id/default', ({ params }) => {
    if (!views.some((view) => view.id === params.id))
      return responseProblem(
        404,
        'view_not_found',
        'Not found',
        'This saved view could not be found.',
      )
    views = views.map((view) => ({ ...view, is_default: view.id === params.id }))
    return new HttpResponse(null, { status: 204 })
  }),
  http.delete('/api/v1/views/:id', ({ params }) => {
    views = views.filter((view) => view.id !== params.id)
    return new HttpResponse(null, { status: 204 })
  }),
]
