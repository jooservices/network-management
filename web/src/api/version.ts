import { api } from './client'

export type BackendVersion = {
  version: string
  commit: string
  built: string
}

export function fetchBackendVersion(): Promise<BackendVersion> {
  return api.request<BackendVersion>('/api/v1/version')
}

export function shortCommit(commit: string): string {
  if (/^[0-9a-f]{7,}$/i.test(commit)) {
    return commit.slice(0, 7)
  }
  return commit
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function formatBuilt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  const day = date.getUTCDate()
  const month = months[date.getUTCMonth()] ?? ''
  const year = date.getUTCFullYear()
  const hour = String(date.getUTCHours()).padStart(2, '0')
  const minute = String(date.getUTCMinutes()).padStart(2, '0')
  return `${day} ${month} ${year}, ${hour}:${minute} UTC`
}

export function environmentBadge(version: BackendVersion): string {
  const label = version.version.endsWith('-dev') ? 'dev' : version.version
  return [label, shortCommit(version.commit), formatBuilt(version.built)]
    .filter(Boolean)
    .join(' · ')
}
