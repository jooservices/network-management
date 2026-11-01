import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

async function expectNoPageOverflow(page: import('@playwright/test').Page) {
  for (const width of [1280, 1440, 1920, 768]) {
    await page.setViewportSize({ width, height: 800 })
    const [documentWidth, viewportWidth] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.clientWidth,
    ])
    expect(documentWidth, `${width}px horizontal overflow`).toBeLessThanOrEqual(viewportWidth)
  }
}

test('inventory filters and sorts devices, opens details, and matches the screen baseline', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.goto('/inventory?status=online')

  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible()
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog', { name: 'Search devices and actions' })).toBeVisible()
  const paletteSearch = page.getByRole('searchbox', { name: 'Search devices or actions' })
  await paletteSearch.fill('sim-ds925')
  await expect(page.getByRole('button', { name: /sim-ds925/ })).toBeVisible()
  await paletteSearch.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'sim-ds925' })).toBeVisible()

  await page.goto('/inventory?status=online')
  await page.getByRole('button', { name: /^Name/ }).click()
  await expect(page.getByRole('columnheader', { name: /Name/ })).toHaveAttribute(
    'aria-sort',
    'descending',
  )
  await page
    .getByTestId('inventory-page')
    .getByRole('searchbox', { name: 'Search devices' })
    .fill('sim-ds925')
  await expect(page).toHaveURL(/status=online/)
  await expect(page).toHaveURL(/q=sim-ds925/)
  await page.getByRole('link', { name: 'sim-ds925' }).click()
  await expect(page.getByRole('heading', { name: 'sim-ds925' })).toBeVisible()

  await page.goto('/inventory?status=online&sort=name&dir=desc&q=sim-ds925')
  await expect(page.getByRole('link', { name: 'sim-ds925' })).toBeVisible()
  await expectNoPageOverflow(page)
  await expectScreens(page, 'inventory')
})

test('node detail opens all sections and matches the overview baseline', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/inventory/sample-3?tab=overview')
  await expect(page.getByRole('heading', { name: 'sim-ds925' })).toBeVisible()

  await page.getByRole('tab', { name: 'Interfaces & IPs' }).click()
  await expect(page.getByText('eth0')).toBeVisible()
  await page.getByRole('tab', { name: 'Services' }).click()
  await expect(page.getByText('HTTPS')).toBeVisible()
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page.getByText('Added to the sample lab inventory')).toBeVisible()
  await page.getByRole('tab', { name: 'Status' }).click()
  await expect(page.getByText('ICMP')).toBeVisible()
  await page.getByRole('tab', { name: 'Credentials' }).click()
  await expect(
    page.getByText('Credential details will be available here when the Vault screen is connected.'),
  ).toBeVisible()
  await page.getByRole('tab', { name: 'Metrics' }).click()
  await expect(
    page.getByText('Metric charts will appear here when monitoring is enabled.'),
  ).toBeVisible()
  await page.getByRole('tab', { name: 'Neighbours' }).click()
  await expect(
    page.getByText('Connected devices will appear here when links are available.'),
  ).toBeVisible()

  await page.goto('/inventory/sample-3?tab=overview')
  await expectNoPageOverflow(page)
  await expectScreens(page, 'node-detail')

  await page.goto('/inventory/sample-17')
  await expect(page.getByText(/Archived on .* by Viet Vu/)).toBeVisible()
  await page.getByRole('button', { name: 'Purge permanently' }).click()
  const purgeDialog = page.getByRole('dialog', { name: 'Purge sim-vm-grafana permanently?' })
  const purgeAction = purgeDialog.getByRole('button', { name: 'Purge permanently' })
  await expect(purgeAction).toBeDisabled()
  await purgeDialog
    .getByRole('textbox', { name: 'Type sim-vm-grafana to confirm' })
    .fill('sim-vm-grafana')
  await expect(purgeAction).toBeEnabled()
  await purgeAction.click()
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible()
})

test('owner can create a device from the inventory dialog', async ({ page }) => {
  await page.goto('/inventory')
  await page.getByRole('button', { name: 'Add a device' }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('sim-e2e-router')
  await page.getByRole('combobox', { name: 'Device type' }).selectOption('router')
  await page.getByRole('textbox', { name: 'IP addresses' }).fill('10.99.9.1')
  await page.getByRole('button', { name: 'Add device', exact: true }).click()
  await expect(page.getByText('Node created')).toBeVisible()
})

test('edit conflict offers a reload and viewer cannot edit', async ({ page }) => {
  await page.goto('/inventory/sample-1')
  await page.getByRole('button', { name: 'Edit' }).click()
  const name = page.getByRole('textbox', { name: 'Name' })
  await name.fill('sim-vigor3912s-edited')
  await page.evaluate(() => localStorage.setItem('nm-mock-inventory-conflict', '412'))
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(
    page.getByText('Someone else changed this node. Reload to see their changes.'),
  ).toBeVisible()

  await page.setExtraHTTPHeaders({ 'x-nm-persona': 'viewer' })
  await page.goto('/inventory/sample-1')
  const edit = page.getByRole('button', { name: 'Edit' })
  await expect(edit).toBeDisabled()
  await expect(page.getByText('Requires permission inventory.write').first()).toBeVisible()
})
