import { afterEach, expect, it, vi } from 'vitest'
import { ApiError, createApiClient } from './client'

const problem = {
  type: 'https://nm.example/problems/unavailable',
  title: 'Service unavailable',
  status: 503,
  detail: 'The database is not reachable.',
  code: 'db_unavailable',
}

function jsonResponse(body: unknown, status: number, contentType = 'application/json'): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  })
}

function requestInit(call: readonly unknown[]): RequestInit {
  return (call[1] ?? {}) as RequestInit
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the request to fail')
}

afterEach(() => {
  document.cookie = 'nm_csrf=; Max-Age=0'
})

it('sends the CSRF header from the nm_csrf cookie and maps problem details to ApiError', async () => {
  const fetchFn = vi.fn<typeof fetch>(async () => jsonResponse({ ok: true }, 200))
  const client = createApiClient({
    fetchFn,
    readCookie: (name) => (name === 'nm_csrf' ? 'csrf-token' : null),
  })

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
    fetchFn.mockClear()
    await client.request('/api/v1/devices', { method: method.toLowerCase() })
    const init = requestInit(fetchFn.mock.calls[0] ?? [])
    expect(init.method).toBe(method)
    expect(init.credentials).toBe('include')
    expect(new Headers(init.headers).get('X-CSRF-Token')).toBe('csrf-token')
  }

  fetchFn.mockClear()
  await client.request('/api/v1/version')
  const getInit = requestInit(fetchFn.mock.calls[0] ?? [])
  expect(getInit.method).toBe('GET')
  expect(getInit.credentials).toBe('include')
  expect(new Headers(getInit.headers).get('X-CSRF-Token')).toBeNull()

  const anonymous = createApiClient({
    fetchFn,
    readCookie: () => null,
  })
  fetchFn.mockClear()
  await anonymous.request('/api/v1/devices', { method: 'POST' })
  expect(
    new Headers(requestInit(fetchFn.mock.calls[0] ?? []).headers).get('X-CSRF-Token'),
  ).toBeNull()

  fetchFn.mockResolvedValueOnce(jsonResponse(problem, 503, 'application/problem+json'))
  const mapped = await captureError(client.request('/api/v1/version'))
  expect(mapped).toBeInstanceOf(ApiError)
  expect(mapped).toMatchObject({
    name: 'ApiError',
    message: problem.detail,
    type: problem.type,
    title: problem.title,
    status: problem.status,
    detail: problem.detail,
    code: problem.code,
  })

  fetchFn.mockResolvedValueOnce(
    new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain' } }),
  )
  const plain = await captureError(client.request('/api/v1/version'))
  expect(plain).toBeInstanceOf(ApiError)
  expect(plain).toMatchObject({ status: 502, detail: undefined, title: undefined, code: undefined })

  document.cookie = `nm_csrf=${encodeURIComponent('csrf token')}`
  const browserClient = createApiClient({ fetchFn })
  fetchFn.mockClear()
  await browserClient.request('/api/v1/devices', { method: 'DELETE' })
  expect(new Headers(requestInit(fetchFn.mock.calls[0] ?? []).headers).get('X-CSRF-Token')).toBe(
    'csrf token',
  )
})

it('keeps a trimmed request id and drops a blank one', async () => {
  const fetchFn = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ status: 500, detail: 'hidden' }), {
        status: 500,
        headers: {
          'content-type': 'application/problem+json',
          'X-Request-ID': '  req-9  ',
        },
      }),
  )
  const client = createApiClient({ fetchFn })
  const withId = await captureError(client.request('/api/v1/version'))
  expect(withId).toMatchObject({ requestId: 'req-9', status: 500 })

  fetchFn.mockResolvedValueOnce(
    new Response(JSON.stringify({ status: 500 }), {
      status: 500,
      headers: { 'content-type': 'application/problem+json', 'X-Request-ID': '   ' },
    }),
  )
  const blank = await captureError(client.request('/api/v1/version'))
  expect(blank).toMatchObject({ requestId: undefined, status: 500 })
})
