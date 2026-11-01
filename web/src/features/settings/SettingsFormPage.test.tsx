import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it, vi } from 'vitest'
import { operatorMe, ownerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { renderAt, resetSettingsTest } from './testing/render'

const fetchMe = vi.hoisted(() => vi.fn())

vi.mock('@/api/me', async () => {
  const actual = await vi.importActual<typeof import('@/api/me')>('@/api/me')
  return { ...actual, fetchMe }
})
vi.mock('@/api/setup', () => ({
  fetchSetupStatus: vi.fn().mockResolvedValue({ setup_required: false }),
}))

beforeEach(() => resetSettingsTest(fetchMe, ownerMe))

it('renders sections from the registry with ranges and the server-config note', async () => {
  renderAt('/settings')
  expect(await screen.findByRole('heading', { name: 'Status' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Organisation' })).toBeInTheDocument()
  const interval = screen.getByLabelText('Interval seconds')
  expect(interval).toHaveValue(30)
  expect(interval).toHaveAccessibleDescription(/From 10 to 600 s\./)
  const pinned = screen.getByTestId('setting-retention.metrics_days')
  expect(within(pinned).getByText('Set by server config')).toBeInTheDocument()
  expect(within(pinned).getByLabelText('Metrics days')).toBeDisabled()
})

it('validates the range, saves a changed value and shows a toast', async () => {
  const user = userEvent.setup()
  renderAt('/settings')
  const input = await screen.findByLabelText('Interval seconds')
  await user.clear(input)
  await user.type(input, '5')
  expect(await screen.findByText('Enter a number from 10 to 600.')).toBeInTheDocument()
  await user.clear(input)
  await user.type(input, '45')
  const card = screen.getByTestId('section-status')
  expect(within(card).getByText('Unsaved changes')).toBeInTheDocument()
  await user.click(within(card).getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Settings saved')).toBeInTheDocument()
  await waitFor(() => expect(within(card).getByText('Changed')).toBeInTheDocument())
  expect(screen.getByLabelText('Interval seconds')).toHaveValue(45)
})

it('maps a 422 message to the field', async () => {
  server.use(
    http.patch('/api/v1/settings', () =>
      HttpResponse.json(
        {
          title: 'The request has invalid fields',
          status: 422,
          errors: [
            {
              field: 'values.status.interval_seconds',
              code: 'invalid_value',
              message: 'Too fast for this server.',
            },
          ],
        },
        { status: 422, headers: { 'content-type': 'application/problem+json' } },
      ),
    ),
  )
  const user = userEvent.setup()
  renderAt('/settings')
  const input = await screen.findByLabelText('Interval seconds')
  await user.clear(input)
  await user.type(input, '50')
  await user.click(
    within(screen.getByTestId('section-status')).getByRole('button', { name: 'Save' }),
  )
  expect(await screen.findByText('Too fast for this server.')).toBeInTheDocument()
})

it('resets a custom value to its default after confirmation', async () => {
  localStorage.setItem('nm-mock-settings', JSON.stringify({ 'status.interval_seconds': 90 }))
  const user = userEvent.setup()
  renderAt('/settings')
  expect(await screen.findByLabelText('Interval seconds')).toHaveValue(90)
  await user.click(screen.getByRole('button', { name: 'Reset to default: Interval seconds' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('The value goes back to 30 s.')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Reset to default' }))
  await waitFor(() => expect(screen.getByLabelText('Interval seconds')).toHaveValue(30))
  expect(JSON.parse(localStorage.getItem('nm-mock-settings') ?? '{}')).toEqual({})
})

it('asks before leaving with unsaved changes', async () => {
  const user = userEvent.setup()
  renderAt('/settings')
  const input = await screen.findByLabelText('Interval seconds')
  await user.type(input, '1')
  await user.click(screen.getByRole('link', { name: 'About' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('You have unsaved changes. Leave anyway?')).toBeInTheDocument()
  await user.click(within(dialog).getByRole('button', { name: 'Leave' }))
  expect(await screen.findByRole('heading', { name: 'About' })).toBeInTheDocument()
})

it('shows loading and then an error with a retry', async () => {
  let fail = true
  server.use(
    http.get('/api/v1/settings', () =>
      fail
        ? HttpResponse.json(
            { status: 500 },
            {
              status: 500,
              headers: { 'X-Request-ID': 'req-77', 'content-type': 'application/problem+json' },
            },
          )
        : HttpResponse.json({ sections: [] }),
    ),
  )
  const user = userEvent.setup()
  renderAt('/settings')
  expect(await screen.findByText(/Request id req-77/)).toBeInTheDocument()
  fail = false
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('No settings are available')).toBeInTheDocument()
})

it('is read-only for an Operator', async () => {
  resetSettingsTest(fetchMe, operatorMe)
  renderAt('/settings')
  const input = await screen.findByLabelText('Interval seconds')
  expect(input).toBeDisabled()
  expect(screen.getAllByText(/Requires permission settings.write/).length).toBeGreaterThan(0)
  expect(
    within(screen.getByTestId('section-status')).getByRole('button', { name: 'Save' }),
  ).toBeDisabled()
})

it('clears the field message once the value is fixed after a failed Save', async () => {
  const user = userEvent.setup()
  renderAt('/settings')
  const input = await screen.findByLabelText('Interval seconds')
  const card = screen.getByTestId('section-status')
  await user.clear(input)
  await user.type(input, '5')
  await user.click(within(card).getByRole('button', { name: 'Save' }))
  expect(await within(card).findByText('Enter a number from 10 to 600.')).toBeInTheDocument()
  await user.clear(input)
  await user.type(input, '45')
  await waitFor(() => expect(within(card).queryByRole('alert')).not.toBeInTheDocument())
})
