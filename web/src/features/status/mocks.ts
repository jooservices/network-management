import { http, HttpResponse } from 'msw'
import type { MaintenanceWindow } from './api'

let windows: MaintenanceWindow[] = []
let nextId = 1

export function resetStatusMocks(): void {
  windows = []
  nextId = 1
}

export const statusHandlers = [
  http.get('/api/v1/nodes/:id/status/history', () =>
    HttpResponse.json({
      items: [
        {
          state: 'online',
          flags: [],
          reason: '',
          reason_text: '',
          started_at: new Date(Date.now() - 20 * 3_600_000).toISOString(),
          ended_at: new Date(Date.now() - 5 * 3_600_000).toISOString(),
          duration_seconds: 15 * 3600,
        },
        {
          state: 'offline',
          flags: [],
          reason: 'no_reply',
          reason_text: 'No reply to ping',
          started_at: new Date(Date.now() - 5 * 3_600_000).toISOString(),
          ended_at: new Date(Date.now() - 4 * 3_600_000).toISOString(),
          duration_seconds: 3600,
        },
        {
          state: 'online',
          flags: [],
          reason: '',
          reason_text: '',
          started_at: new Date(Date.now() - 4 * 3_600_000).toISOString(),
          ended_at: null,
          duration_seconds: 4 * 3600,
        },
      ],
    }),
  ),
  http.get('/api/v1/nodes/:id/status/latency', () => {
    const now = Date.now()
    return HttpResponse.json({
      items: Array.from({ length: 12 }, (_, i) => ({
        t: new Date(now - (12 - i) * 3_600_000).toISOString(),
        avgMs: 2 + (i % 4),
        maxMs: 5 + (i % 5),
        lossPct: i === 6 ? 20 : 0,
      })),
    })
  }),
  http.get('/api/v1/status/uptime', ({ request }) => {
    const ids = (new URL(request.url).searchParams.get('nodeIds') ?? '').split(',').filter(Boolean)
    return HttpResponse.json({
      items: Object.fromEntries(ids.map((id) => [id, { '24h': 99.5, '7d': 98.1, '30d': null }])),
    })
  }),
  http.get('/api/v1/maintenance', () => HttpResponse.json({ items: windows })),
  http.post('/api/v1/maintenance', async ({ request }) => {
    const body = (await request.json()) as Partial<MaintenanceWindow>
    const w = {
      id: `w${nextId++}`,
      state: 'scheduled',
      created_by: 'Viet Vu',
      note: '',
      starts_at: null,
      ends_at: null,
      ...body,
    } as MaintenanceWindow
    windows = [w, ...windows]
    return HttpResponse.json(w, { status: 201 })
  }),
  http.post('/api/v1/maintenance/:id/end', ({ params }) => {
    windows = windows.map((w) => (w.id === params.id ? { ...w, state: 'ended' as const } : w))
    return HttpResponse.json(windows.find((w) => w.id === params.id))
  }),
  http.delete('/api/v1/maintenance/:id', ({ params }) => {
    windows = windows.filter((w) => w.id !== params.id)
    return new HttpResponse(null, { status: 204 })
  }),
]
