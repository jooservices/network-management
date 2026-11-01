import { expect, it } from 'vitest'
import { environmentBadge, formatBuilt, shortCommit } from './version'

it('formats the environment badge from the version payload', () => {
  expect(
    environmentBadge({
      version: '0.0.0-dev',
      commit: '9f3c2abfff',
      built: '2026-11-01T09:30:00Z',
    }),
  ).toBe('dev · 9f3c2ab · 1 Nov 2026, 09:30 UTC')
  expect(environmentBadge({ version: '1.4.0', commit: 'abc123', built: 'not-a-date' })).toBe(
    '1.4.0 · abc123',
  )
  expect(shortCommit('not-a-sha')).toBe('not-a-sha')
  expect(formatBuilt('nope')).toBe('')
})
