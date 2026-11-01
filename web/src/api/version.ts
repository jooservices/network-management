import { api } from './client'

export type BackendVersion = {
  version: string
  commit: string
  built: string
}

export function fetchBackendVersion(): Promise<BackendVersion> {
  return api.request<BackendVersion>('/api/v1/version')
}
