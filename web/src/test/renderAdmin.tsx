import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { server } from '@/mocks/server'
import { resetToasts } from '@/ui/errors/toast'
import { renderApp } from './renderApp'

// Renders the whole app at `path` (shell, router, real handlers). `persona` swaps GET /me.
export function renderAdmin(path: string, persona?: unknown) {
  window.history.replaceState({}, '', path)
  resetToasts()
  if (persona) {
    server.use(http.get('/api/v1/me', () => HttpResponse.json(persona)))
  }
  const app = renderApp(path)
  render(
    <QueryClientProvider client={app.queryClient}>
      <RouterProvider router={app.router} />
    </QueryClientProvider>,
  )
  return app
}

export function problemResponse(status: number, code: string, errors?: unknown[]) {
  return HttpResponse.json(
    { type: 'about:blank', title: 'x', status, detail: 'x', code, errors },
    { status, headers: { 'content-type': 'application/problem+json', 'X-Request-ID': 'req-test' } },
  )
}
