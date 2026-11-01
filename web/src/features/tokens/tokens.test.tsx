import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { operatorMe, viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { problemResponse, renderAdmin } from '@/test/renderAdmin'
import { resetTokensMock } from './mocks'

beforeEach(() => {
  resetTokensMock()
})

async function openCreate() {
  await userEvent.click(await screen.findByRole('button', { name: 'Create token' }))
  return screen.findByRole('dialog', { name: 'Create an API token' })
}

describe('API tokens tab', () => {
  it('lists tokens with prefix, permissions, scope, last use and expiry', async () => {
    renderAdmin('/users?tab=tokens')
    expect(await screen.findByText('grafana-readonly')).toBeInTheDocument()
    expect(screen.getByText('+1 more')).toBeInTheDocument()
    expect(screen.getByText('Zone: Servers')).toBeInTheDocument()
    expect(screen.getByText('192.0.2.31')).toBeInTheDocument()
    expect(screen.getByText('Expired')).toBeInTheDocument()
    expect(screen.getByText('Never used')).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Owner' })).not.toBeInTheDocument()
  })

  it('shows an empty state with the primary action', async () => {
    server.use(http.get('/api/v1/tokens', () => Response.json({ items: [] })))
    renderAdmin('/users?tab=tokens')
    expect(await screen.findByText('No API tokens yet')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Create token' })).not.toHaveLength(0)
  })

  it('shows an error with Retry', async () => {
    server.use(http.get('/api/v1/tokens', () => problemResponse(500, 'internal_error')))
    renderAdmin('/users?tab=tokens')
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server')
    server.resetHandlers()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('grafana-readonly')).toBeInTheDocument()
  })

  it('explains the missing permission and disables creation', async () => {
    renderAdmin('/users?tab=tokens', { ...operatorMe })
    expect(await screen.findByText('You do not have access')).toBeInTheDocument()
    expect(screen.getAllByText('Requires permission tokens.manage').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Create token' })).toBeDisabled()
  })

  it('adds an Owner column for the all-users toggle', async () => {
    renderAdmin('/users?tab=tokens')
    await screen.findByText('grafana-readonly')
    await userEvent.click(screen.getByLabelText("All users' tokens"))
    expect(await screen.findByText('sam-ansible')).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Owner' })).toBeInTheDocument()
  })

  it('hides the all-users toggle without users.write', async () => {
    renderAdmin('/users?tab=tokens', {
      ...operatorMe,
      permissions: [...operatorMe.permissions, 'tokens.manage'],
    })
    await screen.findByText('grafana-readonly')
    expect(screen.queryByLabelText("All users' tokens")).not.toBeInTheDocument()
  })

  it('revokes after confirmation', async () => {
    renderAdmin('/users?tab=tokens')
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke grafana-readonly' }))
    const dialog = await screen.findByRole('dialog', { name: 'Revoke grafana-readonly?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke token' }))
    expect(await screen.findByText('Token grafana-readonly revoked.')).toBeInTheDocument()
    expect(await screen.findByText('Revoked')).toBeInTheDocument()
  })
})

describe('Create token dialog', () => {
  it('offers only grantable permissions the person holds, in labelled groups', async () => {
    renderAdmin('/users?tab=tokens')
    const dialog = await openCreate()
    expect(within(dialog).getByRole('group', { name: 'Devices' })).toBeInTheDocument()
    expect(within(dialog).getByRole('group', { name: 'Audit' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('node.read')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('vault.admin')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('credential.reveal')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('tokens.manage')).not.toBeInTheDocument()
  })

  it('offers Never only to the Owner', async () => {
    renderAdmin('/users?tab=tokens')
    const dialog = await openCreate()
    expect(within(dialog).getByRole('option', { name: 'Never' })).toBeInTheDocument()
  })

  it('does not offer Never to other roles', async () => {
    renderAdmin('/users?tab=tokens', {
      ...viewerMe,
      permissions: [...viewerMe.permissions, 'tokens.manage', 'users.read'],
    })
    const dialog = await openCreate()
    expect(within(dialog).queryByRole('option', { name: 'Never' })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('option', { name: 'In 1 year' })).toBeInTheDocument()
  })

  it('validates name, permissions and a custom date', async () => {
    renderAdmin('/users?tab=tokens')
    const dialog = await openCreate()
    await userEvent.selectOptions(within(dialog).getByLabelText('Expires'), 'custom')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(within(dialog).getByText('Enter a name of up to 80 characters.')).toBeInTheDocument()
    expect(within(dialog).getByText('Choose at least one permission.')).toBeInTheDocument()
    expect(within(dialog).getByText('Choose a date within the next year.')).toBeInTheDocument()
  })

  it('creates a token and shows the value once with a warning', async () => {
    renderAdmin('/users?tab=tokens')
    const dialog = await openCreate()
    await userEvent.type(within(dialog).getByLabelText('Name'), 'ci-reader')
    await userEvent.click(within(dialog).getByLabelText('node.read'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create token' }))
    const result = await screen.findByRole('dialog', { name: 'Copy your token now' })
    expect(within(result).getByTestId('token-value')).toHaveTextContent(/^nmt_mock/)
    expect(result).toHaveTextContent('Copy this token now. It will not be shown again.')
    expect(result).toHaveTextContent(/curl -H "Authorization: Bearer nmt_mock.*\/api\/v1\/me/)

    await userEvent.click(within(result).getByRole('button', { name: 'I have copied it' }))
    const confirm = await screen.findByRole('dialog', { name: 'Did you copy the token?' })
    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('dialog', { name: 'Copy your token now' })).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    const again = await screen.findByRole('dialog', { name: 'Did you copy the token?' })
    await userEvent.click(within(again).getByRole('button', { name: 'Close without copying' }))
    await waitFor(() => expect(screen.queryByTestId('token-value')).not.toBeInTheDocument())
    expect(await screen.findByText('ci-reader')).toBeInTheDocument()
  })

  it('maps permission_not_held to plain words', async () => {
    server.use(
      http.post('/api/v1/tokens', () =>
        problemResponse(422, 'permission_not_held', [
          { field: 'permissions', code: 'permission_not_held', message: 'raw backend text' },
        ]),
      ),
    )
    renderAdmin('/users?tab=tokens')
    const dialog = await openCreate()
    await userEvent.type(within(dialog).getByLabelText('Name'), 'x')
    await userEvent.click(within(dialog).getByLabelText('node.read'))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create token' }))
    expect(
      await within(dialog).findByText('You can only give a token permissions you have yourself.', {
        selector: '[role="alert"]',
      }),
    ).toBeInTheDocument()
  })
})
