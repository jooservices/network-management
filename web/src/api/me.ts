import { api } from './client'

export type Me = {
  id: string
  email: string
  display_name: string
  state: string
  totp_enabled: boolean
  totp_enrolment_required: boolean
  role: string
  scope: string
  permissions: string[]
  organisation_time_zone?: string
  preferences: {
    time_zone: string | null
    theme: string
    ui: Record<string, unknown>
  }
}

export function fetchMe(): Promise<Me> {
  return api.request<Me>('/api/v1/me')
}
