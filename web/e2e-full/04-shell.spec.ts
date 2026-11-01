import { axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

const nav: [string, RegExp][] = [
  ['Dashboard', /\/$/],
  ['Inventory', /\/inventory/],
  ['Topology', /\/topology/],
  ['Metrics', /\/metrics/],
  ['Discovery', /\/discovery/],
  ['VM sync', /\/vm-sync/],
  ['Vault', /\/vault/],
  ['Audit log', /\/audit/],
  ['Users & tokens', /\/users/],
  ['Catalog', /\/catalog/],
  ['Settings', /\/settings/],
]

test('every navigation entry opens its page without an error', async ({ page }) => {
  await page.goto('/')
  for (const [label, url] of nav) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: label }).click()
    await expect(page).toHaveURL(url)
    await expect(page.getByRole('main')).toBeVisible()
    await expect(page.getByText('This page hit a problem')).toHaveCount(0)
    await expect(page.getByText(/^not found$/i)).toHaveCount(0)
  }
})

test('keyboard: skip link first, Ctrl+K opens the command palette and Escape closes it', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await expect(page.getByTestId('realtime-indicator')).toContainText(/live/i) // the page has finished its first renders
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog')
  await expect(palette).toBeVisible()
  await expect(
    palette
      .getByRole('combobox')
      .or(palette.getByRole('searchbox'))
      .or(palette.getByRole('textbox'))
      .first(),
  ).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(palette).toBeHidden()
})

test('the theme can be switched and is remembered after a reload', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await axeClean(page, 'dark dashboard')
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('light')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
})

test('an unknown address shows the not-found page inside the shell', async ({ page }) => {
  await page.goto('/no-such-page')
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
  await expect(page.getByRole('heading', { name: /not found|page/i })).toBeVisible()
})

test('the version badge reports the running build', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('env-badge')).toContainText(/\w/)
})
