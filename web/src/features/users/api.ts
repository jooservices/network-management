import { api } from '@/api/client'

export type UserState = 'active' | 'invited' | 'disabled'

export type Person = {
  id: string
  email: string
  display_name: string
  state: UserState
  totp_enabled: boolean
  role: string
  scope: string
  last_sign_in_at: string | null
}

export type Role = {
  name: string
  description: string
  permissions: string[]
  requires_totp: boolean
}

export type Zone = {
  id: string
  name: string
  color: string
  description: string
  node_count: number
}

export type InviteResult = {
  user: Person
  invite_token: string
  invite_valid_days: number
}

const json = { 'Content-Type': 'application/json' }

export async function fetchUsers(): Promise<Person[]> {
  return (await api.request<{ items: Person[] }>('/api/v1/users')).items
}

export async function fetchRoles(): Promise<Role[]> {
  return (await api.request<{ items: Role[] }>('/api/v1/roles')).items
}

export async function fetchZones(): Promise<Zone[]> {
  return (await api.request<{ items: Zone[] }>('/api/v1/zones')).items
}

export function inviteUser(body: {
  email: string
  display_name: string
  role: string
  scope: string
}): Promise<InviteResult> {
  return api.request<InviteResult>('/api/v1/users', {
    method: 'POST',
    headers: json,
    body: JSON.stringify(body),
  })
}

export function updateUser(
  id: string,
  body: { role?: string; scope?: string; state?: 'active' | 'disabled' },
): Promise<void> {
  return api.request<void>(`/api/v1/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: json,
    body: JSON.stringify(body),
  })
}

export function resetTotp(id: string): Promise<void> {
  return api.request<void>(`/api/v1/users/${encodeURIComponent(id)}/reset-totp`, {
    method: 'POST',
  })
}

export function acceptInvite(body: { invite_token: string; password: string }): Promise<void> {
  return api.request<void>('/api/v1/auth/accept-invite', {
    method: 'POST',
    headers: json,
    body: JSON.stringify(body),
  })
}

// "all" or "zone:<name>" is what the backend stores; this is the plain-language form.
export function scopeParts(scope: string): { kind: 'all' | 'zone'; zone: string } {
  return scope.startsWith('zone:')
    ? { kind: 'zone', zone: scope.slice('zone:'.length) }
    : { kind: 'all', zone: '' }
}
