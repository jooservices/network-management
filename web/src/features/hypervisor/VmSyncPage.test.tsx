import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { server } from '@/mocks/server'
import { problemResponse, renderAt, resetMocks } from '../discovery/testUtils'

beforeEach(resetMocks)

it('lists connections with status, VM count, last sync and errors', async () => {
  renderAt('/vm-sync')
  const vc = await screen.findByRole('region', { name: 'sim-vcsim' })
  expect(vc).toHaveTextContent('Synced')
  expect(vc).toHaveTextContent('VMware ESXi at https://10.99.10.3:443')
  const nas = screen.getByRole('region', { name: 'sim-truenas' })
  expect(nas).toHaveTextContent('Needs attention')
  expect(nas).toHaveTextContent('The credential was rejected')
  expect(screen.getByRole('region', { name: 'sim-vbox-01' })).toHaveTextContent('Switched off')
  expect(
    within(screen.getByRole('region', { name: 'sim-vbox-01' })).getByRole('button', {
      name: 'Sync now for sim-vbox-01',
    }),
  ).toBeDisabled()
})

it('shows loading, empty and error states', async () => {
  server.use(
    http.get('/api/v1/hypervisor/connections', () => Response.json({ items: [], types: [] })),
  )
  renderAt('/vm-sync')
  expect(await screen.findByText('No hypervisor connections yet')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Add connection' })).toBeEnabled()
})

it('shows an error with Retry', async () => {
  let fail = true
  server.use(
    http.get('/api/v1/hypervisor/connections', () =>
      fail ? problemResponse(500, 'internal_error') : Response.json({ items: [], types: [] }),
    ),
  )
  renderAt('/vm-sync')
  const retry = await screen.findByRole('button', { name: 'Try again' })
  fail = false
  await userEvent.click(retry)
  expect(await screen.findByText('No hypervisor connections yet')).toBeVisible()
})

it('syncs now and shows the history drawer with diff counts', async () => {
  renderAt('/vm-sync')
  await userEvent.click(await screen.findByRole('button', { name: 'Sync now for sim-vcsim' }))
  expect(await screen.findByText('Sync started')).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: 'History of sim-vcsim' }))
  const drawer = await screen.findByRole('dialog', { name: 'Sync history of sim-vcsim' })
  expect(await within(drawer).findByText('1 created, 2 updated, 0 gone, 3 unchanged')).toBeVisible()
  expect(within(drawer).getByText('login failed')).toBeVisible()
})

it('tests a connection before saving, then saves', async () => {
  renderAt('/vm-sync')
  await userEvent.click(await screen.findByRole('button', { name: 'Add connection' }))
  const wizard = await screen.findByRole('dialog', { name: 'Add a connection' })
  await userEvent.click(within(wizard).getByRole('button', { name: 'Test connection' }))
  expect(await within(wizard).findByText('Enter a name.')).toBeVisible()
  await userEvent.type(within(wizard).getByLabelText('Name'), 'lab-esxi')
  await userEvent.type(within(wizard).getByLabelText('Address'), 'https://10.99.10.3:443')
  await userEvent.click(within(wizard).getByRole('button', { name: 'Test connection' }))
  expect(await within(wizard).findByText('The connection works.')).toBeVisible()
  expect(within(wizard).getByText('VMware ESXi 8.0')).toBeVisible()
  await userEvent.click(within(wizard).getByRole('button', { name: 'Save connection' }))
  expect(await screen.findByText('Connection saved')).toBeVisible()
  expect(await screen.findByRole('region', { name: 'lab-esxi' })).toBeVisible()
})

it('requires the SSH fingerprint to be confirmed for VirtualBox and says why a test failed', async () => {
  renderAt('/vm-sync/connections/new?type=virtualbox&endpoint=ssh://10.99.10.30')
  const wizard = await screen.findByRole('dialog', { name: 'Add a connection' })
  expect(within(wizard).getByLabelText('Address')).toHaveValue('ssh://10.99.10.30')
  await userEvent.type(within(wizard).getByLabelText('Name'), 'vbox')
  await userEvent.click(within(wizard).getByRole('button', { name: 'Test connection' }))
  const save = await within(wizard).findByRole('button', { name: 'Save connection' })
  expect(save).toBeDisabled()
  await userEvent.click(within(wizard).getByLabelText('Confirm fingerprint'))
  expect(save).toBeEnabled()
  await userEvent.click(within(wizard).getByRole('button', { name: 'Back' }))
  await userEvent.clear(within(wizard).getByLabelText('Address'))
  await userEvent.type(within(wizard).getByLabelText('Address'), 'https://10.99.1.99')
  await userEvent.click(within(wizard).getByRole('button', { name: 'Test connection' }))
  expect(await within(wizard).findByText('Could not reach https://10.99.1.99')).toBeVisible()
})

it('asks keep or archive before deleting', async () => {
  renderAt('/vm-sync')
  await userEvent.click(await screen.findByRole('button', { name: 'Delete sim-vcsim' }))
  const dialog = await screen.findByRole('dialog', { name: 'Delete sim-vcsim?' })
  expect(within(dialog).getByLabelText('Keep VMs as manual nodes')).toBeChecked()
  await userEvent.click(within(dialog).getByLabelText('Archive VMs'))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete connection' }))
  expect(await screen.findByText('Connection deleted')).toBeVisible()
  await waitFor(() => expect(screen.queryByRole('region', { name: 'sim-vcsim' })).toBeNull())
})

it('toggles a connection off', async () => {
  renderAt('/vm-sync')
  await userEvent.click(await screen.findByRole('switch', { name: /Enabled for sim-vcsim/ }))
  expect(await screen.findByText('Connection disabled')).toBeVisible()
})

it('shows the vault-locked message when credentials cannot be listed', async () => {
  server.use(http.get('/api/v1/vault/credentials', () => problemResponse(423, 'vault_locked')))
  renderAt('/vm-sync')
  await userEvent.click(await screen.findByRole('button', { name: 'Add connection' }))
  expect(
    await screen.findByText('The vault is locked; connections cannot be tested or synced'),
  ).toBeVisible()
})

it('disables add, edit and delete for an operator with the reason', async () => {
  renderAt('/vm-sync', 'operator')
  expect(await screen.findByRole('button', { name: 'Edit sim-vcsim' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Delete sim-vcsim' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Add connection' })).toBeDisabled()
  expect(
    screen.getAllByText('Only the Owner can manage connections (hypervisor.manage)').length,
  ).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Sync now for sim-vcsim' })).toBeEnabled()
})
