import { api } from './client'

export type SetupStatus = { setup_required: boolean }

export function fetchSetupStatus(): Promise<SetupStatus> {
  return api.request<SetupStatus>('/api/v1/setup/status')
}
