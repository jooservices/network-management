import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { server } from '@/mocks/server'
import { problemResponse, renderAt, resetMocks } from '../testUtils'

beforeEach(resetMocks)

it('shows tabs with counts and the identity guess with a confidence bar', async () => {
  renderAt('/discovery?tab=suggested')
  const tab = await screen.findByRole('tab', { name: /Suggested identities/ })
  await waitFor(() => expect(tab).toHaveTextContent('1'))
  expect(screen.getByRole('tab', { name: /Unrecognised/ })).toHaveTextContent('2')
  expect(screen.getByRole('tab', { name: /Conflicts/ })).toHaveTextContent('1')
  const row = await screen.findByRole('row', { name: /10\.99\.1\.1/ })
  expect(row).toHaveTextContent('DrayTek Vigor 3912S')
  expect(row).toHaveTextContent('92%')
})

it('opens the evidence popover and closes it with Escape', async () => {
  renderAt('/discovery?tab=suggested')
  await userEvent.click(await screen.findByRole('button', { name: 'Evidence for 10.99.1.1' }))
  expect(screen.getByText('snmp.sysDescr: weight 60, model 3912S')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByText('snmp.sysDescr: weight 60, model 3912S')).toBeNull()
})

it('accepts a host with a name, type and zone and confirms in a toast', async () => {
  renderAt('/discovery?tab=suggested')
  await userEvent.click(await screen.findByRole('button', { name: 'Accept 10.99.1.1' }))
  const dialog = await screen.findByRole('dialog', { name: 'Accept 10.99.1.1' })
  expect(within(dialog).getByLabelText('Type')).toHaveValue('router')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add to inventory' }))
  expect(await screen.findByText('Accepted 10.99.1.1 as sim-vigor3912s')).toBeVisible()
  await waitFor(() =>
    expect(
      screen.getByText('Nothing to review. Discovery recognised everything it found.'),
    ).toBeVisible(),
  )
})

it('ignores by MAC and restores from the Ignored tab', async () => {
  renderAt('/discovery?tab=unrecognised')
  await userEvent.click(await screen.findByRole('button', { name: 'Ignore 10.99.1.44' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByLabelText('This MAC address'))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Ignore' }))
  expect(await screen.findByText('Ignored 10.99.1.44')).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: /Ignored/ }))
  await userEvent.click(await screen.findByRole('button', { name: 'Un-ignore 10.99.1.44' }))
  expect(await screen.findByText('10.99.1.44 is back in the queue')).toBeVisible()
})

it('merges into an existing device found by search', async () => {
  renderAt('/discovery?tab=unrecognised')
  await userEvent.click(
    await screen.findByRole('button', { name: 'Merge 10.99.1.44 into a device' }),
  )
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(await within(dialog).findByRole('button', { name: /sim-nas-01/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Merge' }))
  expect(await screen.findByText('Merged 10.99.1.44 into sim-nas-01')).toBeVisible()
})

it('reports partial failures of a bulk accept row by row', async () => {
  server.use(
    http.post('/api/v1/discovery/candidates/cand-3/accept', () =>
      problemResponse(409, 'candidate_ignored'),
    ),
  )
  renderAt('/discovery?tab=unrecognised')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Select all' }))
  await userEvent.click(screen.getByRole('button', { name: /Accept selected/ }))
  const result = await screen.findByRole('dialog', { name: 'Result' })
  expect(result).toHaveTextContent('1 done, 1 failed.')
  expect(result).toHaveTextContent('10.99.1.45: ')
  expect(result).not.toHaveTextContent('candidate_ignored')
})

it('shows the empty state per tab', async () => {
  server.use(
    http.get('/api/v1/discovery/candidates', () =>
      Response.json({
        items: [],
        tab_counts: { unrecognised: 0, suggested: 0, conflicts: 0, ignored: 0 },
      }),
    ),
  )
  renderAt('/discovery?tab=conflicts')
  expect(
    await screen.findByText('Nothing to review. Discovery recognised everything it found.'),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Run a scan' })).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: /Ignored/ }))
  expect(await screen.findByText('No ignored hosts.')).toBeVisible()
})

it('shows a plain error with Retry', async () => {
  server.use(http.get('/api/v1/discovery/candidates', () => problemResponse(500, 'internal_error')))
  renderAt('/discovery?tab=unrecognised')
  expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible()
})

it('lets an operator decide', async () => {
  renderAt('/discovery?tab=unrecognised', 'operator')
  expect(await screen.findByRole('button', { name: 'Accept 10.99.1.44' })).toBeEnabled()
})
