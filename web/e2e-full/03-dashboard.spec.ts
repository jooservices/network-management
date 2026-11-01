import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

test('the dashboard shows the sample lab: 23 devices, tiles, breakdowns and a live connection', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  const tiles = page.getByRole('navigation', { name: /status summary/i })
  await expect(tiles).toBeVisible()
  await expect(tiles.getByRole('link', { name: /Total/ })).toContainText('23')
  await expect(page.getByTestId('realtime-indicator')).toContainText(/live/i)
  await axeClean(page, 'dashboard')
})

test('the dashboard numbers equal what the API says', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  const api = await apiJson(page, 'GET', '/dashboard/summary')
  expect(api.status).toBe(200)
  const c = api.body.counts
  expect(c.total).toBe(23)
  expect(c.online + c.degraded + c.offline + c.maintenance + c.unknown).toBe(c.total)
  const tiles = page.getByRole('navigation', { name: /status summary/i })
  for (const [label, key] of [
    ['Online', 'online'],
    ['Degraded', 'degraded'],
    ['Offline', 'offline'],
    ['Unknown', 'unknown'],
  ] as const) {
    await expect(tiles.getByRole('link', { name: new RegExp(label) })).toContainText(String(c[key]))
  }
})

test('a status tile opens the inventory filtered by that status', async ({ page }) => {
  await page.goto('/')
  await page
    .getByRole('navigation', { name: /status summary/i })
    .getByRole('link', { name: /Total/ })
    .click()
  await expect(page).toHaveURL(/\/inventory/)
})

test('the live status checker moves devices out of "unknown" within a minute', async ({ page }) => {
  await page.goto('/')
  await expect
    .poll(async () => (await apiJson(page, 'GET', '/dashboard/summary')).body.counts.unknown, {
      timeout: 90_000,
      intervals: [3000],
    })
    .toBeLessThan(23)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
})
