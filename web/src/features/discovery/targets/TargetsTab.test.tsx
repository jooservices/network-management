import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { server } from '@/mocks/server'
import { problemResponse, renderAt, resetMocks } from '../testUtils'

beforeEach(resetMocks)

it('lists targets with schedule in words, last result and enable toggle', async () => {
  renderAt('/discovery')
  const table = await screen.findByRole('table', { name: 'Scan targets' })
  const lab = within(table).getByRole('row', { name: /Lab LAN/ })
  expect(lab).toHaveTextContent('Every 6 hours')
  expect(lab).toHaveTextContent('10.99.1.0/24')
  await waitFor(() => expect(lab).toHaveTextContent('Finished'))
  expect(within(table).getByRole('row', { name: /Server room/ })).toHaveTextContent(
    'Cron 0 2 * * *',
  )
  expect(within(table).getByRole('switch', { name: /Enabled for Lab LAN/ })).toBeChecked()
})

it('shows the loading skeleton first', async () => {
  renderAt('/discovery')
  expect(await screen.findByRole('status')).toBeInTheDocument()
})

it('shows the empty state with a primary action', async () => {
  server.use(http.get('/api/v1/discovery/targets', () => Response.json({ items: [] })))
  renderAt('/discovery')
  expect(await screen.findByText('No networks to scan yet.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Add a network' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Suggested: 10.99.2.0/24' })).toBeVisible()
})

it('shows a plain error with Retry', async () => {
  let fail = true
  server.use(
    http.get('/api/v1/discovery/targets', () =>
      fail ? problemResponse(500, 'internal_error') : Response.json({ items: [] }),
    ),
  )
  renderAt('/discovery')
  expect(await screen.findByText(/Something went wrong on the server/)).toBeVisible()
  expect(screen.queryByText(/internal_error/)).toBeNull()
  fail = false
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('No networks to scan yet.')).toBeVisible()
})

it('creates a target from a suggested network chip and maps server field errors inline', async () => {
  renderAt('/discovery')
  await screen.findByRole('table', { name: 'Scan targets' })
  await userEvent.click(await screen.findByRole('button', { name: 'Suggested: 10.99.2.0/24' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add a network' })
  expect(within(dialog).getByLabelText('Networks (CIDR)')).toHaveValue('10.99.2.0/24')
  await userEvent.type(within(dialog).getByLabelText('Name'), 'Guest wifi')
  await userEvent.clear(within(dialog).getByLabelText('Networks (CIDR)'))
  await userEvent.type(within(dialog).getByLabelText('Networks (CIDR)'), 'not-a-network')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save target' }))
  expect(
    await within(dialog).findByText('That is not a network such as 10.0.0.0/24.'),
  ).toBeVisible()
  await userEvent.clear(within(dialog).getByLabelText('Networks (CIDR)'))
  await userEvent.type(within(dialog).getByLabelText('Networks (CIDR)'), '10.99.2.0/24')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save target' }))
  expect(await screen.findByText('Target saved')).toBeVisible()
  expect(await screen.findByRole('row', { name: /Guest wifi/ })).toBeVisible()
})

it('starts a scan and opens the live view', async () => {
  renderAt('/discovery')
  await userEvent.click(await screen.findByRole('button', { name: 'Run now for Lab LAN' }))
  expect(await screen.findByText('Scan started')).toBeVisible()
  expect(await screen.findByRole('heading', { name: 'Scan of Lab LAN' })).toBeVisible()
  expect(screen.getByRole('progressbar', { name: 'Scan progress' })).toBeVisible()
})

it('explains a run_in_progress conflict in plain words', async () => {
  server.use(
    http.post('/api/v1/discovery/targets/:id/run', () => problemResponse(409, 'run_in_progress')),
    http.get('/api/v1/discovery/targets/:id/runs', () => Response.json({ items: [] })),
  )
  renderAt('/discovery')
  await userEvent.click(await screen.findByRole('button', { name: 'Run now for Lab LAN' }))
  expect(await screen.findByText('A scan of this target is already running.')).toBeVisible()
  expect(screen.queryByText(/run_in_progress/)).toBeNull()
})

it('disables manage and run controls with the permission as the hint', async () => {
  renderAt('/discovery', 'operator')
  await screen.findByRole('table', { name: 'Scan targets' })
  expect(screen.getByRole('button', { name: 'Edit Lab LAN' })).toBeDisabled()
  expect(screen.getAllByText('Requires permission discovery.manage').length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Run now for Lab LAN' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Add by IP' })).toBeVisible()
})

it('lets a viewer read the targets but offers no way to add, scan or change', async () => {
  renderAt('/discovery', 'viewer')
  await screen.findByRole('table', { name: 'Scan targets' })
  expect(screen.queryByRole('button', { name: 'Add by IP' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Edit Lab LAN' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Run now for Lab LAN' })).toBeDisabled()
})
