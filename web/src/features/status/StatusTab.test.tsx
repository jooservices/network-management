import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it, vi } from 'vitest'
import { inventoryHandlers, resetInventoryMocks } from '@/features/inventory/mocks'
import { renderAt, resetSettingsTest } from '@/features/settings/testing/render'
import { ownerMe, viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { nextRuns, parseCron } from './cron'
import { resetStatusMocks, statusHandlers } from './mocks'

const fetchMe = vi.hoisted(() => vi.fn())

vi.mock('@/api/me', async () => {
  const actual = await vi.importActual<typeof import('@/api/me')>('@/api/me')
  return { ...actual, fetchMe }
})
vi.mock('@/api/setup', () => ({
  fetchSetupStatus: vi.fn().mockResolvedValue({ setup_required: false }),
}))

beforeEach(() => {
  resetSettingsTest(fetchMe, ownerMe)
  server.use(...inventoryHandlers, ...statusHandlers)
  resetInventoryMocks()
  resetStatusMocks()
})

const PATH = '/inventory/sample-3?tab=status'

it('shows the state, uptime, checks, incidents, timeline and latency chart', async () => {
  renderAt(PATH)
  expect(await screen.findByRole('heading', { name: 'Current state' })).toBeVisible()
  expect(await screen.findByTestId('uptime-24h')).toHaveTextContent('99.50%')
  expect(screen.getByTestId('uptime-30d')).toHaveTextContent('Not checked yet')
  expect(screen.getByRole('row', { name: /Ping \(ICMP\)/ })).toBeVisible()
  expect(
    await screen.findByRole('group', { name: /State timeline for the last 24 h/ }),
  ).toBeVisible()
  expect(await screen.findByText('No reply to ping')).toBeVisible()
  expect(screen.getByRole('cell', { name: '1 h' })).toBeVisible()
  expect(await screen.findByRole('img', { name: /Ping latency over the last 24 h/ })).toBeVisible()
})

it('shows an error with Retry when the status cannot be read', async () => {
  server.use(
    http.get('/api/v1/nodes/:id/status', () =>
      HttpResponse.json({ title: 'Gone', status: 404 }, { status: 404 }),
    ),
  )
  renderAt(PATH)
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible()
})

it('keeps every control read-only for a Viewer and names the permission', async () => {
  resetSettingsTest(fetchMe, viewerMe)
  renderAt(PATH)
  const row = await screen.findByRole('row', { name: /Ping \(ICMP\)/ })
  expect(within(row).getByRole('switch', { name: 'Ping (ICMP) is critical' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add maintenance window' })).toBeDisabled()
  expect(screen.getAllByText('Requires permission inventory.write').length).toBeGreaterThan(0)
})

it('adds a one-off maintenance window, rejecting an end before the start first', async () => {
  const user = userEvent.setup()
  renderAt(PATH)
  expect(await screen.findByText('No maintenance windows')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Add maintenance window' }))
  const dialog = await screen.findByRole('dialog')
  const start = within(dialog).getByLabelText('Start')
  const end = within(dialog).getByLabelText('End')
  await user.clear(start)
  await user.type(start, '2030-01-01T10:00')
  await user.clear(end)
  await user.type(end, '2030-01-01T09:00')
  await user.click(within(dialog).getByRole('button', { name: 'Save window' }))
  expect(await within(dialog).findByText('End must be after start.')).toBeVisible()
  await user.clear(end)
  await user.type(end, '2030-01-01T11:00')
  await user.click(within(dialog).getByRole('button', { name: 'Save window' }))
  expect(await screen.findByText('Maintenance window saved')).toBeVisible()
  await user.click(screen.getByRole('button', { name: /^Upcoming/ }))
  expect(await screen.findByRole('row', { name: /Cron|2030|Jan/ })).toBeVisible()
})

it('reads cron expressions the way the server does', () => {
  expect(parseCron('0 2 * * 0')).not.toBeNull()
  expect(parseCron('*/15 1-5 * * 1,3')).not.toBeNull()
  expect(parseCron('nonsense')).toBeNull()
  expect(parseCron('61 * * * *')).toBeNull()
  const runs = nextRuns('0 2 * * 0', new Date('2026-11-02T00:00:00Z'), 'UTC', 3)
  expect(runs?.map((d) => d.toISOString())).toEqual([
    '2026-11-08T02:00:00.000Z',
    '2026-11-15T02:00:00.000Z',
    '2026-11-22T02:00:00.000Z',
  ])
  // the same schedule read in another zone lands at another instant
  const hcm = nextRuns('0 2 * * 0', new Date('2026-11-02T00:00:00Z'), 'Asia/Ho_Chi_Minh', 1)
  expect(hcm?.[0]?.toISOString()).toBe('2026-11-07T19:00:00.000Z')
})
