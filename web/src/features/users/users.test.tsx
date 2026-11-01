import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { operatorMe, ownerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { problemResponse, renderAdmin } from '@/test/renderAdmin'
import { resetUsersMock } from './mocks'

beforeEach(() => {
  resetUsersMock()
})

describe('People tab', () => {
  it('lists people with role, scope, state and two-factor badges', async () => {
    renderAdmin('/users')
    expect(await screen.findByText('Sam Okafor')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Users & tokens' })).toBeInTheDocument()
    expect(screen.getByText('Zone: Servers')).toBeInTheDocument()
    expect(screen.getAllByText('Not enrolled').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Invited').length).toBeGreaterThan(1)
    expect(screen.getAllByText('Disabled').length).toBeGreaterThan(1)
    expect(screen.getByText('Never')).toBeInTheDocument()
  })

  it('shows the loading skeleton first', async () => {
    renderAdmin('/users')
    expect(await screen.findAllByText('Loading')).not.toHaveLength(0)
    await screen.findByText('Sam Okafor')
  })

  it('shows the empty state when only the Owner exists', async () => {
    server.use(
      http.get('/api/v1/users', () =>
        HttpResponse.json({
          items: [
            {
              id: ownerMe.id,
              email: ownerMe.email,
              display_name: ownerMe.display_name,
              state: 'active',
              totp_enabled: true,
              role: 'Owner',
              scope: 'all',
              last_sign_in_at: null,
            },
          ],
        }),
      ),
    )
    renderAdmin('/users')
    expect(await screen.findByText('Only you have access')).toBeInTheDocument()
    expect(screen.getByText('Invite an Operator or a Viewer.')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Invite user' })).not.toHaveLength(0)
  })

  it('filters by search text kept in the URL and clears them', async () => {
    renderAdmin('/users?q=zzz')
    expect(await screen.findByText('No users match these filters')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('Sam Okafor')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('writes the state filter to the URL', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.selectOptions(screen.getByLabelText('State'), 'disabled')
    expect(window.location.search).toBe('?state=disabled')
    expect(screen.queryByText('Sam Okafor')).not.toBeInTheDocument()
    expect(screen.getByText('Old Account')).toBeInTheDocument()
  })

  it('shows a plain error with Retry', async () => {
    server.use(http.get('/api/v1/users', () => problemResponse(500, 'internal_error')))
    renderAdmin('/users')
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server')
    server.resetHandlers()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Sam Okafor')).toBeInTheDocument()
  })

  it('disables write actions with a hint when users.write is missing', async () => {
    renderAdmin('/users', operatorMe)
    expect(
      await screen.findByText('You can see who has access. Only Owners can change it.'),
    ).toBeVisible()
    const edit = await screen.findByRole('button', { name: 'Edit Viet Vu' })
    expect(edit).toBeDisabled()
    expect(screen.getAllByText('Requires permission users.write').length).toBeGreaterThan(0)
  })

  it('invites a person and shows the one-time link', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite a user' })
    await userEvent.type(within(dialog).getByLabelText('Email'), 'new@example.test')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'New Person')
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'Operator')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invitation' }))
    const done = await screen.findByRole('dialog', { name: 'Invitation ready' })
    expect(within(done).getByTestId('invite-link')).toHaveTextContent(
      /\/accept-invite\?token=invite-\d+-mock-token/,
    )
    expect(done).toHaveTextContent('Valid for 7 days')
    expect(within(done).getByRole('button', { name: /Copy link/ })).toBeInTheDocument()
    expect(await screen.findByText('Invitation created for new@example.test.')).toBeInTheDocument()
  })

  it('validates the invite form before sending', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite a user' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invitation' }))
    expect(within(dialog).getByText('Enter a valid email address.')).toBeInTheDocument()
    expect(within(dialog).getByText('Enter a name.')).toBeInTheDocument()
  })

  it('maps email_taken to the email field', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite a user' })
    await userEvent.type(within(dialog).getByLabelText('Email'), 'sam@example.test')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Sam Again')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invitation' }))
    expect(await within(dialog).findByText('A user with this email already exists.')).toBeVisible()
  })

  it('requires a zone when the scope is a zone', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }))
    const dialog = await screen.findByRole('dialog', { name: 'Invite a user' })
    await userEvent.type(within(dialog).getByLabelText('Email'), 'z@example.test')
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Zed')
    await userEvent.selectOptions(within(dialog).getByLabelText('Scope'), 'zone')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create invitation' }))
    expect(within(dialog).getByText('Choose a zone.')).toBeInTheDocument()
  })

  it('edits role and scope', async () => {
    renderAdmin('/users')
    await screen.findByText('Priya Nair')
    await userEvent.click(screen.getByRole('button', { name: 'Edit Priya Nair' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit Priya Nair' })
    await userEvent.selectOptions(within(dialog).getByLabelText('Role'), 'Operator')
    await userEvent.selectOptions(within(dialog).getByLabelText('Scope'), 'all')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Priya Nair updated.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getAllByText('Operator').length).toBeGreaterThan(1)
  })

  it('disables and enables a person after confirmation', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Disable Sam Okafor' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disable Sam Okafor?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await screen.findByText('Sam Okafor disabled.')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Enable Sam Okafor' })).toBeInTheDocument()
  })

  it('explains last_owner inside the dialog', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Disable Viet Vu' }))
    const dialog = await screen.findByRole('dialog', { name: 'Disable Viet Vu?' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Disable' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'At least one active Owner must remain.',
    )
  })

  it('needs the typed email before resetting two-factor', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Reset two-factor for Sam Okafor' }))
    const dialog = await screen.findByRole('dialog', { name: 'Reset two-factor for Sam Okafor?' })
    const confirm = within(dialog).getByRole('button', { name: 'Reset two-factor' })
    expect(confirm).toBeDisabled()
    await userEvent.type(within(dialog).getByRole('textbox'), 'sam@example.test')
    expect(confirm).toBeEnabled()
    await userEvent.click(confirm)
    expect(await screen.findByText('Two-factor reset for Sam Okafor.')).toBeInTheDocument()
  })

  it('closes a dialog with Escape', async () => {
    renderAdmin('/users')
    await screen.findByText('Sam Okafor')
    await userEvent.click(screen.getByRole('button', { name: 'Invite user' }))
    await screen.findByRole('dialog', { name: 'Invite a user' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

describe('Roles tab', () => {
  it('lists each role with its permissions', async () => {
    renderAdmin('/users?tab=roles')
    expect(await screen.findByRole('heading', { name: 'Operator' })).toBeInTheDocument()
    expect(screen.getAllByText('credential.reveal').length).toBeGreaterThan(0)
    expect(screen.getAllByText('Needs an authenticator').length).toBeGreaterThan(0)
  })

  it('shows an error with Retry', async () => {
    server.use(http.get('/api/v1/roles', () => problemResponse(500, 'internal_error')))
    renderAdmin('/users?tab=roles')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('Accept invite page', () => {
  it('sets the password and offers sign-in', async () => {
    renderAdmin('/accept-invite?token=valid-mock-invite')
    await userEvent.type(await screen.findByLabelText('Password'), 'a-long-enough-password')
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'a-long-enough-password')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and continue' }))
    expect(await screen.findByRole('heading', { name: 'Password set' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/sign-in')
  })

  it('says when the passwords differ', async () => {
    renderAdmin('/accept-invite?token=valid-mock-invite')
    await userEvent.type(await screen.findByLabelText('Password'), 'a-long-enough-password')
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'something-else-entirely')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and continue' }))
    expect(await screen.findByText('The passwords do not match.')).toBeInTheDocument()
  })

  it('maps a weak password to the field', async () => {
    renderAdmin('/accept-invite?token=valid-mock-invite')
    await userEvent.type(await screen.findByLabelText('Password'), 'short')
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'short')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and continue' }))
    expect(await screen.findByText('Use at least 12 characters.')).toBeInTheDocument()
  })

  it('explains an expired or used link', async () => {
    renderAdmin('/accept-invite?token=used-link')
    await userEvent.type(await screen.findByLabelText('Password'), 'a-long-enough-password')
    await userEvent.type(screen.getByLabelText('Repeat the password'), 'a-long-enough-password')
    await userEvent.click(screen.getByRole('button', { name: 'Set password and continue' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This link has expired or was already used. Ask the Owner for a new one.',
    )
  })

  it('handles a link with no token', async () => {
    renderAdmin('/accept-invite')
    expect(await screen.findByRole('alert')).toHaveTextContent('This link has expired')
  })
})
