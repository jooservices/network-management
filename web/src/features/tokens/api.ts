import { api } from '@/api/client'

export type ApiToken = {
  id: string
  name: string
  prefix: string
  permissions: string[]
  zone?: string
  expires_at: string | null
  last_used_at: string | null
  last_used_ip: string
  created_at: string
  revoked_at: string | null
  state: 'active' | 'expired' | 'revoked'
  owner?: string
}

export type TokenInput = {
  name: string
  permissions: string[]
  zone: string
  expires_in_days?: number
  never?: boolean
}

export type CreatedToken = { token: string; details: ApiToken; notice: string }

// Never available to a token, whatever the person holds (internal/identity/tokens.go NotGrantable).
export const notGrantable = new Set([
  'credential.reveal',
  'vault.reveal',
  'vault.admin',
  'tokens.manage',
])

export async function fetchTokens(all: boolean): Promise<ApiToken[]> {
  const query = all ? '?user=all' : ''
  return (await api.request<{ items: ApiToken[] }>(`/api/v1/tokens${query}`)).items
}

export function createToken(input: TokenInput): Promise<CreatedToken> {
  return api.request<CreatedToken>('/api/v1/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export function revokeToken(id: string): Promise<void> {
  return api.request<void>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function permissionGroup(permission: string): string {
  const head = permission.split('.')[0] ?? 'other'
  return head
}
