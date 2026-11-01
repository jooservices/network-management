import { http, HttpResponse } from 'msw'
import type {
  CredentialHealth,
  CredentialInput,
  CredentialKind,
  CredentialMetadata,
  CredentialProfile,
  ProfileInput,
  VaultFilters,
  VaultNode,
} from '@/features/vault/api'

export const vaultSampleNow = Date.parse('2026-11-01T09:30:00.000Z')
const sampleNow = vaultSampleNow
const day = 86_400_000

function credential(
  id: string,
  nodeId: string,
  nodeName: string,
  zoneId: string,
  service: string,
  label: string,
  kind: CredentialKind,
  username: string,
  ageDays: number,
  health: CredentialHealth[],
  lastReveal: { by: string; at: string } | null = null,
): CredentialMetadata {
  return {
    id,
    node_id: nodeId,
    node_name: nodeName,
    zone_id: zoneId,
    service,
    label,
    kind,
    username,
    version: 2,
    age_days: ageDays,
    updated_at: new Date(sampleNow - ageDays * day).toISOString(),
    rotation_overdue: ageDays > 90,
    last_revealed_by: lastReveal?.by ?? null,
    last_revealed_at: lastReveal?.at ?? null,
    health,
  }
}

const initialCredentials: CredentialMetadata[] = [
  credential('c1', 'n1', 'Vigor router', 'Lab LAN', 'SSH', 'Admin SSH', 'ssh', 'admin', 130, [
    'weak',
    'expired',
  ]),
  credential('c2', 'n1', 'Vigor router', 'Lab LAN', 'Web UI', 'Web admin', 'web', 'admin', 130, [
    'reused',
    'expired',
  ]),
  credential('c3', 'n2', 'Core switch', 'Lab LAN', 'SSH', 'Switch SSH', 'ssh', 'admin', 40, [
    'weak',
  ]),
  credential(
    'c4',
    'n2',
    'Core switch',
    'Lab LAN',
    'SNMP',
    'SNMPv3 monitor',
    'snmp-v3',
    'nm-monitor',
    12,
    [],
    { by: 'Sam Okafor', at: '2026-10-30T12:00:00.000Z' },
  ),
  credential('c5', 'n4', 'NAS', 'Workstations', 'Web UI', 'DSM admin', 'web', 'admin', 95, [
    'expired',
  ]),
  credential(
    'c6',
    'n10',
    'ESXi host',
    'Servers',
    'Hypervisor API',
    'ESXi root',
    'api',
    'root',
    210,
    ['expired'],
  ),
  credential('c7', 'n13', 'Linux server', 'Servers', 'SSH', 'Linux SSH', 'ssh', 'ops', 33, [
    'weak',
  ]),
  credential('c8', 'n5', 'TrueNAS', 'Servers', 'API', 'TrueNAS API key', 'api', 'api', 77, [
    'reused',
  ]),
]

const initialProfiles: CredentialProfile[] = [
  {
    id: 'p1',
    name: 'snmp-v3-readonly',
    protocol: 'snmp-v3',
    scope_summary: 'All zones',
    priority: 1,
    enabled: true,
    last_success_at: '2026-11-01T08:25:00.000Z',
    success_count: 86,
    pinned_nodes: ['Core switch'],
    failing: false,
    username: 'nm-monitor',
    auth_protocol: 'SHA-256',
    privacy_protocol: 'AES-128',
    scope: { subnets: [], zones: [], tags: [] },
  },
  {
    id: 'p2',
    name: 'snmp-v2c-public',
    protocol: 'snmp-v2c',
    scope_summary: 'Workstations',
    priority: 1,
    enabled: true,
    last_success_at: '2026-10-31T16:10:00.000Z',
    success_count: 21,
    pinned_nodes: [],
    failing: true,
    username: 'community',
    auth_protocol: '—',
    privacy_protocol: '—',
    scope: { subnets: [], zones: ['Workstations'], tags: [] },
  },
  {
    id: 'p3',
    name: 'ssh-ops',
    protocol: 'ssh',
    scope_summary: 'Servers',
    priority: 1,
    enabled: true,
    last_success_at: null,
    success_count: 0,
    pinned_nodes: ['Linux server'],
    failing: false,
    username: 'ops',
    auth_protocol: 'Key',
    privacy_protocol: '—',
    scope: { subnets: [], zones: ['Servers'], tags: [] },
  },
  {
    id: 'p5',
    name: 'ssh-breakglass',
    protocol: 'ssh',
    scope_summary: 'Servers',
    priority: 2,
    enabled: false,
    last_success_at: null,
    success_count: 0,
    pinned_nodes: [],
    failing: false,
    username: 'breakglass',
    auth_protocol: 'Key',
    privacy_protocol: '—',
    scope: { subnets: [], zones: ['Servers'], tags: [] },
  },
  {
    id: 'p4',
    name: 'esxi-api',
    protocol: 'hypervisor-api',
    scope_summary: 'Servers',
    priority: 1,
    enabled: true,
    last_success_at: '2026-10-28T06:30:00.000Z',
    success_count: 8,
    pinned_nodes: ['ESXi host'],
    failing: false,
    username: 'root',
    auth_protocol: 'Password',
    privacy_protocol: '—',
    scope: { subnets: [], zones: ['Servers'], tags: [] },
  },
]

export const vaultMockState = {
  unlocked: false,
  keyMissing: false,
  credentials: initialCredentials.map((item) => ({ ...item, health: [...item.health] })),
  profiles: initialProfiles.map((item) => ({ ...item, scope: { ...item.scope } })),
}

export function resetVaultMockState(): void {
  vaultMockState.unlocked = false
  vaultMockState.keyMissing = false
  vaultMockState.credentials = initialCredentials.map((item) => ({
    ...item,
    health: [...item.health],
  }))
  vaultMockState.profiles = initialProfiles.map((item) => ({
    ...item,
    pinned_nodes: [...item.pinned_nodes],
    scope: { ...item.scope },
  }))
}

const nodes: VaultNode[] = [
  { id: 'n1', name: 'Vigor router', zone_id: 'Lab LAN', services: ['SSH', 'Web UI'] },
  { id: 'n2', name: 'Core switch', zone_id: 'Lab LAN', services: ['SSH', 'SNMP'] },
  { id: 'n4', name: 'NAS', zone_id: 'Workstations', services: ['Web UI', 'SSH'] },
  { id: 'n5', name: 'TrueNAS', zone_id: 'Servers', services: ['API', 'SSH'] },
  { id: 'n10', name: 'ESXi host', zone_id: 'Servers', services: ['Hypervisor API'] },
  { id: 'n13', name: 'Linux server', zone_id: 'Servers', services: ['SSH', 'SNMP'] },
]

function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return HttpResponse.json(
    { type: 'about:blank', status, title, detail, code, ...extra },
    { status, headers: { 'content-type': 'application/problem+json', ...headers } },
  )
}

function bodyOf<T>(request: Request): Promise<T> {
  return request.json().then((body) => body as T)
}

function withCurrentVersion(item: CredentialMetadata): CredentialMetadata {
  return { ...item, health: [...item.health] }
}

function applyFilters(items: CredentialMetadata[], filters: VaultFilters): CredentialMetadata[] {
  return items.filter((item) => {
    if (filters.kind && item.kind !== filters.kind) return false
    if (filters.zoneId && item.zone_id !== filters.zoneId) return false
    if (filters.nodeId && item.node_id !== filters.nodeId) return false
    if (filters.health && !item.health.includes(filters.health as CredentialHealth)) return false
    return true
  })
}

function parseInput(body: CredentialInput, nodeId: string): CredentialMetadata {
  const node = nodes.find((item) => item.id === nodeId) ?? nodes[0]!
  return {
    id: `c${Date.now().toString(36)}`,
    node_id: nodeId,
    node_name: node.name,
    zone_id: node.zone_id,
    service: body.service ?? '',
    label: body.label,
    kind: body.kind,
    username: body.username,
    version: 1,
    age_days: 0,
    updated_at: new Date(sampleNow).toISOString(),
    rotation_overdue: false,
    last_revealed_by: null,
    last_revealed_at: null,
    health: [],
  }
}

function profileSummary(input: ProfileInput): string {
  const selected = [...input.scope.subnets, ...input.scope.zones, ...input.scope.tags]
  return selected.length > 0 ? selected.join(', ') : 'All zones'
}

export const vaultHandlers = [
  http.get('/api/v1/nodes', () =>
    HttpResponse.json({ items: nodes, total: nodes.length, next_cursor: null }),
  ),
  http.get('/api/v1/nodes/:nodeId', ({ params }) => {
    const node = nodes.find((item) => item.id === String(params.nodeId))
    return node
      ? HttpResponse.json(node)
      : problem(404, 'not_found', 'Not found', 'That device could not be found.')
  }),
  http.get('/api/v1/nodes/:nodeId/credentials', ({ params, request }) => {
    if (request.headers.get('x-nm-vault-mode') === 'missing-key') {
      return problem(503, 'vault_locked', 'Vault unavailable', 'The vault key is unavailable.', {
        vaultLocked: true,
      })
    }
    return HttpResponse.json(
      vaultMockState.credentials
        .filter((item) => item.node_id === String(params.nodeId))
        .map(withCurrentVersion),
    )
  }),
  http.post('/api/v1/nodes/:nodeId/credentials', async ({ params, request }) => {
    const body = await bodyOf<CredentialInput>(request)
    const item = parseInput(body, String(params.nodeId))
    vaultMockState.credentials.unshift(item)
    return HttpResponse.json(item, { status: 201 })
  }),
  http.patch('/api/v1/credentials/:id', async ({ params, request }) => {
    const item = vaultMockState.credentials.find((entry) => entry.id === String(params.id))
    if (!item) return problem(404, 'not_found', 'Not found', 'That credential could not be found.')
    const body = await bodyOf<Partial<CredentialInput>>(request)
    Object.assign(item, {
      label: body.label ?? item.label,
      username: body.username ?? item.username,
    })
    return HttpResponse.json(withCurrentVersion(item))
  }),
  http.post('/api/v1/credentials/:id/rotate', async ({ params, request }) => {
    const item = vaultMockState.credentials.find((entry) => entry.id === String(params.id))
    if (!item) return problem(404, 'not_found', 'Not found', 'That credential could not be found.')
    await request.json().catch(() => ({}))
    item.version += 1
    item.age_days = 0
    item.updated_at = new Date(sampleNow).toISOString()
    item.rotation_overdue = false
    item.health = item.health.filter((health) => health !== 'expired')
    return HttpResponse.json(withCurrentVersion(item))
  }),
  http.delete('/api/v1/credentials/:id', ({ params }) => {
    if (String(params.id) === 'c4') {
      return problem(
        409,
        'credential_in_use',
        'Credential is in use',
        'This credential is used by an automation profile.',
        { profileName: 'snmp-v3-readonly' },
      )
    }
    vaultMockState.credentials = vaultMockState.credentials.filter(
      (item) => item.id !== String(params.id),
    )
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/credentials/:id/versions', ({ params }) => {
    if (!vaultMockState.credentials.some((item) => item.id === String(params.id))) {
      return problem(404, 'not_found', 'Not found', 'That credential could not be found.')
    }
    return HttpResponse.json([
      {
        version: 2,
        created_at: '2026-10-29T09:30:00.000Z',
        created_by: 'Viet Vu',
        note: 'Current version',
        current: true,
      },
      {
        version: 1,
        created_at: '2026-06-24T09:30:00.000Z',
        created_by: 'Viet Vu',
        note: 'Earlier version',
        current: false,
      },
    ])
  }),
  http.post('/api/v1/credentials/:id/restore', async ({ params, request }) => {
    const item = vaultMockState.credentials.find((entry) => entry.id === String(params.id))
    if (!item) return problem(404, 'not_found', 'Not found', 'That credential could not be found.')
    await request.json().catch(() => ({}))
    item.version += 1
    item.age_days = 0
    item.updated_at = new Date(sampleNow).toISOString()
    item.rotation_overdue = false
    return HttpResponse.json(withCurrentVersion(item))
  }),
  http.post('/api/v1/credentials/:id/reveal', async ({ params, request }) => {
    const mode = request.headers.get('x-nm-reveal-mode')
    if (mode === 'rate-limit') {
      return problem(
        429,
        'reveal_rate_limited',
        'Too many reveals',
        'Try again in a moment.',
        {},
        {
          'Retry-After': '120',
        },
      )
    }
    if (mode === 'totp-required') {
      return problem(
        403,
        'totp_required',
        'Set up two-factor authentication',
        'Two-factor authentication is required.',
      )
    }
    if (mode === 'forbidden') {
      return problem(
        403,
        'forbidden',
        'Not allowed',
        'You do not have access to reveal this secret.',
      )
    }
    if (mode === 'missing-key') {
      return problem(503, 'vault_locked', 'Vault unavailable', 'The vault key is unavailable.', {
        vaultLocked: true,
      })
    }
    const body = await bodyOf<{ reason?: string; authenticator_code?: string }>(request)
    if (!body.reason || body.reason.trim().length < 5) {
      return problem(
        422,
        'reason_required',
        'A reason is required',
        'Enter a reason with at least 5 characters.',
      )
    }
    if (!body.authenticator_code) {
      return problem(
        403,
        'step_up_required',
        'Confirm your identity',
        'Enter a code from your authenticator app.',
      )
    }
    if (body.authenticator_code !== '123456') {
      return problem(
        422,
        'totp_invalid',
        'The code is incorrect',
        'Enter a valid six-digit authenticator code.',
      )
    }
    const item = vaultMockState.credentials.find((entry) => entry.id === String(params.id))
    if (!item) return problem(404, 'not_found', 'Not found', 'That credential could not be found.')
    item.last_revealed_by = 'Viet Vu'
    item.last_revealed_at = new Date(sampleNow).toISOString()
    const random =
      globalThis.crypto?.randomUUID?.() ??
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    return HttpResponse.json({ secret: `sample-${random}`, hide_after_seconds: 30 })
  }),
  http.get('/api/v1/me/reveal-reasons', () =>
    HttpResponse.json(['Firmware check', 'Troubleshooting', 'Ticket review']),
  ),
  http.get('/api/v1/vault/status', ({ request }) => {
    if (request.headers.get('x-nm-vault-mode') === 'missing-key' || vaultMockState.keyMissing) {
      return problem(503, 'vault_locked', 'Vault unavailable', 'The vault key is unavailable.', {
        vaultLocked: true,
      })
    }
    return HttpResponse.json({ unlocked: vaultMockState.unlocked })
  }),
  http.post('/api/v1/vault/unlock', async ({ request }) => {
    const body = await bodyOf<{ code?: string }>(request)
    if (body.code !== '123456') {
      return problem(
        422,
        'totp_invalid',
        'The code is incorrect',
        'Enter a valid six-digit authenticator code.',
      )
    }
    vaultMockState.unlocked = true
    return HttpResponse.json({ unlocked: true })
  }),
  http.post('/api/v1/vault/lock', () => {
    vaultMockState.unlocked = false
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/vault/credentials', ({ request }) => {
    if (request.headers.get('x-nm-vault-mode') === 'missing-key' || vaultMockState.keyMissing) {
      return problem(503, 'vault_locked', 'Vault unavailable', 'The vault key is unavailable.', {
        vaultLocked: true,
      })
    }
    if (!vaultMockState.unlocked) {
      return problem(423, 'vault_locked', 'Vault is locked', 'Unlock the vault to see credentials.')
    }
    const search = new URL(request.url).searchParams
    const filters: VaultFilters = {
      kind: search.get('kind') ?? undefined,
      zoneId: search.get('zoneId') ?? undefined,
      nodeId: search.get('nodeId') ?? undefined,
      health: search.get('health') ?? undefined,
    }
    return HttpResponse.json(
      applyFilters(vaultMockState.credentials, filters).map(withCurrentVersion),
    )
  }),
  http.get('/api/v1/vault/profiles', () => HttpResponse.json(vaultMockState.profiles)),
  http.post('/api/v1/vault/profiles', async ({ request }) => {
    const input = await bodyOf<ProfileInput>(request)
    const profile: CredentialProfile = {
      id: `p${Date.now().toString(36)}`,
      name: input.name,
      protocol: input.protocol,
      scope_summary: profileSummary(input),
      priority: 1,
      enabled: input.enabled,
      last_success_at: null,
      success_count: 0,
      pinned_nodes: [],
      failing: false,
      username: input.username,
      auth_protocol: input.auth_protocol,
      privacy_protocol: input.privacy_protocol,
      scope: input.scope,
    }
    vaultMockState.profiles.push(profile)
    return HttpResponse.json(profile, { status: 201 })
  }),
  http.patch('/api/v1/vault/profiles/:id', async ({ params, request }) => {
    const profile = vaultMockState.profiles.find((item) => item.id === String(params.id))
    if (!profile) return problem(404, 'not_found', 'Not found', 'That profile could not be found.')
    const input = await bodyOf<Partial<ProfileInput>>(request)
    Object.assign(profile, input.name ? { name: input.name } : {})
    if (input.scope) {
      profile.scope = input.scope
      profile.scope_summary = profileSummary({ ...input, scope: input.scope } as ProfileInput)
    }
    if (input.enabled !== undefined) profile.enabled = input.enabled
    if (input.username !== undefined) profile.username = input.username
    if (input.auth_protocol !== undefined) profile.auth_protocol = input.auth_protocol
    if (input.privacy_protocol !== undefined) profile.privacy_protocol = input.privacy_protocol
    return HttpResponse.json(profile)
  }),
  http.post('/api/v1/vault/profiles/reorder', async ({ request }) => {
    const body = await bodyOf<{ ids: string[] }>(request)
    const priorities = new Map<string, number>()
    for (const id of body.ids) {
      const profile = vaultMockState.profiles.find((item) => item.id === id)
      if (!profile) continue
      const next = (priorities.get(profile.protocol) ?? 0) + 1
      priorities.set(profile.protocol, next)
      profile.priority = next
    }
    return HttpResponse.json(vaultMockState.profiles)
  }),
  http.delete('/api/v1/vault/profiles/:id', ({ params }) => {
    vaultMockState.profiles = vaultMockState.profiles.filter(
      (item) => item.id !== String(params.id),
    )
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/credential-profiles/:id/test', ({ params }) => {
    const profile = vaultMockState.profiles.find((item) => item.id === String(params.id))
    if (!profile) return problem(404, 'not_found', 'Not found', 'That profile could not be found.')
    if (profile.failing) {
      return HttpResponse.json({
        result: 'failed',
        reason: 'Authentication failed',
        duration_ms: 120,
      })
    }
    return HttpResponse.json({ result: 'passed', banner: 'Linux server ready', duration_ms: 120 })
  }),
]
