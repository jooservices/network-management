import { api } from '@/api/client'

export type CatalogKind = 'vendors' | 'series' | 'models' | 'platforms'
export const catalogKinds: readonly CatalogKind[] = ['vendors', 'series', 'models', 'platforms']

export const categories = [
  'router',
  'switch',
  'firewall',
  'ap',
  'nas',
  'hypervisor',
  'server',
  'mini-pc',
  'ups',
  'printer',
  'iot',
  'other',
] as const

export type CatalogRef = { id: string; slug: string; name: string }
export type CatalogPort = { type: string; speed: string; count: number }

export type CatalogEntry = {
  id: string
  slug: string
  name: string
  aliases: string[]
  source: 'pack' | 'local'
  pack_version?: string
  needs_review: boolean
  retired: boolean
  vendor?: CatalogRef
  series?: CatalogRef
  platform?: CatalogRef
  category?: string
  form_factor?: string
  ports?: CatalogPort[]
  sysobjectid_prefixes?: string[]
  lldp_strings?: string[]
  oui_hints?: string[]
  image_ref?: string
  series_count?: number
  model_count?: number
  used_count: number
}

export type CatalogFilters = {
  q?: string
  vendor?: string
  series?: string
  category?: string
  source?: string
  needs_review?: boolean
  used?: boolean
  include_retired?: boolean
  limit?: number
}

export type CatalogPage = { items: CatalogEntry[]; total: number; next_cursor: string }

export type PackInfo = {
  version: string
  source: string
  counts: Record<CatalogKind, number>
  local_counts: Record<CatalogKind, number>
}

export type NewEntry = {
  name: string
  slug?: string
  aliases?: string[]
  vendor?: string
  series?: string
  platform?: string
  category?: string
  form_factor?: string
  sysobjectid_prefixes?: string[]
}

const json = { 'Content-Type': 'application/json' }

export function fetchCatalog(kind: CatalogKind, filters: CatalogFilters): Promise<CatalogPage> {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '' && value !== false) params.set(key, String(value))
  }
  const query = params.toString()
  return api.request<CatalogPage>(`/api/v1/catalog/${kind}${query ? `?${query}` : ''}`)
}

export function fetchCatalogEntry(kind: CatalogKind, id: string): Promise<CatalogEntry> {
  return api.request<CatalogEntry>(`/api/v1/catalog/${kind}/${encodeURIComponent(id)}`)
}

export function createCatalogEntry(kind: CatalogKind, body: NewEntry): Promise<CatalogEntry> {
  return api.request<CatalogEntry>(`/api/v1/catalog/${kind}`, {
    method: 'POST',
    headers: json,
    body: JSON.stringify(body),
  })
}

export function setCatalogRetired(
  kind: CatalogKind,
  id: string,
  retired: boolean,
): Promise<CatalogEntry> {
  return api.request<CatalogEntry>(
    `/api/v1/catalog/${kind}/${encodeURIComponent(id)}/${retired ? 'retire' : 'restore'}`,
    { method: 'POST' },
  )
}

export function fetchPackInfo(): Promise<PackInfo> {
  return api.request<PackInfo>('/api/v1/catalog/pack')
}

/** The slug the server derives from a name; shown as a preview before saving. */
export function previewSlug(name: string): string {
  let out = ''
  let dash = false
  for (const ch of name.trim().toLowerCase()) {
    if (/[a-z0-9.+]/.test(ch)) {
      out += ch
      dash = false
    } else if (!dash && out.length > 0) {
      out += '-'
      dash = true
    }
  }
  return `local/${out.replace(/-+$/, '')}`
}
