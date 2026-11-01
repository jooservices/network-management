import { delay, http, HttpResponse } from 'msw'
import { personaByName } from './personas'

export const devBackendVersion = {
  version: '0.0.0-dev',
  commit: '9f3c2ab',
  built: '2026-11-01T09:30:00Z',
} as const

function problem(status: number, code: string, title: string, detail: string, requestId: string) {
  return HttpResponse.json(
    { type: 'about:blank', title, status, detail, code },
    {
      status,
      headers: {
        'content-type': 'application/problem+json',
        'X-Request-ID': requestId,
      },
    },
  )
}

export const handlers = [
  http.get('/api/v1/version', () => {
    return HttpResponse.json(devBackendVersion)
  }),
  http.get('/api/v1/me', async ({ request }) => {
    const wait = Number(request.headers.get('x-nm-delay') ?? '0')
    if (Number.isFinite(wait) && wait > 0) {
      await delay(Math.min(wait, 5000))
    }
    const mode = request.headers.get('x-nm-me')
    if (mode === '401') {
      return problem(401, 'unauthenticated', 'Unauthorized', 'Sign in again.', 'req-401')
    }
    if (mode === '403') {
      return problem(403, 'forbidden', 'Forbidden', 'Your role does not allow this.', 'req-403')
    }
    if (mode === '500') {
      return problem(
        500,
        'internal_error',
        'Server error',
        'stack trace internal_error should stay hidden',
        'req-500',
      )
    }
    return HttpResponse.json(personaByName(request.headers.get('x-nm-persona')))
  }),
  http.post('/api/v1/auth/logout', () => new HttpResponse(null, { status: 204 })),
]
