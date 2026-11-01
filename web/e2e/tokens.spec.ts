import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

const fixedNow = new Date('2026-11-01T09:30:00.000Z')

test('owner creates a token, copies it once and revokes it', async ({ page, context }) => {
  test.setTimeout(240_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.clock.install({ time: fixedNow })
  await page.goto('/users?tab=tokens')
  await expect(page.getByRole('tab', { name: 'API tokens' })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(page.getByText('grafana-readonly')).toBeVisible()
  await expect(page.getByText('Expired')).toBeVisible()

  await page.getByRole('button', { name: 'Create token' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create an API token' })
  await expect(dialog.getByRole('group', { name: 'Devices' })).toBeVisible()
  await expect(dialog.getByLabel('vault.admin')).toHaveCount(0)
  await dialog.getByLabel('Name').fill('ci-reader')
  await dialog.getByLabel('node.read').check()
  await dialog.getByLabel('Expires').selectOption('30')
  await dialog.getByRole('button', { name: 'Create token' }).click()

  const result = page.getByRole('dialog', { name: 'Copy your token now' })
  await expect(result.getByText('Copy this token now. It will not be shown again.')).toBeVisible()
  const value = (await result.getByTestId('token-value').textContent()) ?? ''
  expect(value).toMatch(/^nmt_/)
  await result.getByRole('button', { name: 'Copy token' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(value)
  await expect(result).toContainText(`curl -H "Authorization: Bearer ${value}"`)

  // Clicking outside does not close it; closing asks first.
  await page.mouse.click(5, 5)
  await expect(result).toBeVisible()
  await result.getByRole('button', { name: 'I have copied it' }).click()
  const ask = page.getByRole('dialog', { name: 'Did you copy the token?' })
  await ask.getByRole('button', { name: 'Close without copying' }).click()
  await expect(page.getByText(value)).toHaveCount(0)
  await expect(page.getByRole('strong').filter({ hasText: 'ci-reader' })).toBeVisible()

  await page.getByRole('button', { name: 'Revoke ci-reader' }).click()
  await page
    .getByRole('dialog', { name: 'Revoke ci-reader?' })
    .getByRole('button', { name: 'Revoke token' })
    .click()
  await expect(page.getByText('Token ci-reader revoked.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Revoke ci-reader' })).toHaveCount(0)

  await page.getByLabel("All users' tokens").check()
  await expect(page.getByRole('columnheader', { name: 'Owner' })).toBeVisible()
  await expect(page.getByText('sam-ansible')).toBeVisible()
  await page.getByLabel("All users' tokens").uncheck()
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 })
  await expectScreens(page, 'tokens')
})

test('token states: empty and error with retry', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-tokens': 'empty' })
  await page.goto('/users?tab=tokens')
  await expect(page.getByText('No API tokens yet')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Create token' }).first()).toBeVisible()
  await page.setExtraHTTPHeaders({ 'x-nm-tokens': '500' })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await page.setExtraHTTPHeaders({})
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('grafana-readonly')).toBeVisible()
})

test('without tokens.manage the tab explains the permission', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/users?tab=tokens')
  await expect(page.getByRole('button', { name: 'Create token' })).toBeDisabled()
  await expect(page.getByText('Requires permission tokens.manage').first()).toBeVisible()
})
