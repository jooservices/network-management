import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

test('vault opens locked, unlocks with an authenticator code and lists credentials', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.goto('/vault')
  await expect(page.getByRole('heading', { name: 'The vault is locked' })).toBeVisible()
  await expectScreens(page, 'vault-locked')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByLabel('Authenticator code').fill('123456')
  await page.getByRole('button', { name: 'Unlock vault' }).click()
  await expect(page.getByRole('cell', { name: 'Admin SSH' })).toBeVisible()
  await expect(page.getByText('••••••••').first()).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expectScreens(page, 'vault-unlocked')
  await page.setViewportSize({ width: 768, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: 'Add a credential' }).click()
  const picker = page.getByRole('dialog', { name: 'Add a credential' })
  await picker.getByLabel('Device').selectOption('n1')
  await picker.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('heading', { name: 'Device credentials' })).toBeVisible()
  const form = page.getByRole('dialog', { name: 'Add a credential' })
  await expect(form).toBeVisible()
  await expect(form.getByLabel('Service')).toBeEnabled()
  await expect(form.getByLabel('Service').locator('option', { hasText: 'Web UI' })).toHaveCount(1)
})

test('credential reveal records a reason, requires a fresh code and auto-hides', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.clock.install({ time: new Date('2026-11-02T00:00:00Z') })
  await page.goto('/vault')
  await page.getByLabel('Authenticator code').fill('123456')
  await page.getByRole('button', { name: 'Unlock vault' }).click()
  const row = page.getByRole('row', { name: /Admin SSH/ })
  await row.getByRole('button', { name: 'Reveal' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reveal secret' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Firmware check')).toBeVisible()
  await expectScreens(page, 'vault-reveal-dialog')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme: 'light' })
  await dialog.getByLabel(/Reason/).fill('Firmware check for a ticket')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(dialog.getByLabel('Authenticator code')).toBeVisible()
  await dialog.getByLabel('Authenticator code').fill('123456')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  const revealed = page.getByTestId('revealed-c1')
  await expect(revealed).toBeVisible()
  const value = await revealed.inputValue()
  expect(value).toMatch(/^sample-/)
  await expect(dialog.getByText('Hides automatically in 30 seconds.')).toBeVisible()
  await page.clock.fastForward(30_000)
  await expect(revealed).toHaveCount(0)
  await expect(dialog).toHaveCount(0)
})

test('missing vault key shows the locked banner and keeps credential actions unavailable', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.setExtraHTTPHeaders({ 'x-nm-vault-mode': 'missing-key' })
  await page.goto('/vault')
  await expect(
    page.getByText('Vault is locked: the key file is missing on the server. See docs/ops/vault.md'),
  ).toBeVisible()
  await expectScreens(page, 'vault-key-missing')
})

test('node credentials show metadata and the viewer gets no reveal actions', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/vault/node/n1')
  await expect(page.getByRole('heading', { name: 'Device credentials' })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Admin SSH' })).toBeVisible()
  await expectScreens(page, 'node-credentials')

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/vault/node/n1')
  await expect(page.getByRole('cell', { name: 'Admin SSH' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Username' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reveal' })).toHaveCount(0)
  await expectScreens(page, 'node-credentials-viewer')
  await page.setViewportSize({ width: 768, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)

  await page.goto('/vault')
  await expect(page.getByRole('heading', { name: 'You do not have access' })).toBeVisible()
  await expect(page.getByText('Requires permission vault.read_meta')).toBeVisible()
  await expect(page.getByTestId('nav-vault')).toHaveCount(0)
})

test('credential profiles reorder by keyboard and save profile metadata', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/vault/profiles')
  await expect(page.getByRole('heading', { name: 'Automation profiles' })).toBeVisible()
  await expect(page.getByText('ssh-ops', { exact: true })).toBeVisible()
  await expectScreens(page, 'vault-profiles')

  await page.setViewportSize({ width: 1280, height: 800 })
  const sshGroup = page.getByRole('region', { name: 'SSH' })
  const moveEarlier = sshGroup.getByRole('button', { name: 'Move ssh-breakglass earlier' })
  await moveEarlier.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Order saved')).toBeVisible()
  const names = await sshGroup.locator('strong').allTextContents()
  expect(names).toEqual(['ssh-breakglass', 'ssh-ops'])

  const sshOps = sshGroup.locator('[draggable="true"]').filter({ hasText: 'ssh-ops' })
  await sshOps.getByRole('button', { name: 'Test profile' }).click()
  const testDialog = page.getByRole('dialog', { name: 'Test profile' })
  await testDialog.getByLabel('Device address').fill('192.0.2.20')
  await testDialog.getByRole('button', { name: 'Test credentials' }).click()
  await expect(page.getByText('Test passed in 120 ms', { exact: true })).toBeVisible()
  await expect(testDialog.getByText('Linux server ready')).toBeVisible()
  await testDialog.getByRole('button', { name: 'Cancel' }).click()

  const snmpGroup = page.getByRole('region', { name: 'SNMP v2c' })
  await snmpGroup
    .locator('[draggable="true"]')
    .getByRole('button', { name: 'Test profile' })
    .click()
  const failingTestDialog = page.getByRole('dialog', { name: 'Test profile' })
  await failingTestDialog.getByLabel('Device address').fill('192.0.2.21')
  await failingTestDialog.getByRole('button', { name: 'Test credentials' }).click()
  await expect(failingTestDialog.getByText('Authentication failed')).toBeVisible()
  await failingTestDialog.getByRole('button', { name: 'Cancel' }).click()

  await page.setViewportSize({ width: 768, height: 800 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(768)
})
