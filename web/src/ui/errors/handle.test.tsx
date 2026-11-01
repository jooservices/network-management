import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it } from 'vitest'
import { ApiError } from '@/api/client'
import { handleApiError, registerErrorNavigator, safeNextPath } from './handle'
import { RouteErrorPage } from './pages'
import { resetToasts } from './toast'
import { ToastRegion } from './ToastRegion'
import { OfflineBanner } from './OfflineBanner'

afterEach(() => {
  resetToasts()
  registerErrorNavigator(() => undefined)
})

it('sends 401 to sign-in with the current path and 403 to the forbidden page', () => {
  const seen: string[] = []
  registerErrorNavigator(
    (target) => {
      seen.push(target.to === '/sign-in' ? `${target.to}:${target.search.next ?? ''}` : target.to)
    },
    () => '/inventory?zone=Lab',
  )

  handleApiError(new ApiError(401, { code: 'unauthenticated', detail: 'session_revoked' }))
  handleApiError(new ApiError(403, { code: 'forbidden', detail: 'nope' }))
  expect(seen).toEqual(['/sign-in:/inventory?zone=Lab', '/forbidden'])
  expect(safeNextPath('//evil.example')).toBeUndefined()
  expect(safeNextPath('/sign-in')).toBeUndefined()
  expect(safeNextPath('/vault')).toBe('/vault')
})

it('keeps a refused save on its page: a 403 from a mutation does not open the forbidden page', () => {
  const seen: string[] = []
  registerErrorNavigator(
    (target) => seen.push(target.to),
    () => '/inventory',
  )
  handleApiError(new ApiError(403, { code: 'forbidden' }), 'mutation')
  handleApiError(new ApiError(403, { code: 'forbidden' }), 'query')
  expect(seen).toEqual(['/forbidden'])
})

it('shows the server toast with the request id and no stack text', async () => {
  const user = userEvent.setup()
  render(<ToastRegion />)
  handleApiError(
    new ApiError(500, { code: 'internal_error', detail: 'Error: at Shell.tsx:10' }, 'req-500'),
  )
  const toast = await screen.findByRole('alert')
  expect(toast).toHaveTextContent('Something went wrong on the server. Request id req-500.')
  expect(toast).not.toHaveTextContent('Shell.tsx')
  expect(toast).not.toHaveTextContent('internal_error')
  await user.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it('shows the offline banner from the browser event', async () => {
  render(<OfflineBanner />)
  expect(
    screen.queryByText('You are offline. Changes will not be saved until the connection is back.'),
  ).not.toBeInTheDocument()
  window.dispatchEvent(new Event('offline'))
  expect(
    await screen.findByText(
      'You are offline. Changes will not be saved until the connection is back.',
    ),
  ).toBeInTheDocument()
  window.dispatchEvent(new Event('online'))
  await waitFor(() => {
    expect(
      screen.queryByText(
        'You are offline. Changes will not be saved until the connection is back.',
      ),
    ).not.toBeInTheDocument()
  })
})

it('renders a route error without the stack', () => {
  render(
    <RouteErrorPage
      error={Object.assign(new Error('boom'), { stack: 'at FeaturePage.tsx:4' })}
      info={{ componentStack: 'at FeaturePage' }}
      reset={() => undefined}
    />,
  )
  expect(screen.getByRole('alert')).toHaveTextContent('This page hit a problem')
  expect(screen.getByRole('alert')).not.toHaveTextContent('FeaturePage')
  expect(screen.getByRole('alert')).not.toHaveTextContent('boom')
})

it('keeps form errors (401 with a form code) on the page and sends a lost session to sign-in', () => {
  const calls: unknown[] = []
  registerErrorNavigator((to) => calls.push(to))
  handleApiError(new ApiError(401, { code: 'setup_token_invalid' }))
  expect(calls).toHaveLength(0)
  handleApiError(new ApiError(401, { code: 'unauthenticated' }))
  expect(calls).toHaveLength(1)
})
