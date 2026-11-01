import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/mocks/server'
import { operatorMe, viewerMe } from '@/mocks/personas'
import { renderApp } from '@/test/renderApp'
import { resetHypervisorMocks } from '../hypervisor/mocks'
import { discoveryHandlers, resetDiscoveryMocks } from './mocks'

export function resetMocks(): void {
  // Several features mock the same URLs (for example GET /nodes); this feature's own handlers must win in its tests.
  server.use(...discoveryHandlers)
  resetDiscoveryMocks()
  resetHypervisorMocks()
  localStorage.clear()
}

export function renderAt(path: string, persona?: 'operator' | 'viewer') {
  if (persona) {
    const me = persona === 'operator' ? operatorMe : viewerMe
    server.use(http.get('/api/v1/me', () => HttpResponse.json(me)))
  }
  const app = renderApp(path)
  return {
    ...app,
    ...render(
      <QueryClientProvider client={app.queryClient}>
        <RouterProvider router={app.router} />
      </QueryClientProvider>,
    ),
  }
}

export function problemResponse(status: number, code: string, detail = 'hidden detail') {
  return HttpResponse.json(
    { type: 'about:blank', title: 'Problem', status, detail, code },
    { status, headers: { 'content-type': 'application/problem+json', 'X-Request-ID': 'req-1' } },
  )
}
