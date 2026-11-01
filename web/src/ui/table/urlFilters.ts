import { useSyncExternalStore } from 'react'

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  window.addEventListener('popstate', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('popstate', listener)
  }
}

function getSearch(): string {
  return window.location.search
}

function getServerSearch(): string {
  return ''
}

export function readFilters(search: string, keys: readonly string[]): Record<string, string> {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const result: Record<string, string> = {}
  for (const key of keys) {
    result[key] = params.get(key) ?? ''
  }
  return result
}

export function writeFilters(
  search: string,
  filters: Record<string, string>,
  keys: readonly string[],
): string {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  for (const key of keys) {
    const value = filters[key] ?? ''
    if (value) {
      params.set(key, value)
    } else {
      params.delete(key)
    }
  }
  const next = params.toString()
  return next ? `?${next}` : ''
}

export function useUrlFilters(keys: readonly string[]) {
  const search = useSyncExternalStore(subscribe, getSearch, getServerSearch)
  const filters = readFilters(search, keys)

  function commit(next: Record<string, string>) {
    const query = writeFilters(window.location.search, next, keys)
    const url = `${window.location.pathname}${query}${window.location.hash}`
    window.history.replaceState(window.history.state, '', url)
    emit()
  }

  return {
    filters,
    setFilter(key: string, value: string) {
      commit({ ...filters, [key]: value })
    },
    clear() {
      const cleared: Record<string, string> = {}
      for (const key of keys) {
        cleared[key] = ''
      }
      commit(cleared)
    },
  }
}
