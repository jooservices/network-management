import { http, HttpResponse } from 'msw'
import type { MetricsRow } from './api'

const spark = (base: number): Array<number | null> =>
  Array.from({ length: 24 }, (_, i) => (i === 5 ? null : base + (i % 4) * 2))

export const metricsRows: MetricsRow[] = [
  {
    node_id: 'n1',
    name: 'sim-ds925',
    zone: 'Lab LAN',
    type: 'nas',
    state: 'online',
    latency_ms: 3.2,
    avg_ms: 3.5,
    max_ms: 9,
    loss_pct: 0,
    uptime_24h: 100,
    samples: 2880,
    spark: spark(3),
    last_check_at: '2026-11-01T09:30:00Z',
  },
  {
    node_id: 'n2',
    name: 'sim-printer',
    zone: 'Workstations',
    type: 'printer',
    state: 'degraded',
    latency_ms: 240,
    avg_ms: 180,
    max_ms: 410,
    loss_pct: 1.5,
    uptime_24h: 99.1,
    samples: 2870,
    spark: spark(150),
    last_check_at: '2026-11-01T09:30:00Z',
  },
  {
    node_id: 'n3',
    name: 'sim-plain-01',
    zone: 'Workstations',
    type: 'other',
    state: 'unknown',
    latency_ms: null,
    avg_ms: null,
    max_ms: null,
    loss_pct: 0,
    uptime_24h: null,
    samples: 0,
    spark: Array(24).fill(null),
    last_check_at: null,
  },
]

export const metricsHandlers = [
  http.get('/api/v1/metrics/overview', ({ request }) => {
    const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase()
    const items = metricsRows.filter((r) => r.name.includes(q))
    return HttpResponse.json({ items, total: items.length, next_cursor: '' })
  }),
]
