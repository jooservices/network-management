import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

test('owner changes a value, keeps it after reload, resets it and sees server-pinned values', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  const status = page.getByTestId('section-status')
  const interval = page.getByRole('spinbutton', { name: 'Interval seconds' })
  await expect(interval).toHaveValue('30')
  await expect(
    page.getByTestId('setting-retention.metrics_days').getByText('Set by server config'),
  ).toBeVisible()

  await interval.fill('5')
  await expect(status.getByText('Enter a number from 10 to 600.')).toBeVisible()
  await interval.fill('45')
  await expect(status.getByText('Unsaved changes')).toBeVisible()
  await status.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved')).toBeVisible()
  await expect(status.getByText('Changed')).toBeVisible()

  await page.reload()
  await expect(page.getByRole('spinbutton', { name: 'Interval seconds' })).toHaveValue('45')

  await page.getByRole('button', { name: 'Reset to default: Interval seconds' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reset to default' }).click()
  await expect(page.getByRole('spinbutton', { name: 'Interval seconds' })).toHaveValue('30')

  await page.getByRole('spinbutton', { name: 'Interval seconds' }).fill('31')
  await page.getByRole('link', { name: 'About' }).click()
  await expect(page.getByText('You have unsaved changes. Leave anyway?')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  await expect(page.getByRole('heading', { name: 'Licences' })).toBeVisible()

  await page.goto('/settings')
  await expect(page.getByRole('spinbutton', { name: 'Interval seconds' })).toHaveValue('30')
  await expectScreens(page, 'settings')
})

test('operator sees every section read-only', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'operator' })
  await page.goto('/settings')
  await expect(page.getByTestId('section-status')).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Interval seconds' })).toBeDisabled()
  await expect(
    page.getByTestId('section-status').getByRole('button', { name: 'Save' }),
  ).toBeDisabled()
  await expect(page.getByText(/Requires permission settings.write/).first()).toBeVisible()
  await page.getByRole('link', { name: 'Jobs' }).click()
  await expect(page.getByText('Requires permission settings.write')).toBeVisible()
  await expectScreens(page, 'settings-operator')
})

test('settings error state offers retry', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-settings': '500' })
  await page.goto('/settings')
  await expect(page.getByRole('main').getByText(/Request id req-settings-500/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
})

test('about page shows build info', async ({ page }) => {
  await page.goto('/settings/about')
  await expect(page.getByText('0.0.0-dev')).toBeVisible()
  await expect(page.getByRole('main').getByText('9f3c2ab')).toBeVisible()
  await expectScreens(page, 'settings-about')
})

test('system page shows server health', async ({ page }) => {
  await page.goto('/settings/system')
  await expect(page.getByText('Sending metrics')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Version and licences' })).toBeVisible()
  await expectScreens(page, 'settings-system')
})

test('vault status page shows key id and counts', async ({ page }) => {
  await page.goto('/settings/vault')
  await expect(page.getByText('kek-2026-01')).toBeVisible()
  await expect(page.getByText('Unlocked', { exact: true })).toBeVisible()
  await expectScreens(page, 'settings-vault')
})

test('jobs page: toggle, run now with polling, retry a failed job', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/settings/jobs')
  await expect(page.getByTestId('schedule-status-checks')).toBeVisible()
  await expect(page.getByTestId('failed-job-failed-1')).toBeVisible()
  await expectScreens(page, 'settings-jobs')

  const row = page.getByTestId('schedule-status-checks')
  await row.getByRole('button', { name: 'Run now: status-checks' }).click()
  await expect(page.getByRole('dialog', { name: 'Run status-checks now?' })).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Run now' }).click()
  await expect(page.getByText('Job started')).toBeVisible()
  await expect(row.getByRole('status')).toHaveText('Running…')
  await expect(page.getByText('Job finished')).toBeVisible({ timeout: 15_000 })
  await expect(row.getByRole('button', { name: 'Run now: status-checks' })).toBeEnabled()

  await page.getByTestId('schedule-discovery-default').getByRole('switch').click()
  await expect(page.getByTestId('schedule-discovery-default').getByRole('switch')).toBeChecked()

  await page.getByTestId('failed-job-failed-1').getByText('Details').click()
  await expect(page.getByText(/i\/o timeout/)).toBeVisible()
  await page.getByRole('button', { name: 'Retry discovery.scan' }).click()
  await expect(page.getByText('Retry queued')).toBeVisible()
  await expect(page.getByTestId('failed-job-failed-1')).toHaveCount(0)
})
