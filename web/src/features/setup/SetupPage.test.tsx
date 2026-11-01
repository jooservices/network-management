import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/api/client'
import { ownerMe } from '@/mocks/personas'
import { devBackendVersion } from '@/mocks/handlers'
import { renderApp } from '@/test/renderApp'

const request = vi.spyOn(api, 'request')
const totpUri = 'otpauth://totp/Network%20Management%3Aowner%40example.test?secret=JBSWY3DPEHPK3PXP'

beforeEach(() => {
  request.mockReset()
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: true } as never
    if (path === '/api/v1/setup/begin')
      return {
        setup_id: 'pending-1',
        totp_secret: 'JBSWY3DPEHPK3PXP',
        otpauth_uri: totpUri,
      } as never
    if (path === '/api/v1/setup/complete')
      return {
        recovery_codes: Array.from({ length: 10 }, (_, index) => `recovery-${index + 1}`),
      } as never
    if (path === '/api/v1/me') return ownerMe as never
    if (path === '/api/v1/version') return devBackendVersion as never
    throw new Error(`Unexpected request ${path}`)
  })
})

afterEach(() => request.mockReset())

async function moveToOwner(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'Welcome to Network Management' })
  await user.type(screen.getByLabelText('Setup token'), 'SETUP-LAB-2026')
  await user.click(screen.getByRole('button', { name: 'Start setup' }))
  await user.click(await screen.findByRole('button', { name: 'Continue' }))
  await screen.findByRole('heading', { name: 'Create the Owner account' })
  await user.type(screen.getByLabelText('Your name'), 'Test Owner')
  await user.type(screen.getByLabelText('Email'), 'owner@example.test')
  await user.type(screen.getByLabelText('Password'), 'LongPassword12!')
  await user.type(screen.getByLabelText('Repeat the password'), 'LongPassword12!')
}

it('maps invalid setup tokens and weak passwords to the correct fields', async () => {
  const user = userEvent.setup()
  const app = renderApp('/setup')
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: true } as never
    if (path === '/api/v1/setup/begin') {
      throw new ApiError(401, { code: 'setup_token_invalid', detail: 'private detail' })
    }
    throw new Error(`Unexpected request ${path}`)
  })
  const firstRender = render(app.element)
  await moveToOwner(user)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  expect(
    await screen.findByText(
      'This setup token is not valid. Check the server log for the current token.',
    ),
  ).toBeInTheDocument()
  expect(screen.queryByText('private detail')).not.toBeInTheDocument()
  firstRender.unmount()

  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: true } as never
    if (path === '/api/v1/setup/begin') {
      throw new ApiError(422, { code: 'password_weak', detail: 'private detail' })
    }
    throw new Error(`Unexpected request ${path}`)
  })
  const second = renderApp('/setup')
  render(second.element)
  await moveToOwner(user)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  expect(
    await screen.findByText('Use at least 12 characters that are not a common password.'),
  ).toBeInTheDocument()
})

it('shows mapped TOTP and expired-pending setup errors', async () => {
  const user = userEvent.setup()
  const app = renderApp('/setup')
  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: true } as never
    if (path === '/api/v1/setup/begin')
      return {
        setup_id: 'pending-1',
        totp_secret: 'JBSWY3DPEHPK3PXP',
        otpauth_uri: totpUri,
      } as never
    if (path === '/api/v1/setup/complete') throw new ApiError(422, { code: 'totp_invalid' })
    throw new Error(`Unexpected request ${path}`)
  })
  const firstRender = render(app.element)
  await moveToOwner(user)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('img', { name: 'QR code for the authenticator app' })
  await user.type(screen.getByLabelText('6-digit code'), '123123')
  await user.click(screen.getByRole('button', { name: 'Verify and continue' }))
  expect(
    await screen.findByText(
      'This code is not correct. Check the time on your phone and try again.',
    ),
  ).toBeInTheDocument()
  firstRender.unmount()

  request.mockImplementation(async (path) => {
    if (path === '/api/v1/setup/status') return { setup_required: true } as never
    if (path === '/api/v1/setup/begin')
      return {
        setup_id: 'pending-1',
        totp_secret: 'JBSWY3DPEHPK3PXP',
        otpauth_uri: totpUri,
      } as never
    if (path === '/api/v1/setup/complete')
      throw new ApiError(410, { code: 'setup_pending_expired' })
    throw new Error(`Unexpected request ${path}`)
  })
  const second = renderApp('/setup')
  render(second.element)
  await moveToOwner(user)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('img', { name: 'QR code for the authenticator app' })
  await user.type(screen.getByLabelText('6-digit code'), '123456')
  await user.click(screen.getByRole('button', { name: 'Verify and continue' }))
  expect(
    await screen.findByText('Setup timed out after 30 minutes. Please enter your details again.'),
  ).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Create the Owner account' })).toBeInTheDocument()
})

it('shows ten recovery codes and keeps Finish disabled until they are saved', async () => {
  const user = userEvent.setup()
  const app = renderApp('/setup')
  render(app.element)
  await moveToOwner(user)
  await user.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByRole('img', { name: 'QR code for the authenticator app' })
  await user.type(screen.getByLabelText('6-digit code'), '123456')
  await user.click(screen.getByRole('button', { name: 'Verify and continue' }))
  expect(await screen.findByText('recovery-10')).toBeInTheDocument()
  const finish = screen.getByRole('button', { name: 'Finish' })
  expect(finish).toBeDisabled()
  await user.click(screen.getByRole('checkbox', { name: 'I have saved these recovery codes' }))
  expect(finish).toBeEnabled()
})
