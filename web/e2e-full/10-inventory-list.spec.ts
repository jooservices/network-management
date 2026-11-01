import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'
import { activeCount } from './10-support'

test.use({ storageState: AUTH_FILE })

test('the inventory lists the 23 sample devices with real columns and no mock data', async ({
  page,
}) => {
  const total = await activeCount(page)
  expect(total).toBe(23) // the sample lab, untouched by the other specs
  await page.goto('/inventory')
  await expect(page.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible()
  await expect(page.getByText(`${total} devices`)).toBeVisible()
  const table = page.getByRole('table')
  await expect(table.getByRole('link', { name: 'sim-esxi-01' })).toBeVisible()
  const row = table.getByRole('row', { name: /sim-esxi-01/ })
  await expect(row).toContainText('Servers')
  await expect(row).toContainText('10.99.10.2')
  await expect(row).toContainText('VMware')
  await axeClean(page, 'inventory list')
})

test('search, zone, type, status and tag filters narrow the list and live in the URL', async ({
  page,
}) => {
  const all = await apiJson(page, 'GET', '/nodes?limit=100')
  const nodes = all.body.items as Array<{
    name: string
    zone: string
    type: string
    status: string
    tags: string[]
  }>
  expect(nodes).toHaveLength(23)
  await page.goto('/inventory')
  await expect(page.getByText('23 devices')).toBeVisible()

  await page
    .getByTestId('inventory-page')
    .getByRole('searchbox', { name: 'Search devices' })
    .fill('esxi')
  const esxi = nodes.filter((n) => n.name.includes('esxi')).length
  await expect(page.getByText(`${esxi} devices`)).toBeVisible()
  await expect(page).toHaveURL(/q=esxi/)
  await page.getByRole('button', { name: /Search: esxi/ }).click()
  await expect(page.getByText('23 devices')).toBeVisible()

  const zoneCount = nodes.filter((n) => n.zone === 'Servers').length
  await page.getByRole('combobox', { name: 'All zones' }).selectOption('Servers')
  await expect(page.getByText(`${zoneCount} devices`)).toBeVisible()
  await expect(page).toHaveURL(/zone=Servers/)

  await page.getByRole('combobox', { name: 'All types' }).selectOption('hypervisor')
  const both = nodes.filter((n) => n.zone === 'Servers' && n.type === 'hypervisor').length
  await expect(page.getByText(`${both} devices`)).toBeVisible()

  await page.getByRole('button', { name: /Zone: Servers/ }).click()
  await page.getByRole('button', { name: /Type: / }).click()
  const online = nodes.filter((n) => n.status === 'online').length
  await page.getByRole('combobox', { name: 'Any status' }).selectOption('online')
  await expect(page.getByText(`${online} devices`)).toBeVisible()
  await page.getByRole('button', { name: /Status: / }).click()

  const tagged = nodes.filter((n) => n.tags.includes('core')).length
  await page.getByRole('combobox', { name: 'Any tag' }).selectOption('core')
  await expect(page.getByText(`${tagged} devices`)).toBeVisible()
})

test('a filter that matches nothing shows the empty state and Clear filters brings the list back', async ({
  page,
}) => {
  await page.goto('/inventory?q=zzz-no-such-device')
  await expect(page.getByText('No devices match these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByText('23 devices')).toBeVisible()
})

test('sorting by a column header reorders the rows and survives a reload', async ({ page }) => {
  await page.goto('/inventory')
  await expect(page.getByRole('link', { name: 'sim-esxi-01' })).toBeVisible()
  await page.getByRole('button', { name: /^Name/ }).click()
  await expect(page).toHaveURL(/sort=name/)
  await page.getByRole('button', { name: /^Zone/ }).click()
  await expect(page).toHaveURL(/sort=zone/)
  const first = await page.getByRole('row').nth(1).textContent()
  await page.reload()
  await expect(page.getByRole('row').nth(1)).toHaveText(first ?? '')
})

test('paging follows the cursor: the next page shows other devices and the counter is right', async ({
  page,
}) => {
  await page.goto('/inventory')
  await expect(page.getByText('Showing 1 to 20 of 23')).toBeVisible()
  await page.getByRole('button', { name: /^Next/ }).click()
  await expect(page.getByText('Showing 21 to 23 of 23')).toBeVisible()
  await expect(page.getByRole('row')).toHaveCount(4) // header + 3
  await page.getByRole('button', { name: /^Previous/ }).click()
  await expect(page.getByText('Showing 1 to 20 of 23')).toBeVisible()
})

test('saved views: save, apply, make default, delete', async ({ page }) => {
  const name = `E2E Servers ${Date.now()}`
  await page.goto('/inventory?zone=Servers')
  await expect(page.getByText(/\d+ devices/)).toBeVisible()
  await page.getByRole('button', { name: 'Save view' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('View name').fill(name)
  await dialog.getByRole('button', { name: 'Save view' }).click()
  await expect(page.getByText('View saved')).toBeVisible()
  const views = await apiJson(page, 'GET', '/views')
  const saved = views.body.items.find((v: { name: string }) => v.name === name)
  expect(saved.filters.zone).toBe('Servers')

  await page.goto('/inventory')
  await page.getByRole('combobox', { name: 'Saved views' }).selectOption({ label: name })
  await expect(page).toHaveURL(/zone=Servers/)

  await page.getByRole('button', { name: 'Manage saved views' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Set as default' }).first().click()
  await expect(page.getByText('Default view updated')).toBeVisible()
  const after = await apiJson(page, 'GET', '/views')
  expect(after.body.items.find((v: { name: string }) => v.name === name).is_default).toBe(true)
  await page.getByRole('dialog').getByRole('button', { name: 'Delete view' }).first().click()
  await expect(page.getByText('View deleted')).toBeVisible()
  expect((await apiJson(page, 'GET', '/views')).body.items).toHaveLength(0)
})

test('export downloads a CSV that follows the current filters', async ({ page }) => {
  await page.goto('/inventory?zone=Servers')
  await expect(page.getByText(/\d+ devices/)).toBeVisible()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export' }).click(),
  ])
  const path = await download.path()
  const text = (await import('node:fs')).readFileSync(path, 'utf8')
  expect(text).toContain('sim-esxi-01')
  expect(text).not.toContain('Lab LAN')
})

test('the dashboard status tiles open the inventory filtered by the same status and count', async ({
  page,
}) => {
  await page.goto('/')
  const tiles = page.getByRole('navigation', { name: /status summary/i })
  const offline = tiles.getByRole('link', { name: /Offline/ })
  await expect(offline).toBeVisible()
  const count = (await offline.textContent())?.match(/\d+/)?.[0]
  await offline.click()
  await expect(page).toHaveURL(/inventory.*status=offline/)
  await expect(page.getByText(`${count} devices`)).toBeVisible()
})

test('dark theme: the inventory list stays accessible', async ({ page }) => {
  await page.goto('/inventory')
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('link', { name: 'sim-esxi-01' })).toBeVisible()
  await axeClean(page, 'dark inventory')
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('light')
})
