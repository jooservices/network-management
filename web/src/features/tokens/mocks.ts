import { http, HttpResponse } from 'msw'
import type { ApiToken } from './api'

// In-memory token endpoints. Header `x-nm-tokens`: `500` fails the list, `empty` returns no tokens.
const DAY = 86_400_000
const NOW = Date.parse('2026-11-01T09:30:00Z')

function seed(): ApiToken[] {
  return [
    {
      id: '018f1a00-0000-7000-8000-0000000000a1',
      name: 'grafana-readonly',
      prefix: 'nmt_ab12',
      permissions: ['node.read', 'metrics.read', 'status.read', 'audit.read'],
      expires_at: new Date(NOW + 60 * DAY).toISOString(),
      last_used_at: new Date(NOW - 3_600_000).toISOString(),
      last_used_ip: '192.0.2.31',
      created_at: new Date(NOW - 30 * DAY).toISOString(),
      revoked_at: null,
      state: 'active',
    },
    {
      id: '018f1a00-0000-7000-8000-0000000000a2',
      name: 'old-backup-script',
      prefix: 'nmt_9f3c',
      permissions: ['node.read'],
      zone: 'Servers',
      expires_at: new Date(NOW - 5 * DAY).toISOString(),
      last_used_at: null,
      last_used_ip: '',
      created_at: new Date(NOW - 120 * DAY).toISOString(),
      revoked_at: null,
      state: 'expired',
    },
  ]
}

let tokens = seed()
let sequence = 10

export function resetTokensMock(): void {
  tokens = seed()
  sequence = 10
}

function problem(status: number, code: string, title: string, errors?: unknown[]) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail: title, code, errors },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `${code}-${status}` },
    },
  )
}

export const tokensHandlers = [
  http.get('/api/v1/tokens', ({ request }) => {
    const mode = request.headers.get('x-nm-tokens')
    if (mode === '500') return problem(500, 'internal_error', 'Something went wrong')
    if (mode === 'empty') return HttpResponse.json({ items: [] })
    const all = new URL(request.url).searchParams.get('user') === 'all'
    const items = all
      ? [
          ...tokens.map((t) => ({ ...t, owner: 'Viet Vu' })),
          {
            ...seed()[0]!,
            id: '018f1a00-0000-7000-8000-0000000000a3',
            name: 'sam-ansible',
            prefix: 'nmt_77aa',
            owner: 'Sam Okafor',
          },
        ]
      : tokens
    return HttpResponse.json({ items })
  }),
  http.post('/api/v1/tokens', async ({ request }) => {
    const body = (await request.json()) as {
      name: string
      permissions: string[]
      zone: string
      expires_in_days?: number
      never?: boolean
    }
    sequence += 1
    const value = `nmt_mock${sequence}abcdefghijklmnopqrstuvwxyz0123456789`
    const days = body.expires_in_days || 90
    const created: ApiToken = {
      id: `018f1a00-0000-7000-8000-${String(sequence).padStart(12, '0')}`,
      name: body.name,
      prefix: value.slice(0, 8),
      permissions: [...body.permissions].sort(),
      zone: body.zone || undefined,
      expires_at: body.never ? null : new Date(NOW + days * DAY).toISOString(),
      last_used_at: null,
      last_used_ip: '',
      created_at: new Date(NOW).toISOString(),
      revoked_at: null,
      state: 'active',
    }
    tokens = [created, ...tokens]
    return HttpResponse.json(
      { token: value, details: created, notice: 'Copy the token now. It is not shown again.' },
      { status: 201 },
    )
  }),
  http.delete('/api/v1/tokens/:id', ({ params }) => {
    if (!tokens.some((t) => t.id === params.id)) return problem(404, 'not_found', 'Not found')
    tokens = tokens.map((t) =>
      t.id === params.id ? { ...t, state: 'revoked', revoked_at: new Date(NOW).toISOString() } : t,
    )
    return new HttpResponse(null, { status: 204 })
  }),
]
