import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

const fixedNow = new Date('2026-11-01T09:30:00.000Z')

test('owner filters the audit log, opens a record, verifies and exports', async ({ page }) => {
  test.setTimeout(240_000)
  await page.clock.install({ time: fixedNow })
  await page.goto('/')
  await page.getByTestId('nav-audit').click()
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible()
  await expect(page.getByText('user.invited')).toBeVisible()

  await page.getByLabel('Time range').selectOption('all')
  await page.getByLabel('Actor', { exact: true }).fill('Sam Okafor')
  await expect(page).toHaveURL(/actor=Sam\+Okafor/)
  await expect(page.getByText('user.invited')).toHaveCount(0)
  await page.getByLabel('Action starts with').fill('node.')
  await expect(page).toHaveURL(/action=node\./)
  await expect(page.getByText('node.updated')).toBeVisible()
  await expect(page.getByText('credential.reveal')).toHaveCount(0)

  // A row opens with Enter and the drawer closes with Escape.
  await page.getByRole('row', { name: /node\.updated/ }).focus()
  await page.keyboard.press('Enter')
  const drawer = page.getByRole('dialog', { name: 'Audit record #58' })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByText('[redacted]').first()).toBeVisible()
  await expect(drawer.getByText('req-61c0de', { exact: true })).toBeVisible()
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 })
  await expectScreens(page, 'audit-drawer')
  await page.keyboard.press('Escape')
  await expect(drawer).toHaveCount(0)

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Export CSV' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('audit-log.csv')
  await expect(page.getByText('Export started')).toBeVisible()

  await page.getByRole('button', { name: 'Verify integrity' }).click()
  await expect(page.getByText('The audit log is intact')).toBeVisible()

  await page.getByLabel('Actor', { exact: true }).fill('nobody')
  await expect(page.getByText('No audit records match these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByText('user.invited')).toBeVisible()
  await expect(page).not.toHaveURL(/actor=/)
  await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 })
  await expectScreens(page, 'audit')
})

test('audit states: error with retry, empty, and no permission', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-audit': '500' })
  await page.goto('/audit')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await page.setExtraHTTPHeaders({})
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByText('user.invited')).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-audit': 'tampered' })
  await page.getByRole('button', { name: 'Verify integrity' }).click()
  await expect(page.getByText(/first entry that does not fit is #55/)).toBeVisible()
})

test('node history mounts on /audit/node/:id and a viewer cannot verify', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/audit')
  await expect(page.getByRole('button', { name: 'Verify integrity' })).toBeDisabled()
  await page.goto('/audit/node/018f1a00-0000-7000-8000-00000000n001')
  await expect(page.getByRole('heading', { name: 'History' })).toBeVisible()
  await expect(page.getByText('node.updated')).toBeVisible()
  await page.goto('/audit/node/none')
  await expect(page.getByText('No changes recorded for this item yet.')).toBeVisible()
})
