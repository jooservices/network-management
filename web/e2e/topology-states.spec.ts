import { expect, uiQuality as test } from './fixtures/ui-quality'

test.describe('empty map', () => {
  test.use({ extraHTTPHeaders: { 'x-nm-topology': 'empty' } })
  test('offers to set up discovery', async ({ page }) => {
    await page.goto('/topology')
    await expect(page.getByRole('heading', { name: 'No devices on the map yet' })).toBeVisible()
    await page.getByRole('button', { name: 'Set up discovery' }).click()
    await expect(page).toHaveURL(/\/discovery/)
  })
})

test.describe('failed map', () => {
  test.use({ extraHTTPHeaders: { 'x-nm-topology': '500' } })
  test('shows a plain error with Retry', async ({ page }) => {
    await page.goto('/topology')
    await expect(page.locator('[data-state="error"]')).toContainText(
      'Something went wrong on the server',
    )
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  })
})

test('large map starts collapsed and stays responsive', async ({ page }) => {
  await page.setExtraHTTPHeaders({ 'x-nm-topology': '2000' })
  const started = Date.now()
  await page.goto('/topology')
  await expect(page.getByText('2000 devices and 1999 links on the map')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Zone 01/, expanded: false })).toBeVisible({
    timeout: 15_000,
  })
  expect(Date.now() - started).toBeLessThan(8_000)
})
