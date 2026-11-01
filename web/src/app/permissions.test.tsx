import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ownerMe, viewerMe } from '@/mocks/personas'
import { Can, usePermissions } from './permissions'
import { SessionProvider, type SessionState } from './session'
import { visibleNavigation } from './navigation'

function session(me: SessionState['me'], isPending = false): SessionState {
  return {
    me,
    isPending,
    isError: false,
    error: null,
    refetch: () => undefined,
  }
}

function Probe() {
  const { can, role } = usePermissions()
  return <span>{`${role ?? 'none'}:${can('node.write') ? 'write' : 'read-only'}`}</span>
}

it('hides navigation the role cannot open', () => {
  expect(visibleNavigation(ownerMe.permissions).map((item) => item.id)).toEqual([
    'dashboard',
    'inventory',
    'topology',
    'metrics',
    'discovery',
    'vmsync',
    'vault',
    'audit',
    'users',
    'catalog',
    'settings',
  ])
  expect(visibleNavigation(viewerMe.permissions).map((item) => item.id)).toEqual([
    'dashboard',
    'inventory',
    'topology',
    'metrics',
    'discovery',
    'vmsync',
    'vault',
    'audit',
    'catalog',
    'settings',
  ])
})

it('disables a control the person cannot use and hides when asked', () => {
  render(
    <SessionProvider value={session(viewerMe)}>
      <Probe />
      <Can permission="node.write">
        <button type="button">Add a device</button>
      </Can>
      <Can permission="users.write" mode="hide">
        <button type="button">Invite a person</button>
      </Can>
    </SessionProvider>,
  )
  expect(screen.getByText('Viewer:read-only')).toBeInTheDocument()
  const button = screen.getByRole('button', { name: 'Add a device' })
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('title', 'Requires permission node.write')
  expect(screen.queryByRole('button', { name: 'Invite a person' })).not.toBeInTheDocument()
})

it('leaves an allowed control enabled', () => {
  render(
    <SessionProvider value={session(ownerMe)}>
      <Can permission="node.write">
        <button type="button">Add a device</button>
      </Can>
    </SessionProvider>,
  )
  expect(screen.getByRole('button', { name: 'Add a device' })).toBeEnabled()
})
