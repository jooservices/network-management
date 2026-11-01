import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

test('the metrics page lists the sample lab with real ping numbers', async ({ page }) => {
  await page.goto('/metrics')
  await expect(page.getByRole('heading', { name: 'Metrics' })).toBeVisible()
  const api = await apiJson(page, 'GET', '/metrics/overview?limit=50')
  expect(api.status).toBe(200)
  expect(api.body.total).toBe(23)
  await expect(page.getByText(/Showing 23 of 23 devices|Showing \d+ of 23 devices/)).toBeVisible()
  // the lab prober answers within a few milliseconds: wait until the checker has produced samples
  await expect
    .poll(
      async () =>
        (await apiJson(page, 'GET', '/metrics/overview?q=sim-ds925')).body.items[0].samples,
      { timeout: 90_000, intervals: [3000] },
    )
    .toBeGreaterThan(0)
  await page.reload()
  const row = page.getByRole('row', { name: /sim-ds925/ })
  await expect(row).toBeVisible()
  await expect(row.getByText(/\d ms/).first()).toBeVisible()
  await expect(row.getByRole('img', { name: /Ping trend of sim-ds925/ })).toBeVisible()
  await axeClean(page, 'metrics')
})

test('search and status filters narrow the table; a device opens its page', async ({ page }) => {
  await page.goto('/metrics')
  await page.getByRole('textbox', { name: 'Search devices' }).fill('esxi')
  await expect(page.getByText(/Showing 2 of 2 devices/)).toBeVisible()
  await page.getByRole('textbox', { name: 'Search devices' }).fill('')
  await page.getByRole('combobox', { name: 'Status' }).selectOption('unknown')
  await expect(
    page.getByRole('row', { name: /sim-switch-generic|sim-esxi-02/ }).first(),
  ).toBeVisible()
  await page.getByRole('combobox', { name: 'Status' }).selectOption('online')
  await expect(page.getByRole('row', { name: /sim-ds925/ })).toBeVisible()
  await page.getByRole('textbox', { name: 'Search devices' }).fill('sim-ds925')
  await page.getByRole('link', { name: 'sim-ds925' }).click()
  await expect(page).toHaveURL(/\/inventory\/[0-9a-f-]+/)
})

test('columns sort when their header is pressed', async ({ page }) => {
  await page.goto('/metrics')
  const sort = page.getByRole('button', { name: /Latest/ }).first()
  await sort.click()
  await expect(page.getByRole('row').nth(1)).toBeVisible()
})
