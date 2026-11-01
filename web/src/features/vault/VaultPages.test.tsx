import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { HttpResponse, http } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { vaultHandlers, vaultMockState } from '@/mocks/vault'
import { renderApp } from '@/test/renderApp'

// The settings screens mock GET /vault/status too; in these tests the vault page's own handlers must answer.
beforeEach(() => server.use(...vaultHandlers))

it('unlocks the Vault, keeps URL filters in sync and never caches a revealed secret', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault')
  render(app.element)
  expect(await screen.findByRole('heading', { name: 'The vault is locked' })).toBeInTheDocument()
  await user.type(screen.getByLabelText('Authenticator code'), '123456')
  await user.click(screen.getByRole('button', { name: 'Unlock vault' }))
  expect(await screen.findByRole('cell', { name: 'Admin SSH' })).toBeInTheDocument()

  await user.selectOptions(screen.getByLabelText('Health'), 'reused')
  await waitFor(() => expect(app.router.state.location.searchStr).toContain('health=reused'))
  expect(screen.getByRole('cell', { name: 'Web admin' })).toBeInTheDocument()
  expect(screen.queryByRole('cell', { name: 'Admin SSH' })).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Clear filters' }))
  const row = screen.getByRole('row', { name: /Admin SSH/ })
  await user.click(within(row).getByRole('button', { name: 'Reveal' }))
  const dialog = screen.getByRole('dialog', { name: 'Reveal secret' })
  await user.type(screen.getByLabelText(/Reason/), 'Ticket review for firmware')
  await user.click(within(dialog).getByRole('button', { name: 'Reveal secret' }))
  await screen.findByText('Confirm your identity with a fresh authenticator code.')
  await user.type(screen.getByLabelText('Authenticator code'), '123456')
  await user.click(within(dialog).getByRole('button', { name: 'Reveal secret' }))
  const revealed = await screen.findByTestId('revealed-c1')
  const secret = (revealed as HTMLInputElement).value
  expect(secret).toMatch(/^sample-/)
  expect(JSON.stringify(app.queryClient.getQueryCache().getAll())).not.toContain(secret)
  expect(JSON.stringify(app.queryClient.getMutationCache().getAll())).not.toContain(secret)
})

it('prompts for an unlock code when credentials answer with 423 vault_locked', async () => {
  server.use(
    http.get('/api/v1/vault/status', () => HttpResponse.json({ unlocked: true })),
    http.get('/api/v1/vault/credentials', () => {
      if (vaultMockState.unlocked) return HttpResponse.json(vaultMockState.credentials)
      return HttpResponse.json(
        { type: 'about:blank', status: 423, title: 'Vault is locked', code: 'vault_locked' },
        { status: 423, headers: { 'content-type': 'application/problem+json' } },
      )
    }),
  )
  const user = userEvent.setup()
  const app = renderApp('/vault')
  render(app.element)
  expect(await screen.findByRole('heading', { name: 'The vault is locked' })).toBeInTheDocument()
  await user.type(screen.getByLabelText('Authenticator code'), '123456')
  await user.click(screen.getByRole('button', { name: 'Unlock vault' }))
  expect(await screen.findByRole('cell', { name: 'Admin SSH' })).toBeInTheDocument()
})

it('shows only labels and kinds to a viewer on the node credentials route', async () => {
  server.use(http.get('/api/v1/me', () => HttpResponse.json(viewerMe)))
  const app = renderApp('/vault/node/n1')
  render(app.element)
  expect(await screen.findByRole('cell', { name: 'Admin SSH' })).toBeInTheDocument()
  expect(screen.getByRole('cell', { name: 'SSH' })).toBeInTheDocument()
  expect(screen.queryByRole('columnheader', { name: 'Username' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Reveal' })).not.toBeInTheDocument()
})

it('shows metadata-only versions and restores an earlier version for the Owner', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault/node/n1')
  render(app.element)
  const row = await screen.findByRole('row', { name: /Admin SSH/ })
  await user.click(within(row).getByRole('button', { name: 'Version history' }))
  const drawer = screen.getByRole('dialog', { name: 'Version history for Admin SSH' })
  expect(
    within(drawer).getByText(
      'History contains metadata only. Secret values are never available here.',
    ),
  ).toBeInTheDocument()
  await user.click(within(drawer).getByRole('button', { name: 'Restore version' }))
  expect(await screen.findByText('Version restored')).toBeInTheDocument()
  expect(JSON.stringify(app.queryClient.getQueryCache().getAll())).not.toMatch(/sample-/)
})

it('requires a typed delete confirmation and explains a profile conflict', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault/node/n2')
  render(app.element)
  const row = await screen.findByRole('row', { name: /SNMPv3 monitor/ })
  await user.click(within(row).getByRole('button', { name: 'Delete credential' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete credential SNMPv3 monitor?' })
  expect(
    within(dialog).getByText('It is hidden at once and destroyed after 30 days.'),
  ).toBeInTheDocument()
  const confirm = within(dialog).getByRole('button', { name: 'Delete credential' })
  expect(confirm).toBeDisabled()
  await user.type(within(dialog).getByLabelText('Type SNMPv3 monitor to confirm'), 'SNMPv3 monitor')
  await user.click(confirm)
  expect(
    await screen.findByText('This credential is used by the profile snmp-v3-readonly.'),
  ).toBeInTheDocument()
  expect(JSON.stringify(app.queryClient.getQueryCache().getAll())).not.toMatch(/sample-/)
})

it('shows the public community warning and saves a credential profile', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault/profiles')
  render(app.element)
  expect(await screen.findByText('ssh-ops')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Add profile' }))
  await user.selectOptions(screen.getByLabelText('Protocol'), 'snmp-v2c')
  await user.type(screen.getByLabelText('Name'), 'lab-public-test')
  await user.type(screen.getByLabelText('Username'), 'public')
  await user.type(screen.getByLabelText('Community string'), 'private-community-value')
  expect(
    screen.getByText(
      'The public community is widely known and leaves SNMP v2c devices exposed. Set a private community string before saving.',
    ),
  ).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Save profile' }))
  expect(await screen.findByText('Profile saved')).toBeInTheDocument()
  expect(screen.getByText('lab-public-test')).toBeInTheDocument()
  expect(JSON.stringify(app.queryClient.getQueryCache().getAll())).not.toContain(
    'private-community-value',
  )
})

it('keeps SNMP v3 profile secrets empty when editing', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault/profiles')
  render(app.element)
  const group = await screen.findByRole('region', { name: 'SNMP v3' })
  await user.click(within(group).getByRole('button', { name: 'Edit profile' }))
  expect(screen.getByRole('dialog', { name: 'Edit automation profile' })).toBeInTheDocument()
  expect(screen.getByLabelText('Authentication secret')).toHaveValue('')
  expect(screen.getByLabelText('Privacy secret')).toHaveValue('')
  expect(screen.getAllByText('Leave empty to keep the current secret.')).toHaveLength(2)
})

it('shows the device empty state and a permission hint to a read-only viewer', async () => {
  server.use(
    http.get('/api/v1/me', () => HttpResponse.json(viewerMe)),
    http.get('/api/v1/nodes/:nodeId/credentials', () => HttpResponse.json([])),
  )
  const app = renderApp('/vault/node/n1')
  render(app.element)
  expect(
    await screen.findByRole('heading', { name: 'No credentials for this device yet' }),
  ).toBeInTheDocument()
  const addButtons = screen.getAllByRole('button', { name: 'Add credential' })
  expect(addButtons).toHaveLength(2)
  addButtons.forEach((add) => {
    expect(add).toBeDisabled()
    expect(add.parentElement).toHaveAttribute('title', 'Requires permission vault.write')
  })
})

it('shows a plain retry error and recovers when the credential request succeeds', async () => {
  let attempts = 0
  server.use(
    http.get('/api/v1/nodes/:nodeId/credentials', () => {
      attempts += 1
      if (attempts === 1) {
        return HttpResponse.json(
          { type: 'about:blank', status: 500, title: 'Server error', code: 'internal_error' },
          {
            status: 500,
            headers: { 'content-type': 'application/problem+json', 'X-Request-ID': 'vault-500' },
          },
        )
      }
      return HttpResponse.json([])
    }),
  )
  const user = userEvent.setup()
  const app = renderApp('/vault/node/n1')
  render(app.element)
  expect(
    await screen.findByText('Something went wrong on the server. Request id vault-500.'),
  ).toBeInTheDocument()
  expect(screen.queryByText('internal_error')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(
    await screen.findByRole('heading', { name: 'No credentials for this device yet' }),
  ).toBeInTheDocument()
  expect(app.queryClient.getQueryCache().getAll().length).toBeGreaterThan(0)
})

it('shows the locked-key banner and disables profile changes', async () => {
  server.use(
    http.get('/api/v1/vault/profiles', () =>
      HttpResponse.json(
        {
          type: 'about:blank',
          status: 503,
          title: 'Vault unavailable',
          code: 'vault_locked',
          vaultLocked: true,
        },
        { status: 503, headers: { 'content-type': 'application/problem+json' } },
      ),
    ),
  )
  const app = renderApp('/vault/profiles')
  render(app.element)
  expect(
    await screen.findByText(
      'Vault is locked: the key file is missing on the server. See docs/ops/vault.md',
    ),
  ).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add profile' })).toBeDisabled()
  expect(
    app.queryClient
      .getQueryCache()
      .getAll()
      .some((query) => query.state.status === 'error'),
  ).toBe(true)
})

it('saves keyboard initiated profile reordering within the protocol group', async () => {
  const user = userEvent.setup()
  const app = renderApp('/vault/profiles')
  render(app.element)
  expect(await screen.findByText('ssh-ops')).toBeInTheDocument()
  const move = screen.getByRole('button', { name: 'Move ssh-breakglass earlier' })
  move.focus()
  await user.keyboard('{Enter}')
  await screen.findByText('Order saved')
  const group = screen.getByRole('region', { name: 'SSH' })
  expect(group.querySelectorAll('strong')[0]).toHaveTextContent('ssh-breakglass')
  expect(group.querySelectorAll('strong')[1]).toHaveTextContent('ssh-ops')
  expect(
    app.queryClient
      .getQueryCache()
      .getAll()
      .some((query) => query.queryKey[1] === 'profiles'),
  ).toBe(true)
})
