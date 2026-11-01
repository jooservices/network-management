import { http, HttpResponse } from 'msw'
import type { CatalogEntry, CatalogKind } from './api'

const dray = { id: 'v-dray', slug: 'draytek', name: 'DrayTek' }

function seed(): Record<CatalogKind, CatalogEntry[]> {
  const base = { aliases: [] as string[], needs_review: false, retired: false, used_count: 0 }
  return {
    vendors: [
      {
        ...base,
        id: 'v-dray',
        slug: 'draytek',
        name: 'DrayTek',
        source: 'pack',
        series_count: 1,
        model_count: 1,
        used_count: 2,
      },
      {
        ...base,
        id: 'v-local',
        slug: 'local/acme',
        name: 'Acme',
        source: 'local',
        needs_review: true,
        series_count: 0,
        model_count: 0,
      },
    ],
    series: [
      {
        ...base,
        id: 's-3900',
        slug: 'draytek/vigor-3900',
        name: 'Vigor 3900',
        source: 'pack',
        vendor: dray,
        model_count: 1,
      },
    ],
    models: [
      {
        ...base,
        id: 'm-3912',
        slug: 'draytek/vigor-3912s',
        name: 'Vigor 3912S',
        aliases: ['Vigor3912S'],
        source: 'pack',
        pack_version: '2026.11.1',
        vendor: dray,
        series: { id: 's-3900', slug: 'draytek/vigor-3900', name: 'Vigor 3900' },
        platform: { id: 'p-dray', slug: 'draytek/drayos', name: 'DrayOS' },
        category: 'router',
        form_factor: 'rack',
        ports: [{ type: 'RJ45', speed: '1G', count: 4 }],
        sysobjectid_prefixes: ['1.3.6.1.4.1.7367'],
        lldp_strings: ['Vigor3912S'],
        oui_hints: ['00:1D:AA'],
        used_count: 2,
      },
      {
        ...base,
        id: 'm-local',
        slug: 'local/acme-x1',
        name: 'Acme X1',
        source: 'local',
        needs_review: true,
        vendor: { id: 'v-local', slug: 'local/acme', name: 'Acme' },
        category: 'switch',
      },
    ],
    platforms: [
      {
        ...base,
        id: 'p-dray',
        slug: 'draytek/drayos',
        name: 'DrayOS',
        source: 'pack',
        vendor: dray,
      },
    ],
  }
}

let data = seed()
export function resetCatalogMock(): void {
  data = seed()
}

function problem(status: number, code: string) {
  return HttpResponse.json(
    { type: 'about:blank', title: 'x', status, detail: 'x', code },
    { status, headers: { 'content-type': 'application/problem+json' } },
  )
}

const kinds: CatalogKind[] = ['vendors', 'series', 'models', 'platforms']

export const catalogHandlers = [
  http.get('/api/v1/catalog/pack', () =>
    HttpResponse.json({
      version: '2026.11.1',
      source: 'embedded',
      counts: { vendors: 11, series: 7, models: 12, platforms: 11 },
      local_counts: { vendors: 1, series: 0, models: 1, platforms: 0 },
    }),
  ),
  ...kinds.flatMap((kind) => [
    http.get(`/api/v1/catalog/${kind}`, ({ request }) => {
      const params = new URL(request.url).searchParams
      const q = (params.get('q') ?? '').toLowerCase()
      const items = data[kind].filter(
        (e) =>
          (!q ||
            e.name.toLowerCase().includes(q) ||
            e.aliases.some((a) => a.toLowerCase().includes(q))) &&
          (!params.get('source') || e.source === params.get('source')) &&
          (params.get('needs_review') !== 'true' || e.needs_review) &&
          (params.get('used') !== 'true' || e.used_count > 0) &&
          (params.get('include_retired') === 'true' || !e.retired),
      )
      return HttpResponse.json({ items, total: items.length, next_cursor: '' })
    }),
    http.get(`/api/v1/catalog/${kind}/:id`, ({ params }) => {
      const found = data[kind].find((e) => e.id === params.id)
      return found ? HttpResponse.json(found) : problem(404, 'not_found')
    }),
    http.post(`/api/v1/catalog/${kind}`, async ({ request }) => {
      const body = (await request.json()) as { name: string }
      if (data[kind].some((e) => e.name === body.name)) return problem(409, 'catalog_slug_taken')
      const entry: CatalogEntry = {
        id: `new-${kind}-${data[kind].length}`,
        slug: `local/${body.name.toLowerCase().replace(/\W+/g, '-')}`,
        name: body.name,
        aliases: [],
        source: 'local',
        needs_review: true,
        retired: false,
        used_count: 0,
      }
      data[kind].push(entry)
      return HttpResponse.json(entry, { status: 201 })
    }),
    http.post(`/api/v1/catalog/${kind}/:id/:action`, ({ params }) => {
      const found = data[kind].find((e) => e.id === params.id)
      if (!found) return problem(404, 'not_found')
      if (found.source === 'pack') return problem(409, 'catalog_pack_entry')
      found.retired = params.action === 'retire'
      return HttpResponse.json(found)
    }),
  ]),
]
