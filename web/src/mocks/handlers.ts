import { http, HttpResponse } from 'msw/http'

export const devBackendVersion = {
  version: '0.0.0-dev',
  commit: 'dev',
  built: '1970-01-01T00:00:00Z',
} as const

export const handlers = [
  http.get('/api/v1/version', () => {
    return HttpResponse.json(devBackendVersion)
  }),
]
