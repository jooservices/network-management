import { api } from '@/api/client'

const base = '/api/v1/discovery'

export type Methods = {
  icmp: boolean
  arp: boolean
  tcp: boolean
  snmp: boolean
  http: boolean
  ssh: boolean
}

export type Target = {
  id: string
  name: string
  zone: string
  zone_id: string
  cidrs: string[]
  excludes: string[]
  methods: Methods
  tcp_ports: number[]
  credential_profile_ids: string[]
  schedule_kind: 'interval' | 'cron' | string
  every_minutes?: number
  cron?: string
  enabled: boolean
  max_concurrent: number
  packets_per_second: number
  timeout_ms: number
  icmp_retries: number
  next_run_at: string | null
  version: number
}

export type TargetInput = Partial<Omit<Target, 'id' | 'zone_id' | 'next_run_at' | 'version'>>

export type Suggestion = { cidr: string; source: string; name?: string }

export type RunState = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'

export type Run = {
  id: string
  target_id?: string
  state: RunState
  trigger: string
  started_at: string | null
  finished_at: string | null
  duration_seconds?: number
  hosts_alive: number
  hosts_new: number
  hosts_updated: number
  hosts_queued: number
  hosts_unrecognised: number
  hosts_ignored: number
  hosts_errors: number
  warnings: string[]
  error?: string
  created_at: string
  // Optional live fields; the server may send them with progress events.
  phase?: string
  progress?: number
}

export type HostOutcome = {
  ip: string
  mac?: string
  outcome: 'created' | 'updated' | 'queued' | 'ignored' | 'failed'
  error_code?: string
  node_id?: string
  detail: Record<string, unknown>
}

export type Evidence = { source: string; weight: number; model?: string }

export type Candidate = {
  id: string
  ip: string
  mac?: string
  name_guess: string
  zone: string
  tab: 'unrecognised' | 'suggested' | 'conflicts' | 'ignored'
  vendor: string
  series: string
  model: string
  platform: string
  vendor_name: string
  series_name: string
  model_name: string
  platform_name: string
  category: string
  confidence: number
  firmware?: string
  serial?: string
  evidence: Evidence[] | null
  conflict_reason?: string
  match_node_id?: string
  first_seen_at: string
  last_seen_at: string
  run_id?: string
}

export type CandidateTab = Candidate['tab']
export type TabCounts = Record<CandidateTab, number>

export type ZoneRow = { id: string; name: string }
export type NodeRow = { id: string; name: string; type: string; zone: string; archived?: boolean }

export const keys = {
  targets: ['discovery', 'targets'] as const,
  suggestions: ['discovery', 'suggestions'] as const,
  runsOf: (targetId: string) => ['discovery', 'runs', 'of', targetId] as const,
  runs: ['discovery', 'runs'] as const,
  run: (id: string) => ['discovery', 'runs', 'one', id] as const,
  hosts: (id: string) => ['discovery', 'runs', 'hosts', id] as const,
  candidates: ['discovery', 'candidates'] as const,
  zones: ['zones'] as const,
}

type Items<T> = { items: T[] }

export const fetchTargets = () => api.request<Items<Target>>(`${base}/targets`).then((r) => r.items)
export const fetchSuggestions = () =>
  api.request<Items<Suggestion>>(`${base}/targets/suggestions`).then((r) => r.items)
export const fetchTargetRuns = (id: string) =>
  api.request<Items<Run>>(`${base}/targets/${id}/runs`).then((r) => r.items)
export const fetchRun = (id: string) => api.request<Run>(`${base}/runs/${id}`)
export const fetchHosts = (id: string) =>
  api.request<Items<HostOutcome>>(`${base}/runs/${id}/hosts`).then((r) => r.items)
export const fetchZones = () => api.request<Items<ZoneRow>>('/api/v1/zones').then((r) => r.items)
export const fetchNode = (id: string) => api.request<NodeRow>(`/api/v1/nodes/${id}`)
export const searchNodes = (q: string) =>
  api
    .request<Items<NodeRow>>(`/api/v1/nodes?q=${encodeURIComponent(q)}&limit=20`)
    .then((r) => r.items)

export function saveTarget(input: TargetInput, existing?: Target) {
  if (existing) {
    return api.request<Target>(`${base}/targets/${existing.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'If-Match': `"${existing.version}"` },
      body: JSON.stringify(input),
    })
  }
  return api.request<Target>(`${base}/targets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export const deleteTarget = (id: string) =>
  api.request<void>(`${base}/targets/${id}`, { method: 'DELETE' })
export const runTarget = (id: string) =>
  api.request<Run>(`${base}/targets/${id}/run`, { method: 'POST' })
export const cancelRun = (id: string) =>
  api.request<Run>(`${base}/runs/${id}/cancel`, { method: 'POST' })

export function fetchCandidates(tab: CandidateTab) {
  return api.request<{ items: Candidate[]; tab_counts: TabCounts }>(
    `${base}/candidates?tab=${tab}&limit=200`,
  )
}

const json = { 'Content-Type': 'application/json' }
export const acceptCandidate = (
  id: string,
  body: { name?: string; type?: string; zone?: string } = {},
) =>
  api.request<{ id: string; name: string }>(`${base}/candidates/${id}/accept`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify(body),
  })
export const mergeCandidate = (id: string, nodeId: string) =>
  api.request<{ id: string; name: string }>(`${base}/candidates/${id}/merge`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ node_id: nodeId }),
  })
export const ignoreCandidate = (id: string, by: 'ip' | 'mac') =>
  api.request<Candidate>(`${base}/candidates/${id}/ignore`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ by }),
  })
export const unignoreCandidate = (id: string) =>
  api.request<Candidate>(`${base}/candidates/${id}/unignore`, { method: 'POST' })
export const probeAddress = (ip: string, zone?: string) =>
  api.request<Candidate>(`${base}/probe`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify(zone ? { ip, zone } : { ip }),
  })

export function identityGuess(c: Candidate): string {
  return [c.vendor_name, c.series_name, c.model_name].filter(Boolean).join(' ')
}
