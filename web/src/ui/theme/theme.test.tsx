import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, it } from 'vitest'
import tokens from './tokens.css?raw'
import { resetServerTheme, ServerThemeSource, ThemeProvider, useTheme } from './ThemeProvider'
import { ThemeSwitch } from './ThemeSwitch'
import { THEME_STORAGE_KEY, resolveTheme } from './theme'

function Probe() {
  const { theme } = useTheme()
  return <span data-testid="theme">{theme}</span>
}

function Harness({ initial }: { initial?: string }) {
  const [server, setServer] = useState<string | undefined>(initial)
  return (
    <ThemeProvider>
      <ServerThemeSource theme={server}>
        <Probe />
        <ThemeSwitch />
        <button type="button" onClick={() => setServer('light')}>
          Apply server light
        </button>
      </ServerThemeSource>
    </ThemeProvider>
  )
}

beforeEach(() => {
  localStorage.clear()
  resetServerTheme()
  document.documentElement.removeAttribute('data-theme')
})

it('resolves system, light and dark', () => {
  expect(resolveTheme('system', false)).toBe('light')
  expect(resolveTheme('system', true)).toBe('dark')
  expect(resolveTheme('light', true)).toBe('light')
  expect(resolveTheme('dark', false)).toBe('dark')
})

it('defines light, dark and status colour tokens', () => {
  for (const name of [
    '--color-online',
    '--color-degraded',
    '--color-offline',
    '--color-unknown',
    '--color-maintenance',
    '--status-online',
    '--status-degraded',
    '--status-offline',
    '--status-unknown',
    '--status-maintenance',
    "[data-theme='dark']",
  ]) {
    expect(tokens).toContain(name)
  }
})

it('stores a local choice and lets the account preference supersede it', async () => {
  const user = userEvent.setup()
  localStorage.setItem(THEME_STORAGE_KEY, 'light')
  const first = render(<Harness />)
  expect(screen.getByTestId('theme')).toHaveTextContent('light')
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')

  await user.selectOptions(screen.getByTestId('theme-switch'), 'dark')
  expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark')
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
  first.unmount()
  resetServerTheme()

  render(<Harness initial="system" />)
  expect(screen.getByTestId('theme')).toHaveTextContent('system')
  expect(document.documentElement.getAttribute('data-theme')).toBe('light')
})

it('keeps a manual choice for this view after the server theme arrives', async () => {
  const user = userEvent.setup()
  render(<Harness initial="system" />)
  await user.selectOptions(screen.getByTestId('theme-switch'), 'dark')
  await user.click(screen.getByRole('button', { name: 'Apply server light' }))
  expect(screen.getByTestId('theme')).toHaveTextContent('dark')
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
})
