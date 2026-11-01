import { delay, http, HttpResponse } from 'msw'
import type { AuditEntry } from './api'

// Header `x-nm-audit`: `500` fails the list, `empty` returns nothing, `slow` delays 900 ms,
// `tampered` makes /audit/verify report a broken chain.
const NOW = Date.parse('2026-11-01T09:30:00Z')
const MIN = 60_000

function entry(
  id: number,
  minutesAgo: number,
  actor: string,
  action: string,
  targetType: string,
  targetName: string,
  detail: Record<string, unknown> | null,
  targetId = `${targetType}-${id}`,
): AuditEntry {
  return {
    id,
    at: new Date(NOW - minutesAgo * MIN).toISOString(),
    actor_type: actor === 'System' ? 'system' : 'user',
    actor_id: actor === 'System' ? 'scheduler' : `u-${actor.toLowerCase().replace(/\W+/g, '-')}`,
    actor_name: actor,
    action,
    target_type: targetType,
    target_id: targetId,
    target_name: targetName,
    detail,
  }
}

export const nodeId = '018f1a00-0000-7000-8000-00000000n001'

export const auditEntries: AuditEntry[] = [
  entry(60, 3, 'Viet Vu', 'user.invited', 'user', 'mai@example.test', {
    role: 'Viewer',
    scope: 'all:',
  }),
  entry(59, 12, 'Sam Okafor', 'credential.reveal', 'credential', 'core-sw-01 / admin', {
    reason: 'Firmware check on ticket NM-512',
    request_id: 'req-7f2a91',
    ip: '192.0.2.44',
    user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130',
  }),
  entry(
    58,
    35,
    'Sam Okafor',
    'node.updated',
    'node',
    'core-sw-01',
    {
      before: { name: 'core-sw-01', zone: 'Lab LAN', notes: 'Rack 2', password: '[redacted]' },
      after: { name: 'core-sw-01', zone: 'Servers', notes: 'Rack 2', password: '[redacted]' },
      request_id: 'req-61c0de',
      ip: '192.0.2.44',
    },
    nodeId,
  ),
  entry(57, 90, 'System', 'scan.run', 'scan', '10.99.3.0/24', { found: 23 }),
  entry(56, 240, 'Viet Vu', 'token.created', 'token', 'grafana-readonly', {
    permissions: ['node.read', 'metrics.read'],
    zone: '',
  }),
  entry(55, 600, 'Viet Vu', 'user.updated', 'user', 'sam@example.test', {
    role: 'Operator',
    state: 'active',
    scope: 'zone:Servers',
  }),
  entry(54, 1500, 'Priya Nair', 'auth.signin', 'user', 'priya@example.test', null),
  entry(53, 3000, 'System', 'node.created', 'node', 'nas-01', { source: 'discovery' }, nodeId),
]

function matches(item: AuditEntry, url: URL): boolean {
  const q = url.searchParams
  const from = q.get('from')
  const to = q.get('to')
  const actor = q.get('actor')
  const action = q.get('action')
  const type = q.get('target_type')
  const text = q.get('q')?.toLowerCase()
  const targetId = q.get('target_id')
  return (
    (!from || item.at >= from) &&
    (!to || item.at <= to) &&
    (!actor || item.actor_name === actor || item.actor_id === actor) &&
    (!action || item.action.startsWith(action)) &&
    (!type || item.target_type === type) &&
    (!targetId || item.target_id === targetId) &&
    (!text ||
      `${item.target_name} ${item.action} ${JSON.stringify(item.detail)}`
        .toLowerCase()
        .includes(text))
  )
}

const PAGE = 5

function page(items: AuditEntry[], cursor: string | null) {
  const start = cursor ? items.findIndex((item) => String(item.id) === cursor) : 0
  const slice = items.slice(Math.max(start, 0), Math.max(start, 0) + PAGE)
  const next = items[Math.max(start, 0) + PAGE]
  return { items: slice, next_cursor: next ? String(next.id) : '' }
}

function problem(status: number, code: string, title: string) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail: title, code },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `${code}-${status}` },
    },
  )
}

export const auditHandlers = [
  http.get('/api/v1/audit', async ({ request }) => {
    const mode = request.headers.get('x-nm-audit')
    if (mode === 'slow') await delay(900)
    if (mode === '500') return problem(500, 'internal_error', 'Something went wrong')
    const url = new URL(request.url)
    // The mock log is a fixed snapshot, so a relative "from" would drop all of it once the real clock moves on.
    const relative = new URL(url)
    relative.searchParams.delete('from')
    const items = mode === 'empty' ? [] : auditEntries.filter((item) => matches(item, relative))
    return HttpResponse.json(page(items, url.searchParams.get('cursor')))
  }),
  http.get('/api/v1/audit/verify', ({ request }) => {
    const bad = request.headers.get('x-nm-audit') === 'tampered'
    return HttpResponse.json({ intact: !bad, first_bad_id: bad ? 55 : 0 })
  }),
  http.get(
    '/api/v1/audit/export.csv',
    () =>
      new HttpResponse('id,at,actor_type,actor,action,target_type,target,detail\n', {
        headers: {
          'content-type': 'text/csv; charset=utf-8',
          'content-disposition': 'attachment; filename="audit-log.csv"',
        },
      }),
  ),
  http.get('/api/v1/nodes/:id/history', async ({ params, request }) => {
    const mode = request.headers.get('x-nm-audit')
    if (mode === '500') return problem(500, 'internal_error', 'Something went wrong')
    const items =
      mode === 'empty' || params.id === 'none'
        ? []
        : auditEntries.filter((item) => item.target_type === 'node' && item.target_id === nodeId)
    return HttpResponse.json(page(items, new URL(request.url).searchParams.get('cursor')))
  }),
]
