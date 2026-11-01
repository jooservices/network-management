import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it } from 'vitest'
import { renderAt, resetMocks } from '../testUtils'

beforeEach(resetMocks)

async function openDialog() {
  renderAt('/discovery')
  await userEvent.click(await screen.findByRole('button', { name: 'Add by IP' }))
  return screen.findByRole('dialog', { name: 'Add by IP' })
}

it('starts empty with the hint', async () => {
  const dialog = await openDialog()
  expect(within(dialog).getByText('Type an IP address or hostname')).toBeVisible()
})

it('validates an empty address and an invalid one inline', async () => {
  const dialog = await openDialog()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Identify' }))
  expect(within(dialog).getAllByText('Type an IP address or hostname').length).toBeGreaterThan(0)
  await userEvent.type(within(dialog).getByLabelText('IP address'), 'abc')
  await userEvent.keyboard('{Enter}')
  expect(await within(dialog).findByText('Enter an IPv4 address.')).toBeVisible()
})

it('explains an unreachable host in words and offers Retry', async () => {
  const dialog = await openDialog()
  await userEvent.type(within(dialog).getByLabelText('IP address'), '10.99.9.9')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Identify' }))
  expect(
    await within(dialog).findByText(/10\.99\.9\.9 did not answer ping or any probed port/),
  ).toBeVisible()
  expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeVisible()
})

it('shows the identification result with steps and accepts it', async () => {
  const dialog = await openDialog()
  await userEvent.type(within(dialog).getByLabelText('IP address'), '10.99.1.2')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Identify' }))
  const result = await within(dialog).findByRole('region', { name: 'Identification result' })
  expect(result).toHaveTextContent('DrayTek Vigor 3912S')
  expect(within(dialog).getByRole('list', { name: 'Identification steps' })).toHaveTextContent(
    'Done',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Accept' }))
  expect(await screen.findByText('Saved sim-vigor3912s')).toBeVisible()
})
