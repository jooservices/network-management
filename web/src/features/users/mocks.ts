import { delay, http, HttpResponse } from 'msw'
import { ownerMe, operatorMe, viewerMe } from '@/mocks/personas'
import type { Person, Role } from './api'

// In-memory stand-ins for the identity endpoints. Header `x-nm-users` selects a failure mode:
// `500` (list fails), `empty` (only the Owner), `slow` (900 ms delay).

const T = Date.parse('2026-11-01T09:30:00Z')

function seed(): Person[] {
  return [
    person(
      ownerMe.id,
      ownerMe.email,
      ownerMe.display_name,
      'active',
      true,
      'Owner',
      'all',
      T - 60_000,
    ),
    person(
      operatorMe.id,
      operatorMe.email,
      operatorMe.display_name,
      'active',
      true,
      'Operator',
      'zone:Servers',
      T - 3 * 3_600_000,
    ),
    person(
      viewerMe.id,
      viewerMe.email,
      viewerMe.display_name,
      'active',
      false,
      'Viewer',
      'zone:Workstations',
      T - 2 * 86_400_000,
    ),
    person(
      '018f1a00-0000-7000-8000-000000000005',
      'mai@example.test',
      'Mai Tran',
      'invited',
      false,
      'Viewer',
      'all',
      null,
    ),
    person(
      '018f1a00-0000-7000-8000-000000000006',
      'old@example.test',
      'Old Account',
      'disabled',
      true,
      'Operator',
      'all',
      T - 40 * 86_400_000,
    ),
  ]
}

function person(
  id: string,
  email: string,
  name: string,
  state: Person['state'],
  totp: boolean,
  role: string,
  scope: string,
  last: number | null,
): Person {
  return {
    id,
    email,
    display_name: name,
    state,
    totp_enabled: totp,
    role,
    scope,
    last_sign_in_at: last === null ? null : new Date(last).toISOString(),
  }
}

export const mockRoles: Role[] = [
  {
    name: 'Owner',
    description: 'Everything, including users, tokens and settings.',
    permissions: [
      'audit.read',
      'node.read',
      'node.write',
      'node.delete',
      'settings.read',
      'settings.write',
      'tokens.manage',
      'users.read',
      'users.write',
      'vault.admin',
    ],
    requires_totp: true,
  },
  {
    name: 'Operator',
    description: 'Edit the inventory, run scans and reveal secrets with a reason.',
    permissions: ['audit.read', 'credential.reveal', 'node.read', 'node.write', 'users.read'],
    requires_totp: true,
  },
  {
    name: 'Viewer',
    description: 'Read only.',
    permissions: ['audit.read', 'node.read'],
    requires_totp: false,
  },
]

export const mockZones = [
  { id: 'z1', name: 'Lab LAN', color: '#3b82f6', description: '', node_count: 9 },
  { id: 'z2', name: 'Servers', color: '#10b981', description: '', node_count: 8 },
  { id: 'z3', name: 'Workstations', color: '#f59e0b', description: '', node_count: 6 },
]

let people = seed()
let sequence = 100
const invites = new Map<string, string>()

export function resetUsersMock(): void {
  people = seed()
  sequence = 100
  invites.clear()
}

function fieldProblem(field: string, code: string, message: string) {
  return HttpResponse.json(
    {
      type: 'about:blank',
      title: 'The request has invalid fields',
      status: 422,
      detail: 'Fix the fields listed in errors and send the request again.',
      code,
      errors: [{ field, code, message }],
    },
    { status: 422, headers: { 'content-type': 'application/problem+json' } },
  )
}

function plainProblem(status: number, code: string, title: string) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail: title, code },
    {
      status,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': `${code}-${status}` },
    },
  )
}

export const usersHandlers = [
  http.get('/api/v1/users', async ({ request }) => {
    const mode = request.headers.get('x-nm-users')
    if (mode === 'slow') await delay(900)
    if (mode === '500') return plainProblem(500, 'internal_error', 'Something went wrong')
    return HttpResponse.json({ items: mode === 'empty' ? people.slice(0, 1) : people })
  }),
  http.get('/api/v1/roles', () => HttpResponse.json({ items: mockRoles })),
  http.get('/api/v1/zones', () => HttpResponse.json({ items: mockZones })),
  http.post('/api/v1/users', async ({ request }) => {
    const body = (await request.json()) as {
      email: string
      display_name: string
      role: string
      scope: string
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email)) {
      return fieldProblem('email', 'email_invalid', 'Enter a valid email address.')
    }
    if (!body.display_name.trim()) {
      return fieldProblem('display_name', 'field_invalid', 'Enter a name of up to 100 characters.')
    }
    if (people.some((p) => p.email.toLowerCase() === body.email.toLowerCase())) {
      return fieldProblem('email', 'email_taken', 'A user with this email already exists.')
    }
    sequence += 1
    const created = person(
      `018f1a00-0000-7000-8000-${String(sequence).padStart(12, '0')}`,
      body.email,
      body.display_name.trim(),
      'invited',
      false,
      body.role,
      body.scope || 'all',
      null,
    )
    people = [...people, created]
    const token = `invite-${sequence}-mock-token`
    invites.set(token, created.id)
    return HttpResponse.json(
      { user: created, invite_token: token, invite_valid_days: 7 },
      { status: 201 },
    )
  }),
  http.patch('/api/v1/users/:id', async ({ params, request }) => {
    const body = (await request.json()) as {
      role?: string
      scope?: string
      state?: Person['state']
    }
    const index = people.findIndex((p) => p.id === params.id)
    const current = people[index]
    if (!current) return plainProblem(404, 'not_found', 'Not found')
    const owners = people.filter((p) => p.role === 'Owner' && p.state === 'active')
    const demotes = body.role !== undefined && body.role !== 'Owner'
    const disables = body.state === 'disabled'
    if (
      current.role === 'Owner' &&
      current.state === 'active' &&
      owners.length <= 1 &&
      (demotes || disables)
    ) {
      return fieldProblem('role', 'last_owner', 'The last Owner cannot be demoted or disabled.')
    }
    people = people.map((p) =>
      p.id === current.id
        ? {
            ...p,
            role: body.role ?? p.role,
            scope: body.scope ?? p.scope,
            state: body.state ?? p.state,
          }
        : p,
    )
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/users/:id/reset-totp', ({ params }) => {
    if (!people.some((p) => p.id === params.id)) return plainProblem(404, 'not_found', 'Not found')
    people = people.map((p) => (p.id === params.id ? { ...p, totp_enabled: false } : p))
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/auth/accept-invite', async ({ request }) => {
    const body = (await request.json()) as { invite_token: string; password: string }
    const id = invites.get(body.invite_token)
    if (!id && body.invite_token !== 'valid-mock-invite') {
      return plainProblem(404, 'not_found', 'Not found')
    }
    if (body.password.length < 12) {
      return fieldProblem('password', 'password_weak', 'Use at least 12 characters.')
    }
    people = people.map((p) => (p.id === id ? { ...p, state: 'active' } : p))
    invites.delete(body.invite_token)
    return new HttpResponse(null, { status: 204 })
  }),
]
