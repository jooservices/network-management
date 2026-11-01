import AxeBuilder from '@axe-core/playwright'
import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

const fixedNow = new Date('2026-11-01T09:30:00.000Z')

test('owner invites a person, the invite is accepted in a second context, and the page stays accessible', async ({
  page,
  browser,
  context,
}) => {
  test.setTimeout(240_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.clock.install({ time: fixedNow })
  await page.goto('/')
  await page.getByTestId('nav-users').click()
  await expect(page).toHaveURL(/\/users$/)
  await expect(page.getByRole('heading', { name: 'Users & tokens' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'People' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('Sam Okafor')).toBeVisible()

  await page.getByRole('button', { name: 'Invite user' }).click()
  const dialog = page.getByRole('dialog', { name: 'Invite a user' })
  await dialog.getByLabel('Email').fill('new.operator@example.test')
  await dialog.getByLabel('Name').fill('New Operator')
  await dialog.getByLabel('Role').selectOption('Operator')
  await dialog.getByLabel('Scope').selectOption('zone')
  await dialog.getByLabel('Zone').selectOption('Servers')
  await dialog.getByRole('button', { name: 'Create invitation' }).click()
  const done = page.getByRole('dialog', { name: 'Invitation ready' })
  const link = (await done.getByTestId('invite-link').textContent()) ?? ''
  expect(link).toContain('/accept-invite?token=')
  await expect(done).toContainText('Valid for 7 days')
  await done.getByRole('button', { name: 'Copy link' }).click()
  await expect(done.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)
  await done.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText('New Operator')).toBeVisible()
  await expect(page.getByText('Zone: Servers').first()).toBeVisible()

  // The person opens the link in their own browser session and chooses a password.
  const other = await browser.newContext()
  const second = await other.newPage()
  await second.goto('/accept-invite?token=valid-mock-invite')
  await expect(second.getByRole('heading', { name: 'Set your password' })).toBeVisible()
  const axe = await new AxeBuilder({ page: second }).analyze()
  expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual(
    [],
  )
  await second.getByLabel('Password', { exact: true }).fill('a-long-enough-password')
  await second.getByLabel('Repeat the password').fill('a-long-enough-password')
  await second.getByRole('button', { name: 'Set password and continue' }).click()
  await expect(second.getByRole('heading', { name: 'Password set' })).toBeVisible()
  await second.getByRole('link', { name: 'Sign in' }).click()
  await expect(second).toHaveURL(/\/sign-in/)
  await other.close()

  await page.getByRole('button', { name: 'Disable New Operator' }).click()
  await page
    .getByRole('dialog', { name: 'Disable New Operator?' })
    .getByRole('button', { name: 'Disable' })
    .click()
  await expect(page.getByText('New Operator disabled.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Enable New Operator' })).toBeVisible()

  await page.getByLabel('Search people').fill('zzz')
  await expect(page.getByText('No users match these filters')).toBeVisible()
  await expect(page).toHaveURL(/q=zzz/)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByText('Sam Okafor')).toBeVisible()

  await page.getByRole('tab', { name: 'Roles' }).click()
  await expect(page).toHaveURL(/tab=roles/)
  await expect(page.getByRole('heading', { name: 'Operator' })).toBeVisible()
  await page.getByRole('tab', { name: 'People' }).click()
  await expect(page.getByText('Sam Okafor')).toBeVisible()
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 })
  await expectScreens(page, 'users')
})

test('a person without users.read sees the permission page', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/users')
  await expect(page.getByText('Requires permission users.read')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Users & tokens' })).toHaveCount(0)
})

test('an Operator can read people but every change is disabled with a hint', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/users')
  await expect(
    page.getByText('You can see who has access. Only Owners can change it.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Invite user' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Edit Viet Vu' })).toBeDisabled()
})

test('states: loading, empty, error with retry', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-users': 'slow' })
  await page.goto('/users')
  await expect(page.getByRole('status').filter({ hasText: 'Loading' }).first()).toBeVisible()
  await expect(page.getByText('Sam Okafor')).toBeVisible()
  await page.setExtraHTTPHeaders({ 'x-nm-users': 'empty' })
  await page.reload()
  await expect(page.getByText('Only you have access')).toBeVisible()
  await expect(page.getByText('Invite an Operator or a Viewer.')).toBeVisible()
  await page.setExtraHTTPHeaders({ 'x-nm-users': '500' })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await page.setExtraHTTPHeaders({})
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('Sam Okafor')).toBeVisible()
})
