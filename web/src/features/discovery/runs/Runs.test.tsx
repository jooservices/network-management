import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, expect, it, vi } from 'vitest'
import { server } from '@/mocks/server'
import { problemResponse, renderAt, resetMocks } from '../testUtils'

beforeEach(resetMocks)

it('lists run history and filters by result', async () => {
  renderAt('/discovery?tab=runs')
  const table = await screen.findByRole('table', { name: 'Scan history' })
  expect(within(table).getAllByRole('row')).toHaveLength(3)
  await userEvent.selectOptions(screen.getByLabelText('Result'), 'failed')
  expect(within(table).getAllByRole('row')).toHaveLength(2)
  await userEvent.selectOptions(screen.getByLabelText('Result'), 'running')
  expect(await screen.findByText('No scans match')).toBeVisible()
})

it('shows the empty history with a way to start', async () => {
  server.use(http.get('/api/v1/discovery/targets/:id/runs', () => Response.json({ items: [] })))
  renderAt('/discovery?tab=runs')
  expect(await screen.findByText('No scans yet.')).toBeVisible()
  expect(screen.getByRole('link', { name: 'Run now' })).toBeVisible()
})

it('shows "Add a network" when there are no targets at all', async () => {
  server.use(http.get('/api/v1/discovery/targets', () => Response.json({ items: [] })))
  renderAt('/discovery?tab=runs')
  expect(await screen.findByText('No scans yet.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Add a network' })).toBeVisible()
})

it('shows an error with Retry for the history', async () => {
  server.use(
    http.get('/api/v1/discovery/targets/:id/runs', () => problemResponse(500, 'internal_error')),
  )
  renderAt('/discovery?tab=runs')
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible()
})

it('shows run detail with plain failure messages and a details toggle for unknown codes', async () => {
  renderAt('/discovery?run=run-failed')
  expect(await screen.findByText('The scan failed.')).toBeVisible()
  expect(await screen.findByText(/rejected the SNMP credentials/)).toBeVisible()
  expect(screen.getByText(/No credential profile applies/)).toBeVisible()
  expect(screen.getByText('Something went wrong with this host')).toBeVisible()
  expect(screen.queryByText('mystery_code')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Details' }))
  expect(screen.getByText('mystery_code')).toBeVisible()
  expect(screen.getByText('SNMP is switched off on 2 hosts')).toBeVisible()
})

it('filters the hosts of a run by outcome', async () => {
  renderAt('/discovery?run=run-done')
  const table = await screen.findByRole('table', { name: 'Hosts found by this scan' })
  expect(within(table).getAllByRole('row')).toHaveLength(5)
  await userEvent.selectOptions(screen.getByLabelText('Show'), 'failed')
  expect(within(table).getAllByRole('row')).toHaveLength(2)
  expect(within(table).getByText(/did not answer SNMP/)).toBeVisible()
})

it('follows a live run to completion with a progress bar', async () => {
  renderAt('/discovery')
  await userEvent.click(await screen.findByRole('button', { name: 'Run now for Lab LAN' }))
  const bar = await screen.findByRole('progressbar', { name: 'Scan progress' })
  expect(bar).toHaveAttribute('aria-valuemin', '0')
  expect(await screen.findByText('The scan finished.', {}, { timeout: 15000 })).toBeVisible()
  expect(screen.getByRole('progressbar', { name: 'Scan progress' })).toHaveAttribute(
    'aria-valuenow',
    '100',
  )
}, 20000)

it('cancels a live run after confirmation', async () => {
  renderAt('/discovery')
  await userEvent.click(await screen.findByRole('button', { name: 'Run now for Lab LAN' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Cancel scan' }))
  const confirm = await screen.findByRole('dialog', { name: 'Cancel this scan?' })
  expect(confirm).toHaveTextContent('Cancel this scan? Hosts found so far are kept.')
  await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel scan' }))
  expect(
    await screen.findByText('The scan was cancelled. Hosts found so far are kept.'),
  ).toBeVisible()
})

it('lets the Owner download a snapshot and tells an operator only the Owner can', async () => {
  const created = vi.fn(() => 'blob:x')
  Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() })
  renderAt('/discovery?run=run-done')
  await userEvent.click(await screen.findByRole('button', { name: 'Evidence for 10.99.1.1' }))
  const drawer = await screen.findByRole('dialog', { name: 'Evidence for 10.99.1.1' })
  expect(drawer).toHaveTextContent('snmp-lab')
  await userEvent.click(within(drawer).getByRole('button', { name: 'Download snapshot' }))
  await waitFor(() => expect(created).toHaveBeenCalled())
  expect(await screen.findByText('Snapshot downloaded')).toBeVisible()
  await userEvent.click(within(drawer).getByRole('button', { name: 'Close' }))
  await userEvent.click(screen.getByRole('button', { name: 'Evidence for 10.99.1.20' }))
  await userEvent.click(await screen.findByRole('button', { name: 'Download snapshot' }))
  expect(
    await screen.findByText('This snapshot has expired (only the last 5 runs are kept)'),
  ).toBeVisible()
})

it('disables the snapshot download for an operator with the reason', async () => {
  renderAt('/discovery?run=run-done', 'operator')
  await userEvent.click(await screen.findByRole('button', { name: 'Evidence for 10.99.1.1' }))
  expect(await screen.findByRole('button', { name: 'Download snapshot' })).toBeDisabled()
  expect(screen.getByText('Only the Owner can download raw snapshots')).toBeVisible()
})
