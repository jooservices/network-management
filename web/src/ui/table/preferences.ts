import { api, type ApiClient } from '@/api/client'

const PREFIX = 'nm-table:'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export function tableStorageKey(tableId: string): string {
  return `${PREFIX}${tableId}`
}

export function columnsFromPreferences(ui: unknown, tableId: string): string[] | null {
  if (!isRecord(ui)) {
    return null
  }
  const tables = ui.tables
  if (!isRecord(tables)) {
    return null
  }
  const entry = tables[tableId]
  if (!isRecord(entry) || !isStringList(entry.columns)) {
    return null
  }
  return entry.columns
}

export function readLocalColumns(tableId: string): string[] | null {
  try {
    const raw = localStorage.getItem(tableStorageKey(tableId))
    if (!raw) {
      return null
    }
    const parsed: unknown = JSON.parse(raw)
    return isStringList(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function writeLocalColumns(tableId: string, columns: readonly string[]): void {
  localStorage.setItem(tableStorageKey(tableId), JSON.stringify(columns))
}

export async function readTableColumns(
  tableId: string,
  client: ApiClient = api,
): Promise<string[] | null> {
  try {
    const me = await client.request<{ preferences?: { ui?: unknown } }>('/api/v1/me')
    const remote = columnsFromPreferences(me.preferences?.ui, tableId)
    if (remote) {
      return remote
    }
  } catch {
    // Preferences are not on every backend. Local storage is the fallback.
  }
  return readLocalColumns(tableId)
}

export async function writeTableColumns(
  tableId: string,
  columns: readonly string[],
  client: ApiClient = api,
): Promise<'remote' | 'local'> {
  try {
    await client.request('/api/v1/me/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ui: { tables: { [tableId]: { columns } } } }),
    })
    return 'remote'
  } catch {
    writeLocalColumns(tableId, columns)
    return 'local'
  }
}
