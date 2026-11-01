import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

const navLabels = [
  'Dashboard',
  'Inventory',
  'Topology',
  'Metrics',
  'Discovery',
  'VM sync',
  'Vault',
  'Audit log',
  'Users & tokens',
  'Catalog',
  'Settings',
]

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await page.goto('/')
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor()
  } finally {
    await page.close()
  }
})

test('owner shell matches navigation, keyboard access and the prototype', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  const navLinks = page.getByRole('navigation', { name: 'Main' }).getByRole('link')
  const navText = (await navLinks.allTextContents()).map((text) => text.replace(/\s*\d+\s*$/, ''))
  expect(navText).toEqual(navLabels)
  await expect(page.getByTestId('env-badge')).toHaveText('dev · 9f3c2ab · 1 Nov 2026, 09:30 UTC')
  await expect(page.getByText('Signed in as Owner')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add a device' })).toBeEnabled()

  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Tab')
  const dashboard = page.getByTestId('nav-dashboard')
  await expect(dashboard).toBeFocused()
  await expect(dashboard).toHaveCSS('outline-style', 'solid')

  await page.getByRole('link', { name: 'Skip to content' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()

  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog', { name: 'Search devices and actions' })).toBeVisible()
  await expect(page.getByRole('searchbox', { name: 'Search devices or actions' })).toBeFocused()
  await page.keyboard.press('Escape')
  await page.getByTestId('nav-dashboard').focus()
  await page.keyboard.press('/')
  await expect(page.getByRole('searchbox', { name: 'Search devices or actions' })).toBeFocused()
  await page.keyboard.press('Escape')

  await page.getByTestId('account-menu').click()
  await page.getByRole('menuitem', { name: 'My account' }).click()
  await expect(page.getByRole('heading', { name: 'My account' })).toBeVisible()
  await expect(page.getByText('jooservices@gmail.com')).toBeVisible()
  await page
    .getByRole('dialog', { name: 'My account' })
    .getByRole('button', { name: 'Close', exact: true })
    .last()
    .click()
  await page.getByTestId('nav-dashboard').click()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()

  await expectScreens(page, 'shell')
})

test('operator keeps discovery and users, viewer does not', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/')
  await expect(page.getByTestId('nav-discovery')).toBeVisible()
  await expect(page.getByTestId('nav-users')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add a device' })).toBeEnabled()
  await expect(page.getByText('Signed in as Operator')).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/')
  await expect(page.getByTestId('nav-discovery')).toHaveCount(0)
  await expect(page.getByTestId('nav-vmsync')).toHaveCount(0)
  await expect(page.getByTestId('nav-users')).toHaveCount(0)
  await expect(page.getByTestId('nav-vault')).toHaveCount(0)
  const add = page.getByRole('button', { name: 'Add a device' })
  await expect(add).toBeDisabled()
  await expect(add).toHaveAttribute('title', 'Requires permission node.write')
  await expect(page.getByText('Signed in as Viewer')).toBeVisible()

  await page.goto('/discovery')
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible()
  await expect(page.getByText('Requires permission discovery.review')).toBeVisible()
  await expect(page.getByTestId('shell')).toBeVisible()

  await page.goto('/vault')
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible()
  await expect(page.getByText('Requires permission vault.read_meta')).toBeVisible()
})

test('failed account load shows the request id and retry recovers', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-me': '500' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Could not load your account' })).toBeVisible()
  await expect(
    page.getByText('Something went wrong on the server. Request id req-500.'),
  ).toBeVisible()
  await expect(page.getByText('internal_error')).toHaveCount(0)
  await expect(page.getByText('stack trace')).toHaveCount(0)

  await page.setExtraHTTPHeaders({})
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
})

test('a signed-out session goes to sign-in and a forbidden account stays outside the shell', async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ 'x-nm-me': '401' })
  await page.goto('/inventory')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  const signedOut = new URL(page.url())
  expect(signedOut.pathname).toBe('/sign-in')
  expect(signedOut.searchParams.get('next')).toBe('/inventory')
  await expect(page.getByTestId('shell')).toHaveCount(0)

  await page.setExtraHTTPHeaders({ 'x-nm-me': '403' })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible()
  await expect(page.getByText('Your role does not allow this. Ask an Owner.')).toBeVisible()
  await expect(page.getByTestId('shell')).toHaveCount(0)
})

test('unknown routes stay in the shell and the offline banner follows the browser', async ({
  page,
}) => {
  await page.goto('/not-a-page')
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await expect(page.getByTestId('shell')).toBeVisible()
  await page.getByRole('link', { name: 'Go to the dashboard' }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()

  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await expect(
    page.getByText('You are offline. Changes will not be saved until the connection is back.'),
  ).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(
    page.getByText('You are offline. Changes will not be saved until the connection is back.'),
  ).toHaveCount(0)
})

test('the sidebar keeps its width while the account loads', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-delay': '4000' })
  await page.goto('/')
  const sidebar = page.getByTestId('sidebar')
  await expect(page.getByRole('status', { name: 'Loading the application' })).toBeVisible()
  const before = await sidebar.boundingBox()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  const after = await sidebar.boundingBox()
  expect(before?.width).toBe(after?.width)
  expect(before?.width).toBeGreaterThan(200)
})

test('sign out leaves the shell', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await page.getByTestId('account-menu').click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await expect(page.getByTestId('shell')).toHaveCount(0)
})

test('an enabled placeholder action explains that the step is not ready', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Add a device' }).click()
  await expect(page.getByText('That step is not available in this version yet.')).toBeVisible()
})
