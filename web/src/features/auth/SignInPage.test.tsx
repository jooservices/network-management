import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/api/client'
import { ownerMe } from '@/mocks/personas'
import { devBackendVersion } from '@/mocks/handlers'
import { renderApp } from '@/test/renderApp'

const request = vi.spyOn(api, 'request')

beforeEach(() => {
  request.mockReset()
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: false } as never
    if (path === '/api/v1/auth/login')
      return { totp_required: true, login_challenge: 'challenge-1' } as never
    if (path === '/api/v1/auth/login/totp') return { signed_in: true } as never
    if (path === '/api/v1/me') return ownerMe as never
    if (path === '/api/v1/version') return devBackendVersion as never
    throw new Error(`Unexpected request ${path}`)
  })
})

afterEach(() => request.mockReset())

async function fillPasswordStep(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Sign in' })
  await user.type(screen.getByLabelText('Email'), 'owner@example.test')
  await user.type(screen.getByLabelText('Password'), 'correct-horse')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
}

it('moves from password to TOTP and allows a recovery-code step', async () => {
  const user = userEvent.setup()
  const app = renderApp('/sign-in?next=%2Finventory')
  render(app.element)

  await fillPasswordStep(user)
  expect(await screen.findByLabelText('Authenticator code')).toHaveAttribute(
    'autocomplete',
    'one-time-code',
  )
  await user.click(screen.getByRole('button', { name: 'Use a recovery code instead' }))
  expect(screen.getByLabelText('Recovery code')).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Use an authenticator code instead' }),
  ).toBeInTheDocument()
})

it('maps invalid credentials to a plain-language message', async () => {
  const user = userEvent.setup()
  const app = renderApp('/sign-in')
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: false } as never
    throw new ApiError(401, { code: 'invalid_credentials', detail: 'secret backend details' })
  })
  render(app.element)
  await fillPasswordStep(user)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Email, password or code is incorrect, or too many attempts. Try again later.',
  )
  expect(screen.queryByText(/secret backend details/)).not.toBeInTheDocument()
})

it('uses Retry-After for the sign-in rate-limit message', async () => {
  const user = userEvent.setup()
  const app = renderApp('/sign-in')
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: false } as never
    throw new ApiError(429, { code: 'rate_limited' }, undefined, '17')
  })
  render(app.element)
  await fillPasswordStep(user)
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Try again in 17 seconds.'),
  )
})

it('returns to the same-origin next path after TOTP succeeds', async () => {
  const user = userEvent.setup()
  const app = renderApp('/sign-in?next=%2Finventory')
  render(app.element)
  await fillPasswordStep(user)
  await user.type(await screen.findByLabelText('Authenticator code'), '123456')
  await user.click(screen.getByRole('button', { name: 'Sign in' }))
  await screen.findByRole('heading', { name: 'Inventory' })
  expect(app.router.state.location.pathname).toBe('/inventory')
})
