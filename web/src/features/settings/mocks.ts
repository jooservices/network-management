import { delay, http, HttpResponse } from 'msw'
import type { Job, Schedule, SettingItem, SettingValue, SystemInfo, VaultStatus } from './api'

// Mock of the settings, system, vault status and jobs endpoints. Shapes follow the Go handlers in
// internal/settings, internal/obs, internal/vault and internal/jobsapi.

const storeKey = 'nm-mock-settings'
const scheduleKey = 'nm-mock-schedules'
const failedKey = 'nm-mock-failed-retried'

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // The mock still answers when storage is unavailable.
  }
}

type Def = Omit<SettingItem, 'value' | 'source' | 'editable'>

function int(
  section: string,
  key: string,
  def: number,
  min: number,
  max: number,
  unit: string,
  description: string,
): Def {
  return { key, section, type: 'int', default: def, min, max, unit, description }
}

const registry: Def[] = [
  {
    key: 'organisation.time_zone',
    section: 'organisation',
    type: 'string',
    default: 'UTC',
    description:
      'Time zone used to show dates and to run daily schedules (an IANA name such as Asia/Ho_Chi_Minh).',
  },
  {
    key: 'organisation.date_format',
    section: 'organisation',
    type: 'enum',
    default: 'iso',
    options: ['iso', 'dmy', 'mdy'],
    description: 'How dates are written: iso = 2026-11-01, dmy = 01/11/2026, mdy = 11/01/2026.',
  },
  int(
    'discovery',
    'discovery.auto_accept_confidence',
    90,
    50,
    100,
    '%',
    'A discovered host at or above this match confidence is added to the inventory without review.',
  ),
  int(
    'discovery',
    'discovery.rate_limit_per_second',
    50,
    1,
    500,
    'probes/s',
    'The most probes a scan sends per second, so scans stay gentle on the network.',
  ),
  {
    key: 'discovery.auto_create_unknown',
    section: 'discovery',
    type: 'bool',
    default: false,
    description:
      'Add hosts that cannot be recognised to the inventory as unnamed devices instead of waiting in the review queue.',
  },
  int('status', 'status.interval_seconds', 30, 10, 600, 's', 'How often each device is checked.'),
  int(
    'status',
    'status.fail_threshold',
    3,
    1,
    10,
    'checks',
    'Consecutive failed results before a device is shown as offline.',
  ),
  int(
    'status',
    'status.latency_threshold_ms',
    200,
    10,
    5000,
    'ms',
    'A ping slower than this marks the device as degraded.',
  ),
  int(
    'vault',
    'vault.reveal_hide_seconds',
    15,
    5,
    120,
    's',
    'A revealed secret hides itself after this long.',
  ),
  int(
    'vault',
    'vault.stepup_minutes',
    15,
    1,
    60,
    'min',
    'How long the vault stays open after an authenticator code.',
  ),
  int(
    'security',
    'security.session_idle_minutes',
    30,
    5,
    240,
    'min',
    'A signed-in person is signed out after this long without activity.',
  ),
  int(
    'security',
    'security.min_password_length',
    12,
    8,
    128,
    'chars',
    'The shortest password a person may choose.',
  ),
  int(
    'retention',
    'retention.audit_days',
    365,
    30,
    3650,
    'days',
    'Audit entries older than this are archived.',
  ),
  int(
    'retention',
    'retention.metrics_days',
    90,
    7,
    1095,
    'days',
    'Metric samples older than this are rolled up and removed.',
  ),
]

const sectionTitles: Array<[string, string]> = [
  ['organisation', 'Organisation'],
  ['discovery', 'Discovery'],
  ['status', 'Status'],
  ['vault', 'Vault'],
  ['security', 'Security'],
  ['retention', 'Retention'],
]

// Pinned by the server environment in this mock, so the read-only state is always reachable.
const pinned: Record<string, SettingValue> = { 'retention.metrics_days': 120 }

function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  requestId: string,
  errors?: unknown,
) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code, errors },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': requestId },
    },
  )
}

function listSettings() {
  const stored = read<Record<string, SettingValue>>(storeKey, {})
  return {
    sections: sectionTitles.map(([id, title]) => ({
      id,
      title,
      items: registry
        .filter((def) => def.section === id)
        .map((def): SettingItem => {
          if (def.key in pinned) {
            return {
              ...def,
              value: pinned[def.key] ?? def.default,
              source: 'server',
              editable: false,
            }
          }
          if (def.key in stored) {
            return {
              ...def,
              value: stored[def.key] ?? def.default,
              source: 'custom',
              editable: true,
            }
          }
          return { ...def, value: def.default, source: 'default', editable: true }
        }),
    })),
  }
}

function check(def: Def, value: unknown): string {
  if (def.type === 'int') {
    if (typeof value !== 'number' || !Number.isInteger(value)) return 'Enter a whole number.'
    if (value < (def.min ?? 0) || value > (def.max ?? 0)) {
      return `Enter a number from ${def.min} to ${def.max}.`
    }
  } else if (def.type === 'bool') {
    if (typeof value !== 'boolean') return 'Choose on or off.'
  } else if (def.type === 'enum') {
    if (typeof value !== 'string' || !def.options?.includes(value)) {
      return `Choose one of: [${def.options?.join(' ')}].`
    }
  } else if (typeof value !== 'string' || value === '' || value.length > 100) {
    return 'Enter a value of up to 100 characters.'
  }
  return ''
}

function isOwner(request: Request): boolean {
  const persona = request.headers.get('x-nm-persona')
  return persona === null || persona === 'owner' || persona === 'empty'
}

function canRead(request: Request): boolean {
  return request.headers.get('x-nm-persona') !== 'none'
}

const forbidden = () =>
  problem(403, 'forbidden', 'Forbidden', 'Your role does not allow this.', 'req-settings-403')

let schedules: Schedule[] | null = null
function scheduleList(): Schedule[] {
  schedules ??= read<Schedule[] | null>(scheduleKey, null) ?? [
    {
      name: 'status-checks',
      kind: 'status.check',
      description: 'Checks every device and records the result.',
      every_seconds: 30,
      enabled: true,
      next_run_at: '2026-11-01T09:31:00Z',
      last_run_at: '2026-11-01T09:30:30Z',
      last_job_id: 'job-status',
      last_result: 'succeeded',
      last_duration_ms: 842,
    },
    {
      name: 'discovery-default',
      kind: 'discovery.scan',
      description: 'Scans the default targets for new devices.',
      every_seconds: 86400,
      enabled: false,
      next_run_at: '2026-11-02T02:00:00Z',
      last_run_at: '2026-11-01T02:00:00Z',
      last_job_id: 'job-discovery',
      last_result: 'failed',
      last_duration_ms: 12400,
      last_error: 'scan target unreachable',
    },
    {
      name: 'retention-cleanup',
      kind: 'retention.purge',
      description: 'Removes data older than the retention settings.',
      every_seconds: 3600,
      enabled: true,
      next_run_at: '2026-11-01T10:00:00Z',
      last_run_at: null,
      last_job_id: null,
      last_result: '',
      last_duration_ms: null,
    },
  ]
  return schedules
}

const failedJobs: Job[] = [
  {
    id: 'job-failed-1',
    kind: 'discovery.scan',
    state: 'failed',
    attempts: 3,
    max_attempts: 3,
    progress_pct: 40,
    progress_msg: '',
    last_error: 'scan target 10.20.0.0/24: dial tcp 10.20.0.1:22: i/o timeout',
    created_by: 'scheduler',
    created_at: '2026-11-01T02:00:00Z',
    started_at: '2026-11-01T02:00:01Z',
    finished_at: '2026-11-01T02:00:13Z',
  },
  {
    id: 'job-dead-1',
    kind: 'hypervisor.sync',
    state: 'dead',
    attempts: 5,
    max_attempts: 5,
    progress_pct: 0,
    progress_msg: '',
    last_error: '',
    created_by: 'scheduler',
    created_at: '2026-10-31T22:00:00Z',
    started_at: '2026-10-31T22:00:01Z',
    finished_at: '2026-10-31T22:00:02Z',
  },
]

const polls = new Map<string, number>()

const system: SystemInfo = {
  uptimeSeconds: 273_600,
  dbSizeBytes: 48_234_496,
  jobQueueDepth: 2,
  pollerLagSeconds: 0,
  checkerLagSeconds: 1.4,
  sinkStatus: 'ok',
  lastBackupAt: '2026-11-01T03:00:00Z',
}

const vault: VaultStatus = {
  unlocked: true,
  unlocked_until: '2026-11-01T09:45:00Z',
  kek_id: 'kek-2026-01',
  credentials: 14,
  rotation_overdue: 2,
  last_reveal_at: '2026-11-01T08:12:00Z',
}

export const settingsHandlers = [
  http.get('/api/v1/settings', async ({ request }) => {
    if (request.headers.get('x-nm-settings') === '500') {
      return problem(500, 'internal_error', 'Server error', 'hidden detail', 'req-settings-500')
    }
    if (request.headers.get('x-nm-settings') === 'slow') await delay(1500)
    if (!canRead(request)) return forbidden()
    return HttpResponse.json(listSettings())
  }),
  http.patch('/api/v1/settings', async ({ request }) => {
    if (!isOwner(request)) return forbidden()
    const { values } = (await request.json()) as { values: Record<string, unknown> }
    const stored = read<Record<string, SettingValue>>(storeKey, {})
    const errors: Array<{ field: string; code: string; message: string }> = []
    for (const [key, value] of Object.entries(values)) {
      const def = registry.find((entry) => entry.key === key)
      if (!def) {
        errors.push({
          field: `values.${key}`,
          code: 'unknown_setting',
          message: 'There is no such setting.',
        })
        continue
      }
      if (key in pinned) {
        return problem(
          409,
          'setting_set_by_server',
          'Set by server config',
          'Fixed by the server.',
          'req-settings-409',
        )
      }
      if (value === null) {
        delete stored[key]
        continue
      }
      const message = check(def, value)
      if (message) errors.push({ field: `values.${key}`, code: 'invalid_value', message })
      else stored[key] = value as SettingValue
    }
    if (errors.length > 0) {
      return problem(
        422,
        errors.length === 1 ? 'invalid_value' : 'validation_failed',
        'The request has invalid fields',
        'Fix the fields listed in errors and send the request again.',
        'req-settings-422',
        errors,
      )
    }
    write(storeKey, stored)
    return HttpResponse.json(listSettings())
  }),
  http.get('/api/v1/system/info', ({ request }) => {
    if (!isOwner(request)) return forbidden()
    if (request.headers.get('x-nm-system') === '500') {
      return problem(500, 'internal_error', 'Server error', 'hidden detail', 'req-system-500')
    }
    return HttpResponse.json(system)
  }),
  http.get('/api/v1/vault/status', ({ request }) => {
    if (!isOwner(request)) return forbidden()
    return HttpResponse.json(vault)
  }),
  http.get('/api/v1/jobs/schedules', ({ request }) => {
    if (!isOwner(request)) return forbidden()
    return HttpResponse.json({ items: scheduleList() })
  }),
  http.patch('/api/v1/jobs/schedules/:name', async ({ request, params }) => {
    if (!isOwner(request)) return forbidden()
    const { enabled } = (await request.json()) as { enabled: boolean }
    const list = scheduleList()
    const found = list.find((entry) => entry.name === params.name)
    if (!found) return problem(404, 'not_found', 'Not found', 'No such schedule.', 'req-jobs-404')
    found.enabled = enabled
    write(scheduleKey, list)
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/jobs/schedules/:name/run', ({ request, params }) => {
    if (!isOwner(request)) return forbidden()
    const id = `job-run-${String(params.name)}`
    polls.set(id, 0)
    return HttpResponse.json({ jobId: id }, { status: 202 })
  }),
  http.get('/api/v1/jobs', ({ request }) => {
    if (!isOwner(request)) return forbidden()
    if (request.headers.get('x-nm-jobs') === '500') {
      return problem(500, 'internal_error', 'Server error', 'hidden detail', 'req-jobs-500')
    }
    const retried = read<string[]>(failedKey, [])
    return HttpResponse.json({ items: failedJobs.filter((job) => !retried.includes(job.id)) })
  }),
  http.get('/api/v1/jobs/:id', ({ request, params }) => {
    if (!isOwner(request)) return forbidden()
    const id = String(params.id)
    const count = (polls.get(id) ?? 0) + 1
    polls.set(id, count)
    const done = count >= 3
    const job: Job = {
      id,
      kind: 'status.check',
      state: done ? 'succeeded' : 'running',
      attempts: 1,
      max_attempts: 3,
      progress_pct: done ? 100 : 40,
      progress_msg: '',
      last_error: '',
      created_by: 'owner',
      created_at: '2026-11-01T09:30:00Z',
      started_at: '2026-11-01T09:30:01Z',
      finished_at: done ? '2026-11-01T09:30:05Z' : null,
    }
    return HttpResponse.json(job)
  }),
  http.post('/api/v1/jobs/:id/retry', ({ request, params }) => {
    if (!isOwner(request)) return forbidden()
    write(failedKey, [...read<string[]>(failedKey, []), String(params.id)])
    return new HttpResponse(null, { status: 202 })
  }),
]
