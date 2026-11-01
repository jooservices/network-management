import { http, HttpResponse } from 'msw'
import type { Connection, ConnectionInput, SyncRun } from './api'

const NOW = Date.parse('2026-11-02T08:00:00Z')
const iso = (m: number) => new Date(NOW + m * 60_000).toISOString()

function problem(status: number, code: string, title: string, detail: string, errors?: unknown[]) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code, ...(errors ? { errors } : {}) },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `req-${code}` },
    },
  )
}

function conn(
  partial: Partial<Connection> & Pick<Connection, 'id' | 'name' | 'type' | 'endpoint'>,
): Connection {
  return {
    credential_id: 'cred-1',
    tls_mode: 'verify',
    interval_minutes: 15,
    enabled: true,
    host_node_id: 'node-1',
    last_sync_at: iso(-30),
    last_status: 'ok',
    last_duration_ms: 2400,
    last_vm_count: 6,
    last_error: '',
    version: 1,
    created_at: iso(-9000),
    vms_missing: 0,
    ...partial,
  }
}

function initial() {
  return {
    seq: 1,
    items: [
      conn({
        id: 'conn-esxi',
        name: 'sim-vcsim',
        type: 'esxi',
        endpoint: 'https://10.99.10.3:443',
      }),
      conn({
        id: 'conn-truenas',
        name: 'sim-truenas',
        type: 'truenas',
        endpoint: 'https://10.99.1.7',
        last_status: 'failed',
        last_error: 'The credential was rejected',
        last_vm_count: 0,
      }),
      conn({
        id: 'conn-off',
        name: 'sim-vbox-01',
        type: 'virtualbox',
        endpoint: 'ssh://10.99.10.30',
        enabled: false,
        last_sync_at: null,
        last_status: 'never',
        last_vm_count: 0,
      }),
    ] as Connection[],
  }
}

let state = initial()
export function resetHypervisorMocks(): void {
  state = initial()
}

const history: SyncRun[] = [
  {
    started_at: iso(-30),
    finished_at: iso(-29),
    status: 'ok',
    vms_seen: 6,
    created: 1,
    updated: 2,
    missing: 0,
    error: '',
    trigger: 'schedule',
  },
  {
    started_at: iso(-45),
    finished_at: iso(-44),
    status: 'failed',
    vms_seen: 0,
    created: 0,
    updated: 0,
    missing: 0,
    error: 'login failed',
    trigger: 'manual',
  },
]

const base = '/api/v1/hypervisor/connections'
export const hypervisorHandlers = [
  http.get('/api/v1/vault/credentials', ({ request }) =>
    request.headers.get('x-nm-vault') === 'locked'
      ? problem(423, 'vault_locked', 'The vault is locked', 'Enter your authenticator code.')
      : HttpResponse.json({
          items: [
            { id: 'cred-1', label: 'vcsim root', kind: 'hypervisor-api', node_name: 'sim-vcsim' },
          ],
        }),
  ),
  http.get(base, ({ request }) => {
    const mode = request.headers.get('x-nm-hypervisor')
    if (mode === '500') return problem(500, 'internal_error', 'Server error', 'hidden detail')
    return HttpResponse.json({
      items: mode === 'empty' ? [] : state.items,
      types: ['esxi', 'synology', 'truenas', 'vcenter', 'virtualbox'],
    })
  }),
  http.post(`${base}/test`, async ({ request }) => {
    const body = (await request.json()) as ConnectionInput
    if (!body.endpoint || !body.type) {
      return problem(422, 'required', 'The request has invalid fields', 'Fix.', [
        { field: 'endpoint', code: 'required', message: 'Give the type and the address.' },
      ])
    }
    if (body.endpoint.includes('10.99.1.99')) {
      return problem(
        502,
        'connection_failed',
        'The connection test failed',
        'dial tcp 10.99.1.99:443: i/o timeout',
      )
    }
    return HttpResponse.json({
      version:
        body.type === 'virtualbox'
          ? 'VirtualBox 7.0'
          : body.type === 'truenas'
            ? 'TrueNAS 24.10'
            : 'VMware ESXi 8.0',
      host_name: 'sim-host',
      vm_count: 6,
      missing_permissions: body.type === 'truenas' ? ['reporting.read'] : [],
      ...(body.type === 'virtualbox'
        ? { fingerprint: 'SHA256:3k9Zq0mP1vYx8wQeR7sLd2HnT5uBcA4gJfXoI6yVhKs' }
        : {}),
    })
  }),
  http.post(base, async ({ request }) => {
    const body = (await request.json()) as ConnectionInput
    if (state.items.some((c) => c.name === body.name)) {
      return problem(409, 'connection_name_taken', 'That name is used', 'Choose another name.')
    }
    state.seq += 1
    const created = conn({
      id: `conn-new-${state.seq}`,
      name: body.name ?? 'new',
      type: body.type ?? 'esxi',
      endpoint: body.endpoint ?? '',
      last_sync_at: null,
      last_status: 'never',
      last_vm_count: 0,
      enabled: body.enabled ?? true,
    })
    state.items = [...state.items, created]
    return HttpResponse.json(created, { status: 201, headers: { ETag: '"1"' } })
  }),
  http.patch(`${base}/:id`, async ({ params, request }) => {
    const body = (await request.json()) as ConnectionInput
    const current = state.items.find((c) => c.id === params.id)
    if (!current) return problem(404, 'not_found', 'Not found', 'No such resource.')
    if (request.headers.get('If-Match') !== `"${current.version}"`) {
      return problem(412, 'version_conflict', 'Someone else changed this', 'Reload.')
    }
    const updated = { ...current, ...body, version: current.version + 1 } as Connection
    state.items = state.items.map((c) => (c.id === current.id ? updated : c))
    return HttpResponse.json(updated)
  }),
  http.delete(`${base}/:id`, ({ params, request }) => {
    const vms = new URL(request.url).searchParams.get('vms')
    if (!vms)
      return problem(422, 'required', 'The request has invalid fields', 'Fix.', [
        { field: 'vms', message: 'Say what happens to the VMs.' },
      ])
    state.items = state.items.filter((c) => c.id !== params.id)
    return new HttpResponse(null, { status: 204 })
  }),
  http.post(`${base}/:id/sync`, ({ params }) => {
    const current = state.items.find((c) => c.id === params.id)
    if (!current) return problem(404, 'not_found', 'Not found', 'No such resource.')
    if (!current.enabled)
      return problem(
        409,
        'connection_disabled',
        'The connection is switched off',
        'Enable it before syncing.',
      )
    state.items = state.items.map((c) =>
      c.id === current.id
        ? { ...c, last_sync_at: iso(0), last_status: 'ok', last_error: '', last_vm_count: 6 }
        : c,
    )
    return HttpResponse.json({
      status: 'ok',
      vms_seen: 6,
      created: 0,
      updated: 1,
      missing: 0,
      duration_ms: 1800,
    })
  }),
  http.get(`${base}/:id/syncs`, () => HttpResponse.json({ items: history })),
]
