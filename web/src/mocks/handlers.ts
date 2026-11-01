import { delay, http, HttpResponse } from 'msw'
import { emptyDashboardSummary, ownerDashboardSummary, viewerDashboardSummary } from './dashboard'
import type { Me } from '@/api/me'
import { settingsHandlers } from '@/features/settings/mocks'
import { statusHandlers } from '@/features/status/mocks'
import { ownerMe, personaByName } from './personas'
import { vaultHandlers } from './vault'
import { metricsHandlers } from '@/features/metrics/mocks'
import { inventoryHandlers } from '@/features/inventory/mocks'
import { topologyHandlers } from '@/features/topology/mocks'
import { discoveryHandlers } from '@/features/discovery/mocks'
import { hypervisorHandlers } from '@/features/hypervisor/mocks'
import { catalogHandlers } from '@/features/catalog/mocks'
import { usersHandlers } from '@/features/users/mocks'
import { auditHandlers } from '@/features/audit/mocks'
import { tokensHandlers } from '@/features/tokens/mocks'

export const devBackendVersion = {
  version: '0.0.0-dev',
  commit: '9f3c2ab',
  built: '2026-11-01T09:30:00Z',
} as const

const setupRequiredKey = 'nm-mock-setup-required'
const forceTotpKey = 'nm-mock-force-totp'
const ownerKey = 'nm-mock-owner'
const themeKey = 'nm-mock-theme'
const timeZoneKey = 'nm-mock-time-zone'
const loginModeKey = 'nm-mock-login-mode'

type Owner = { email: string; display_name: string; organization_name: string; password?: string }
type Preferences = Me['preferences']

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage
}

function stored(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null
  } catch {
    return null
  }
}

function store(key: string, value: string): void {
  try {
    storage()?.setItem(key, value)
  } catch {
    // The in-memory mock response still works when storage is unavailable.
  }
}

function clear(key: string): void {
  try {
    storage()?.removeItem(key)
  } catch {
    // The mock does not require persistent storage.
  }
}

function readOwner(): Owner | null {
  try {
    const value = stored(ownerKey)
    return value ? (JSON.parse(value) as Owner) : null
  } catch {
    return null
  }
}

function bodyOf<T>(request: Request): Promise<T> {
  return request.json() as Promise<T>
}

function problem(
  status: number,
  code: string,
  title: string,
  detail: string,
  requestId: string,
  headers: Record<string, string> = {},
) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code },
    {
      status,
      headers: {
        'content-type': 'application/problem+json',
        'X-Request-ID': requestId,
        ...headers,
      },
    },
  )
}

const recoveryCodes = (): string[] => [
  'a4m7p-2r9kc',
  'd8q3v-6t1nf',
  'h5x2b-9w4jd',
  'k7c1m-3p8rs',
  'n2f6y-5v9qa',
  'p3j8d-1x6mk',
  'r9b4t-7h2cw',
  'v1m5q-8d3fp',
  'x6k2n-4j9bh',
  'z3w7c-5p1ya',
]

function preferences(): Preferences {
  const theme = stored(themeKey)
  return {
    time_zone: stored(timeZoneKey),
    theme: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system',
    ui: {},
  }
}

function meFor(request: Request): Me {
  const persona = personaByName(request.headers.get('x-nm-persona'))
  const result: Me = { ...persona, preferences: preferences() }
  const forceTotp = stored(forceTotpKey) === 'true'
  result.totp_enrolment_required = forceTotp
  if (forceTotp) result.totp_enabled = false

  const owner = readOwner()
  if (owner) {
    result.email = owner.email
    result.display_name = owner.display_name
    result.preferences.time_zone = stored(timeZoneKey)
  }
  return result
}

function validCredentials(email: string, password: string): boolean {
  const owner = readOwner()
  if (owner && email.toLowerCase() === owner.email.toLowerCase()) {
    return password === (owner.password ?? 'password')
  }
  return email.toLowerCase() === ownerMe.email.toLowerCase() && password === 'password'
}

function authenticatorUri(email: string, secret = 'JBSWY3DPEHPK3PXP'): string {
  const issuer = 'Network Management'
  const label = `${issuer}:${email}`
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`
}

export const handlers = [
  ...discoveryHandlers,
  ...topologyHandlers,
  ...hypervisorHandlers,
  ...settingsHandlers,
  http.get('/api/v1/version', () => HttpResponse.json(devBackendVersion)),
  http.get('/api/v1/setup/status', () =>
    HttpResponse.json({ setup_required: stored(setupRequiredKey) === 'true' }),
  ),
  http.post('/api/v1/setup/begin', async ({ request }) => {
    const body = await bodyOf<{
      setup_token: string
      org_name: string
      owner_display_name: string
      email: string
      password: string
    }>(request)
    if (stored(setupRequiredKey) !== 'true') {
      return problem(409, 'setup_completed', 'Conflict', 'Setup is already complete.', 'setup-409')
    }
    if (body.setup_token !== 'SETUP-LAB-2026') {
      return problem(
        401,
        'setup_token_invalid',
        'Unauthorized',
        'The setup token is invalid.',
        'setup-401',
      )
    }
    if (body.password.length < 12) {
      return problem(
        422,
        'password_weak',
        'Invalid password',
        'Choose a stronger password.',
        'setup-422',
      )
    }
    store(
      ownerKey,
      JSON.stringify({
        display_name: body.owner_display_name,
        email: body.email,
        password: body.password,
        organization_name: body.org_name,
      }),
    )
    return HttpResponse.json(
      {
        setup_id: 'pending-setup-1',
        totp_secret: 'JBSWY3DPEHPK3PXP',
        otpauth_uri: authenticatorUri(body.email),
        expires_at: '2026-11-01T10:00:00Z',
      },
      { status: 201 },
    )
  }),
  http.post('/api/v1/setup/complete', async ({ request }) => {
    const body = await bodyOf<{ setup_id: string; totp_code: string }>(request)
    if (stored('nm-mock-setup-expired') === 'true') {
      clear('nm-mock-setup-expired')
      return problem(
        410,
        'setup_pending_expired',
        'Setup expired',
        'The pending setup has expired.',
        'setup-410',
      )
    }
    if (body.setup_id !== 'pending-setup-1') {
      return problem(
        410,
        'setup_pending_expired',
        'Setup expired',
        'The pending setup has expired.',
        'setup-410',
      )
    }
    if (body.totp_code !== '123456') {
      return problem(
        422,
        'totp_invalid',
        'Invalid code',
        'The authenticator code is incorrect.',
        'setup-totp-422',
      )
    }
    store(setupRequiredKey, 'false')
    clear(forceTotpKey)
    return HttpResponse.json({ recovery_codes: recoveryCodes() }, { status: 201 })
  }),
  http.post('/api/v1/auth/login', async ({ request }) => {
    const mode = stored(loginModeKey)
    if (mode === 'rate-limit') {
      return problem(
        429,
        'rate_limited',
        'Too many attempts',
        'Please wait before trying again.',
        'login-429',
        { 'Retry-After': '12' },
      )
    }
    const body = await bodyOf<{ email: string; password: string }>(request)
    if (mode === 'invalid' || !validCredentials(body.email, body.password)) {
      return problem(
        401,
        'invalid_credentials',
        'Unauthorized',
        'The sign-in details are incorrect.',
        'login-401',
      )
    }
    return HttpResponse.json({ totp_required: true, login_challenge: 'mock-login-challenge' })
  }),
  http.post('/api/v1/auth/login/totp', async ({ request }) => {
    const body = await bodyOf<{ code?: string; totp_code?: string; recovery_code?: string }>(
      request,
    )
    const code = body.totp_code ?? body.code ?? body.recovery_code ?? ''
    if (code !== '123456' && !recoveryCodes().includes(code.toLowerCase())) {
      return problem(
        401,
        'invalid_credentials',
        'Unauthorized',
        'The sign-in details are incorrect.',
        'login-totp-401',
      )
    }
    return HttpResponse.json({ signed_in: true })
  }),
  http.post('/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
  http.get('/api/v1/auth/sessions', () => {
    if (stored('nm-mock-sessions-error') === 'true') {
      return problem(
        500,
        'internal_error',
        'Server error',
        'Session lookup failed.',
        'sessions-500',
      )
    }
    return HttpResponse.json({
      items: [
        {
          id: 'session-current',
          user_agent: 'This browser (Chrome on Linux)',
          ip: '192.0.2.44',
          created_at: '2026-10-30T09:00:00Z',
          last_seen_at: '2026-11-01T09:30:00Z',
          current: true,
        },
        {
          id: 'session-phone',
          user_agent: 'Safari on iPhone',
          ip: '192.0.2.91',
          created_at: '2026-10-29T09:00:00Z',
          last_seen_at: '2026-10-31T18:00:00Z',
          current: false,
        },
      ].filter((session) => stored(`nm-mock-revoked-${session.id}`) !== 'true'),
    })
  }),
  http.delete('/api/v1/auth/sessions/:id', ({ params }) => {
    store(`nm-mock-revoked-${String(params.id)}`, 'true')
    return new HttpResponse(null, { status: 204 })
  }),
  http.get('/api/v1/dashboard/summary', ({ request }) => {
    const mode = request.headers.get('x-nm-dashboard')
    if (mode === '500') {
      return problem(
        500,
        'internal_error',
        'Server error',
        'dashboard summary failure detail should stay hidden',
        'req-dashboard-500',
      )
    }
    const persona = request.headers.get('x-nm-persona')
    if (persona === 'empty') {
      return HttpResponse.json(emptyDashboardSummary)
    }
    if (persona === 'viewer') {
      return HttpResponse.json(viewerDashboardSummary)
    }
    return HttpResponse.json(ownerDashboardSummary)
  }),
  http.get('/api/v1/me', async ({ request }) => {
    const wait = Number(request.headers.get('x-nm-delay') ?? '0')
    if (Number.isFinite(wait) && wait > 0) await delay(Math.min(wait, 5000))
    const mode = request.headers.get('x-nm-me')
    if (mode === '401')
      return problem(401, 'unauthenticated', 'Unauthorized', 'Sign in again.', 'req-401')
    if (mode === '403')
      return problem(403, 'forbidden', 'Forbidden', 'Your role does not allow this.', 'req-403')
    if (mode === '403-totp')
      return problem(
        403,
        'totp_enrolment_required',
        'Authenticator required',
        'Set up two-factor sign-in.',
        'req-totp-403',
      )
    if (mode === '500') {
      return problem(
        500,
        'internal_error',
        'Server error',
        'stack trace internal_error should stay hidden',
        'req-500',
      )
    }
    return HttpResponse.json(meFor(request))
  }),
  http.post('/api/v1/me/password', async ({ request }) => {
    const body = await bodyOf<{ current_password: string; new_password: string }>(request)
    if (body.current_password !== 'password') {
      return problem(
        422,
        'current_password_invalid',
        'Invalid password',
        'The current password is incorrect.',
        'password-422',
      )
    }
    if (body.new_password.length < 12) {
      return problem(
        422,
        'password_weak',
        'Invalid password',
        'Choose a stronger password.',
        'password-weak-422',
      )
    }
    return new HttpResponse(null, { status: 204 })
  }),
  http.post('/api/v1/me/recovery-codes', async ({ request }) => {
    const body = await bodyOf<{ code?: string; totp_code?: string }>(request)
    if ((body.totp_code ?? body.code) !== '123456') {
      return problem(
        422,
        'totp_invalid',
        'Invalid code',
        'The authenticator code is incorrect.',
        'recovery-422',
      )
    }
    return HttpResponse.json({ recovery_codes: recoveryCodes() })
  }),
  http.post('/api/v1/me/totp/begin', ({ request }) => {
    const me = meFor(request)
    return HttpResponse.json({
      totp_secret: 'JBSWY3DPEHPK3PXP',
      otpauth_uri: authenticatorUri(me.email),
    })
  }),
  http.post('/api/v1/me/totp/enable', async ({ request }) => {
    const body = await bodyOf<{ code?: string; totp_code?: string }>(request)
    if ((body.totp_code ?? body.code) !== '123456') {
      return problem(
        422,
        'totp_invalid',
        'Invalid code',
        'The authenticator code is incorrect.',
        'totp-enable-422',
      )
    }
    clear(forceTotpKey)
    return HttpResponse.json({ recovery_codes: recoveryCodes() })
  }),
  http.patch('/api/v1/me/preferences', async ({ request }) => {
    const body = await bodyOf<{ theme?: string; time_zone?: string | null }>(request)
    if (body.theme) store(themeKey, body.theme)
    if (body.time_zone === null) clear(timeZoneKey)
    else if (body.time_zone) store(timeZoneKey, body.time_zone)
    return HttpResponse.json(preferences())
  }),
  ...vaultHandlers,
  ...metricsHandlers,
  ...usersHandlers,
  ...catalogHandlers,
  ...tokensHandlers,
  ...auditHandlers,
  ...statusHandlers,
  // Inventory mocks answer the most generic URLs (GET /nodes/:id ...): they go last so the features that need their own shape win.
  ...inventoryHandlers,
]
