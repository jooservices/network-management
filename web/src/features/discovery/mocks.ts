import { http, HttpResponse } from 'msw'
import type { Candidate, HostOutcome, NodeRow, Run, Suggestion, Target } from './api'

// MSW handlers shaped exactly like the Go handlers in internal/discovery. Endpoints the server does not have yet
// (candidate un-ignore, host snapshot) are mocked here and listed in the report.

const NOW = Date.parse('2026-11-02T08:00:00Z')
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * 60_000).toISOString()

function problem(status: number, code: string, title: string, detail: string, errors?: unknown[]) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code, ...(errors ? { errors } : {}) },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `req-${code}` },
    },
  )
}

const zones = ['Lab LAN', 'Workstations', 'Servers', 'Remote'].map((name, i) => ({
  id: `zone-${i + 1}`,
  name,
  color: '',
  description: '',
  node_count: 0,
}))

function target(partial: Partial<Target> & Pick<Target, 'id' | 'name' | 'cidrs'>): Target {
  return {
    zone: 'Lab LAN',
    zone_id: 'zone-1',
    excludes: [],
    methods: { icmp: true, arp: true, tcp: true, snmp: true, http: true, ssh: true },
    tcp_ports: [],
    credential_profile_ids: [],
    schedule_kind: 'interval',
    every_minutes: 360,
    enabled: true,
    max_concurrent: 64,
    packets_per_second: 200,
    timeout_ms: 2000,
    icmp_retries: 1,
    next_run_at: iso(190),
    version: 1,
    ...partial,
  }
}

function run(partial: Partial<Run> & Pick<Run, 'id' | 'target_id' | 'state'>): Run {
  return {
    trigger: 'schedule',
    started_at: iso(-190),
    finished_at: iso(-188),
    duration_seconds: 120,
    hosts_alive: 12,
    hosts_new: 2,
    hosts_updated: 8,
    hosts_queued: 1,
    hosts_unrecognised: 1,
    hosts_ignored: 0,
    hosts_errors: 1,
    warnings: [],
    created_at: iso(-190),
    ...partial,
  }
}

function candidate(partial: Partial<Candidate> & Pick<Candidate, 'id' | 'ip' | 'tab'>): Candidate {
  return {
    mac: undefined,
    name_guess: '',
    zone: 'Lab LAN',
    vendor: '',
    series: '',
    model: '',
    platform: '',
    vendor_name: '',
    series_name: '',
    model_name: '',
    platform_name: '',
    category: 'other',
    confidence: 0,
    evidence: [],
    first_seen_at: iso(-600),
    last_seen_at: iso(-190),
    ...partial,
  }
}

type State = {
  targets: Target[]
  suggestions: Suggestion[]
  runs: Run[]
  candidates: Candidate[]
  polls: Map<string, number>
  seq: number
}

function initial(): State {
  return {
    targets: [
      target({
        id: 'target-lab',
        name: 'Lab LAN',
        cidrs: ['10.99.1.0/24'],
        excludes: ['10.99.1.250'],
      }),
      target({
        id: 'target-servers',
        name: 'Server room',
        zone: 'Servers',
        zone_id: 'zone-3',
        cidrs: ['10.99.10.0/24'],
        enabled: false,
        schedule_kind: 'cron',
        cron: '0 2 * * *',
        every_minutes: undefined,
        next_run_at: null,
      }),
    ],
    suggestions: [{ cidr: '10.99.2.0/24', source: 'interface', name: 'eth1' }],
    runs: [
      run({ id: 'run-done', target_id: 'target-lab', state: 'succeeded' }),
      run({
        id: 'run-failed',
        target_id: 'target-lab',
        state: 'failed',
        trigger: 'user-1',
        created_at: iso(-1500),
        started_at: iso(-1500),
        finished_at: iso(-1499),
        duration_seconds: 45,
        hosts_alive: 3,
        hosts_errors: 3,
        warnings: ['SNMP is switched off on 2 hosts'],
      }),
    ],
    candidates: [
      candidate({
        id: 'cand-1',
        ip: '10.99.1.1',
        mac: '00:1d:aa:10:00:01',
        name_guess: 'sim-vigor3912s',
        vendor_name: 'DrayTek',
        series_name: 'Vigor',
        model_name: '3912S',
        category: 'router',
        confidence: 92,
        tab: 'suggested',
        evidence: [
          { source: 'snmp.sysDescr', weight: 60, model: '3912S' },
          { source: 'http.title', weight: 32 },
        ],
      }),
      candidate({
        id: 'cand-2',
        ip: '10.99.1.44',
        mac: '3c:22:fb:00:00:44',
        tab: 'unrecognised',
        confidence: 20,
      }),
      candidate({
        id: 'cand-3',
        ip: '10.99.1.45',
        tab: 'unrecognised',
        confidence: 35,
        name_guess: 'host-45',
      }),
      candidate({
        id: 'cand-4',
        ip: '10.99.1.60',
        mac: '3c:22:fb:00:00:60',
        tab: 'conflicts',
        confidence: 70,
        vendor_name: 'Synology',
        model_name: 'DS923+',
        conflict_reason: 'Looks like two different models',
      }),
      candidate({
        id: 'cand-5',
        ip: '10.99.1.200',
        mac: 'aa:bb:cc:00:02:00',
        tab: 'ignored',
        confidence: 10,
      }),
    ],
    polls: new Map(),
    seq: 1,
  }
}

let state = initial()
export function resetDiscoveryMocks(): void {
  state = initial()
}

const nodes: NodeRow[] = [
  { id: 'node-1', name: 'sim-vigor3912s', type: 'router', zone: 'Lab LAN' },
  { id: 'node-2', name: 'sim-nas-01', type: 'nas', zone: 'Servers' },
  { id: 'node-3', name: 'sim-printer', type: 'printer', zone: 'Workstations' },
]

const hosts: Record<string, HostOutcome[]> = {
  'run-done': [
    {
      ip: '10.99.1.1',
      mac: '00:1d:aa:10:00:01',
      outcome: 'updated',
      node_id: 'node-1',
      detail: {
        methods: ['icmp', 'snmp'],
        confidence: 92,
        model: '3912S',
        rtt_ms: 2,
        snmp_profile: 'snmp-lab',
      },
    },
    {
      ip: '10.99.1.20',
      outcome: 'created',
      node_id: 'node-2',
      detail: { methods: ['icmp', 'tcp'], confidence: 88 },
    },
    {
      ip: '10.99.1.44',
      outcome: 'queued',
      detail: { methods: ['arp'], confidence: 20, tab: 'unrecognised' },
    },
    {
      ip: '10.99.1.77',
      outcome: 'failed',
      error_code: 'snmp_timeout',
      detail: { methods: ['icmp'], icmp_error: 'icmp_unprivileged' },
    },
  ],
  'run-failed': [
    { ip: '10.99.1.31', outcome: 'failed', error_code: 'snmp_auth', detail: { methods: ['icmp'] } },
    { ip: '10.99.1.32', outcome: 'failed', error_code: 'no_profile_in_scope', detail: {} },
    { ip: '10.99.1.33', outcome: 'failed', error_code: 'mystery_code', detail: {} },
  ],
}

function failure(request: Request): Response | null {
  return request.headers.get('x-nm-discovery') === '500'
    ? problem(500, 'internal_error', 'Server error', 'hidden detail')
    : null
}

function advance(r: Run): Run {
  if (r.state !== 'running') return r
  const polls = (state.polls.get(r.id) ?? 0) + 1
  state.polls.set(r.id, polls)
  const progress = Math.min(100, polls * 25)
  const phases = ['sweep', 'snmp', 'identify', 'fingerprint', 'merge']
  const updated: Run = {
    ...r,
    progress,
    phase: phases[Math.min(4, Math.floor(progress / 21))],
    hosts_alive: polls * 3,
    hosts_new: polls,
    hosts_errors: polls > 2 ? 1 : 0,
  }
  if (polls >= 4) {
    updated.state = 'succeeded'
    updated.progress = 100
    updated.finished_at = iso(1)
    updated.duration_seconds = 8
    hosts[r.id] = hosts['run-done'] ?? []
  }
  state.runs = state.runs.map((x) => (x.id === r.id ? updated : x))
  return updated
}

function counts() {
  const c = { unrecognised: 0, suggested: 0, conflicts: 0, ignored: 0 }
  for (const x of state.candidates) c[x.tab] += 1
  return c
}

const base = '/api/v1/discovery'
export const discoveryHandlers = [
  http.get('/api/v1/zones', () => HttpResponse.json({ items: zones })),
  http.get('/api/v1/vault/profiles', () =>
    HttpResponse.json({ items: [{ id: 'profile-1', name: 'snmp-lab', kind: 'snmp-v2c' }] }),
  ),
  http.get('/api/v1/nodes', ({ request }) => {
    const params = new URL(request.url).searchParams
    // The merge dialog asks for 20 devices; other features (the map search) ask differently and are answered by their own mocks.
    if (params.get('limit') !== '20') return undefined
    const q = (params.get('q') ?? '').toLowerCase()
    return HttpResponse.json({
      items: nodes.filter((n) => n.name.includes(q)),
      total: nodes.length,
    })
  }),
  http.get(
    `${base}/targets/suggestions`,
    ({ request }) => failure(request) ?? HttpResponse.json({ items: state.suggestions }),
  ),
  http.get(`${base}/targets`, ({ request }) => {
    const wanted = request.headers.get('x-nm-discovery')
    if (wanted === '500') return problem(500, 'internal_error', 'Server error', 'hidden detail')
    return HttpResponse.json({ items: wanted === 'empty' ? [] : state.targets })
  }),
  http.post(`${base}/targets`, async ({ request }) => {
    const body = (await request.json()) as Partial<Target>
    if (state.targets.some((t) => t.name === body.name)) {
      return problem(
        409,
        'target_name_taken',
        'That name is taken',
        'A scan target with this name already exists.',
      )
    }
    if ((body.cidrs ?? []).some((c) => !/^\d+\.\d+\.\d+\.\d+\/\d+$/.test(c))) {
      return problem(422, 'cidr_invalid', 'The request has invalid fields', 'Fix the fields.', [
        {
          field: 'cidrs',
          code: 'cidr_invalid',
          message: 'That is not a network such as 10.0.0.0/24.',
        },
      ])
    }
    state.seq += 1
    const created = target({
      id: `target-new-${state.seq}`,
      name: body.name ?? 'New',
      cidrs: body.cidrs ?? [],
      ...body,
    } as Target)
    state.targets.push(created)
    state.suggestions = state.suggestions.filter((s) => !(body.cidrs ?? []).includes(s.cidr))
    return HttpResponse.json(created, { status: 201, headers: { ETag: '"1"' } })
  }),
  http.patch(`${base}/targets/:id`, async ({ params, request }) => {
    const body = (await request.json()) as Partial<Target>
    const current = state.targets.find((t) => t.id === params.id)
    if (!current) return problem(404, 'not_found', 'Not found', 'No such resource.')
    if (request.headers.get('If-Match') !== `"${current.version}"`) {
      return problem(412, 'version_conflict', 'Someone else changed this', 'Reload.')
    }
    const updated = { ...current, ...body, version: current.version + 1 }
    state.targets = state.targets.map((t) => (t.id === current.id ? updated : t))
    return HttpResponse.json(updated)
  }),
  http.delete(`${base}/targets/:id`, ({ params }) => {
    state.targets = state.targets.filter((t) => t.id !== params.id)
    return new HttpResponse(null, { status: 204 })
  }),
  http.post(`${base}/targets/:id/run`, ({ params, request }) => {
    const running = state.runs.find((r) => r.target_id === params.id && r.state === 'running')
    if (running || request.headers.get('x-nm-discovery') === 'busy') {
      return problem(
        409,
        'run_in_progress',
        'A scan is already running',
        'This target already has a scan running.',
      )
    }
    state.seq += 1
    const started = run({
      id: `run-live-${state.seq}`,
      target_id: String(params.id),
      state: 'running',
      trigger: 'user-1',
      started_at: iso(0),
      finished_at: null,
      duration_seconds: undefined,
      hosts_alive: 0,
      hosts_new: 0,
      hosts_updated: 0,
      hosts_queued: 0,
      hosts_unrecognised: 0,
      hosts_errors: 0,
      created_at: iso(0),
    })
    state.runs = [started, ...state.runs]
    return HttpResponse.json(started, { status: 202 })
  }),
  http.get(
    `${base}/targets/:id/runs`,
    ({ params, request }) =>
      failure(request) ??
      HttpResponse.json({
        items: state.runs
          .filter((r) => r.target_id === params.id)
          .map((r) => (r.state === 'running' ? r : r))
          .sort((a, b) => b.created_at.localeCompare(a.created_at)),
      }),
  ),
  http.get(`${base}/runs/:id/hosts`, ({ params }) => {
    if (!state.runs.some((r) => r.id === params.id))
      return problem(404, 'not_found', 'Not found', 'No such resource.')
    return HttpResponse.json({ items: hosts[String(params.id)] ?? [] })
  }),
  http.get(`${base}/runs/:id/hosts/:ip/snapshot`, ({ params }) => {
    if (params.id !== 'run-done' || params.ip !== '10.99.1.1')
      return problem(404, 'not_found', 'Not found', 'No such resource.')
    return HttpResponse.json({ ip: params.ip, snmp: { sysDescr: 'Vigor 3912S' } })
  }),
  http.post(`${base}/runs/:id/cancel`, ({ params }) => {
    const current = state.runs.find((r) => r.id === params.id)
    if (!current) return problem(404, 'not_found', 'Not found', 'No such resource.')
    if (current.state !== 'running') {
      return problem(
        409,
        'run_not_running',
        'The scan is not running',
        'Only a running scan can be cancelled.',
      )
    }
    const cancelled: Run = {
      ...current,
      state: 'cancelled',
      finished_at: iso(1),
      duration_seconds: 3,
    }
    state.runs = state.runs.map((r) => (r.id === current.id ? cancelled : r))
    return HttpResponse.json(cancelled)
  }),
  http.get(`${base}/runs/:id`, ({ params, request }) => {
    const failed = failure(request)
    if (failed) return failed
    const current = state.runs.find((r) => r.id === params.id)
    if (!current) return problem(404, 'not_found', 'Not found', 'No such resource.')
    return HttpResponse.json(advance(current))
  }),
  http.get(`${base}/candidates`, ({ request }) => {
    const failed = failure(request)
    if (failed) return failed
    const tab = new URL(request.url).searchParams.get('tab')
    const empty = request.headers.get('x-nm-discovery') === 'empty'
    return HttpResponse.json({
      items: empty ? [] : state.candidates.filter((c) => !tab || c.tab === tab),
      tab_counts: empty ? { unrecognised: 0, suggested: 0, conflicts: 0, ignored: 0 } : counts(),
    })
  }),
  http.post(`${base}/candidates/:id/accept`, async ({ params, request }) => {
    const found = state.candidates.find((c) => c.id === params.id)
    if (!found) return problem(404, 'not_found', 'Not found', 'No such resource.')
    if (found.tab === 'ignored') {
      return problem(409, 'candidate_ignored', 'This host is ignored', 'Stop ignoring it first.')
    }
    const body = (await request.json().catch(() => ({}))) as { name?: string }
    state.candidates = state.candidates.filter((c) => c.id !== found.id)
    return HttpResponse.json(
      { id: `node-${found.id}`, name: body.name || found.name_guess || found.ip },
      { status: 201 },
    )
  }),
  http.post(`${base}/candidates/:id/merge`, async ({ params, request }) => {
    const body = (await request.json()) as { node_id: string }
    const found = state.candidates.find((c) => c.id === params.id)
    const node = nodes.find((n) => n.id === body.node_id)
    if (!found || !node)
      return problem(422, 'unknown', 'The request has invalid fields', 'Fix.', [
        { field: 'node_id', message: 'No such device.' },
      ])
    state.candidates = state.candidates.filter((c) => c.id !== found.id)
    return HttpResponse.json({ id: node.id, name: node.name })
  }),
  http.post(`${base}/candidates/:id/ignore`, ({ params }) => {
    const found = state.candidates.find((c) => c.id === params.id)
    if (!found) return problem(404, 'not_found', 'Not found', 'No such resource.')
    const ignored = { ...found, tab: 'ignored' as const }
    state.candidates = state.candidates.map((c) => (c.id === found.id ? ignored : c))
    return HttpResponse.json(ignored)
  }),
  http.post(`${base}/candidates/:id/unignore`, ({ params }) => {
    const found = state.candidates.find((c) => c.id === params.id)
    if (!found) return problem(404, 'not_found', 'Not found', 'No such resource.')
    const back = { ...found, tab: 'unrecognised' as const }
    state.candidates = state.candidates.map((c) => (c.id === found.id ? back : c))
    return HttpResponse.json(back)
  }),
  http.post(`${base}/probe`, async ({ request }) => {
    const { ip } = (await request.json()) as { ip: string }
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
      return problem(422, 'invalid', 'The request has invalid fields', 'Fix.', [
        { field: 'ip', code: 'invalid', message: 'Enter an IPv4 address.' },
      ])
    }
    if (ip === '10.99.9.9') {
      return problem(
        422,
        'host_unreachable',
        'Nothing answered at that address',
        'Check the address.',
      )
    }
    const existing = state.candidates.find((c) => c.ip === ip)
    if (existing) return HttpResponse.json(existing)
    state.seq += 1
    const created = candidate({
      id: `cand-probe-${state.seq}`,
      ip,
      tab: 'suggested',
      mac: '00:1d:aa:10:09:09',
      vendor_name: 'DrayTek',
      series_name: 'Vigor',
      model_name: '3912S',
      category: 'router',
      confidence: 94,
      name_guess: 'sim-vigor3912s',
    })
    state.candidates = [created, ...state.candidates]
    return HttpResponse.json(created)
  }),
]
