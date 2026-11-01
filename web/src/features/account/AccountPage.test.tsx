import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/api/client'
import { ownerMe } from '@/mocks/personas'
import { ThemeProvider } from '@/ui/theme/ThemeProvider'
import { SessionProvider } from '@/app/session'
import { AccountPage } from './AccountPage'

const request = vi.spyOn(api, 'request')
const sessions = [
  {
    id: 'session-current',
    user_agent: 'This browser (Chrome on Linux)',
    ip_address: '192.0.2.44',
    created_at: '2026-10-30T09:00:00Z',
    last_seen_at: '2026-11-01T09:30:00Z',
    current: true,
  },
  {
    id: 'session-phone',
    user_agent: 'Safari on iPhone',
    ip_address: '192.0.2.91',
    created_at: '2026-10-29T09:00:00Z',
    last_seen_at: '2026-10-31T18:00:00Z',
    current: false,
  },
]

function renderAccount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  queryClient.setQueryData(['me'], ownerMe)
  const rootRoute = createRootRoute()
  const accountRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/account',
    component: AccountPage,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([accountRoute]),
    history: createMemoryHistory({ initialEntries: ['/account'] }),
  })
  return render(
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <SessionProvider
          value={{
            me: ownerMe,
            isPending: false,
            isError: false,
            error: undefined,
            refetch: () => undefined,
          }}
        >
          <RouterProvider router={router} />
        </SessionProvider>
      </QueryClientProvider>
    </ThemeProvider>,
  )
}

beforeEach(() => {
  request.mockReset()
  request.mockImplementation(async (path, init) => {
    if (path === '/api/v1/auth/sessions') return { sessions } as never
    if (path.startsWith('/api/v1/auth/sessions/') && init?.method === 'DELETE')
      return undefined as never
    if (path === '/api/v1/me/preferences') return ownerMe.preferences as never
    throw new Error(`Unexpected request ${path}`)
  })
})

afterEach(() => request.mockReset())

it('shows the current-session badge and asks before revoking another session', async () => {
  const user = userEvent.setup()
  renderAccount()
  expect(await screen.findByText('This session')).toBeInTheDocument()
  expect(screen.getByText('Safari on iPhone')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Revoke' }))
  expect(screen.getByRole('dialog', { name: 'Revoke this session?' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Revoke session' }))
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      '/api/v1/auth/sessions/session-phone',
      expect.objectContaining({ method: 'DELETE' }),
    ),
  )
})

it('maps an invalid current password to its field', async () => {
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/auth/sessions') return { sessions } as never
    if (path === '/api/v1/me/password') {
      throw new ApiError(422, {
        code: 'current_password_invalid',
        detail: 'private backend detail',
      })
    }
    throw new Error(`Unexpected request ${path}`)
  })
  const user = userEvent.setup()
  renderAccount()
  await screen.findByText('This session')
  await user.type(screen.getByLabelText('Current password'), 'wrong-password')
  await user.type(screen.getByLabelText('New password'), 'StrongPassword12!')
  await user.type(screen.getByLabelText('Repeat new password'), 'StrongPassword12!')
  await user.click(screen.getByRole('button', { name: 'Change password' }))
  expect(await screen.findByText('Your current password is not correct.')).toBeInTheDocument()
  expect(screen.queryByText('private backend detail')).not.toBeInTheDocument()
})
