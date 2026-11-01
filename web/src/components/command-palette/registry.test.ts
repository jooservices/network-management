import { expect, it } from 'vitest'
import { readCommands, registerCommand } from './registry'

it('publishes a cached command snapshot when an action is registered and removed', () => {
  const initial = readCommands()
  expect(readCommands()).toBe(initial)

  const command = {
    id: 'test-action',
    label: 'Test action',
    permission: 'node.write',
    run: () => {},
  }
  const unregister = registerCommand(command)
  const registered = readCommands()
  expect(registered).not.toBe(initial)
  expect(registered).toContain(command)
  expect(readCommands()).toBe(registered)

  unregister()
  expect(readCommands()).not.toBe(registered)
  expect(readCommands()).not.toContain(command)
})
