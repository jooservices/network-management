import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { ApiError } from '@/api/client'
import { ownerMe } from '@/mocks/personas'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'
import { resetToasts } from '@/ui/errors/toast'
import { resetServerTheme } from '@/ui/theme/ThemeProvider'

const fetchMe = vi.hoisted(() => vi.fn())
const fetchBackendVersion = vi.hoisted(() => vi.fn())
const fetchSetupStatus = vi.hoisted(() => vi.fn())

vi.mock('@/api/me', async () => {
  const actual = await vi.importActual<typeof import('@/api/me')>('@/api/me')
  return { ...actual, fetchMe }
})

vi.mock('@/api/version', async () => {
  const actual = await vi.importActual<typeof import('@/api/version')>('@/api/version')
  return { ...actual, fetchBackendVersion }
})

vi.mock('@/api/setup', async () => {
  const actual = await vi.importActual<typeof import('@/api/setup')>('@/api/setup')
  return { ...actual, fetchSetupStatus }
})

const version = {
  version: '0.0.0-dev',
  commit: '9f3c2ab',
  built: '2026-11-01T09:30:00Z',
}

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

beforeEach(() => {
  localStorage.clear()
  resetServerTheme()
  resetToasts()
  queryClient.clear()
  fetchMe.mockReset()
  fetchBackendVersion.mockReset()
  fetchSetupStatus.mockReset().mockResolvedValue({ setup_required: false })
  fetchBackendVersion.mockResolvedValue(version)
})

it('shows the shell skeleton until the account loads', async () => {
  fetchMe.mockReturnValue(new Promise(() => undefined))
  renderAt('/')
  expect(await screen.findByRole('status', { name: 'Loading the application' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: 'Dashboard' })).not.toBeInTheDocument()
  expect(screen.getByTestId('sidebar')).toBeInTheDocument()
})

it('shows a retry when the account cannot be loaded and hides the problem body', async () => {
  fetchMe.mockRejectedValue(
    new ApiError(500, { code: 'internal_error', detail: 'at Shell.tsx:1' }, 'req-500'),
  )
  renderAt('/')
  expect(await screen.findByRole('heading', { name: 'Could not load your account' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible()
  expect(document.body).toHaveTextContent('Something went wrong on the server. Request id req-500.')
  expect(document.body).not.toHaveTextContent('internal_error')
  expect(document.body).not.toHaveTextContent('Shell.tsx')

  fetchMe.mockResolvedValue(ownerMe)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeVisible()
})

it('sends a signed-out session to sign-in and keeps the problem code off the page', async () => {
  fetchMe.mockRejectedValue(
    new ApiError(401, { code: 'unauthenticated', detail: 'session_revoked' }),
  )
  const router = renderAt('/inventory')
  expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(router.state.location.pathname).toBe('/sign-in')
  expect(router.state.location.search).toEqual({ next: '/inventory' })
  expect(document.body).not.toHaveTextContent('unauthenticated')
  expect(document.body).not.toHaveTextContent('session_revoked')
})

it('renders the owner shell, the version badge and a success toast', async () => {
  const user = userEvent.setup()
  fetchMe.mockResolvedValue(ownerMe)
  renderAt('/')
  expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeVisible()
  expect(screen.getByTestId('nav-discovery')).toHaveTextContent('Discovery')
  expect(screen.getByTestId('nav-users')).toHaveTextContent('Users & tokens')
  expect(screen.getByTestId('env-badge')).toHaveTextContent('dev · 9f3c2ab · 1 Nov 2026, 09:30 UTC')
  expect(screen.getByText('Signed in as Owner')).toBeVisible()

  await user.selectOptions(screen.getByTestId('theme-switch'), 'dark')
  expect(await screen.findByRole('status')).toHaveTextContent('Theme saved on this device.')
})
