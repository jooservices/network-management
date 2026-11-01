import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import type { Mock } from 'vitest'
import type { Me } from '@/api/me'
import { ownerMe } from '@/mocks/personas'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'
import { resetToasts } from '@/ui/errors/toast'

export function resetSettingsTest(fetchMe: Mock, me: Me = ownerMe): void {
  localStorage.clear()
  resetToasts()
  queryClient.clear()
  fetchMe.mockReset().mockResolvedValue(me)
}

export function renderAt(path: string) {
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}
