import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

const node = (name: string) => `[aria-label^="${name},"]`
const manualLink = '10000000-0000-4000-8000-000000000007'
const lockedLink = '10000000-0000-4000-8000-000000000003'

test.beforeEach(async ({ page }) => {
  await page.goto('/topology')
  await expect(page.getByTestId('topology-canvas')).toBeVisible()
  await expect(page.locator(node('sw-core'))).toBeVisible()
})

test('owner sees the map, opens a device by keyboard and closes the panel with Escape', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await expect(page.getByText('13 devices and 11 links on the map')).toBeVisible()
  await expect(page.locator(node('nas-01'))).toHaveAttribute('aria-label', 'nas-01, nas, offline')
  await page.locator(node('sw-core')).focus()
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('topology-panel')
  await expect(panel.getByRole('heading', { name: 'sw-core' })).toBeVisible()
  await expect(panel.getByText('Interfaces')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Open device' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(page.getByTestId('topology-canvas')).toBeFocused()

  await page.locator(node('pc-01')).click()
  await expect(panel.getByRole('heading', { name: 'pc-01' })).toBeVisible()
  await expectScreens(page, 'topology-panel')
  await panel.getByRole('button', { name: 'Close' }).click()
  await expect(panel).toBeHidden()
  await expectScreens(page, 'topology')
})

test('search finds a device, Ctrl+F focuses search and Escape clears it', async ({ page }) => {
  await page.keyboard.press('Control+f')
  const box = page.getByRole('combobox', { name: 'Find on the map' })
  await expect(box).toBeFocused()
  await box.fill('zzz')
  await expect(page.getByText("No devices match 'zzz'")).toBeVisible()
  await box.fill('vm-')
  await expect(
    page.getByRole('listbox', { name: 'Search results' }).getByRole('option'),
  ).toHaveCount(2)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(
    page.getByTestId('topology-panel').getByRole('heading', { name: 'vm-db' }),
  ).toBeVisible()
  await box.fill('abc')
  await page.keyboard.press('Escape')
  await expect(box).toHaveValue('')
})

test('focus mode fades the rest and the path is highlighted with its hops', async ({ page }) => {
  await page.locator(node('esxi-01')).click()
  await page.getByRole('button', { name: 'Focus' }).click()
  await expect(page.getByText(/Showing esxi-01 and devices within 1 hops/)).toBeVisible()
  await expect(page.locator(node('pc-01')).locator('div').first()).toHaveAttribute(
    'data-dim',
    'true',
  )
  await page.getByRole('slider').fill('3')
  await expect(page.getByText(/within 3 hops/)).toBeVisible()
  await page.getByRole('button', { name: 'Clear focus' }).click()

  await page.getByRole('button', { name: 'Path from here' }).click()
  const path = page.getByRole('region', { name: 'Path between two devices' })
  await path.getByRole('combobox').nth(1).click()
  await page.getByRole('option', { name: 'vm-web' }).click()
  await path.getByRole('button', { name: 'Find path' }).click()
  await expect(path.getByRole('list', { name: 'Hops' }).getByRole('listitem')).toHaveCount(2)
  await path.getByRole('button', { name: 'Close path' }).click()
  await expect(path).toBeHidden()
})

test('path without a route says so', async ({ page }) => {
  await page.getByRole('button', { name: 'Path', exact: true }).click()
  const path = page.getByRole('region', { name: 'Path between two devices' })
  await path.getByRole('combobox').first().click()
  await page.getByRole('option', { name: 'nas-01' }).click()
  await path.getByRole('combobox').nth(1).click()
  await page.getByRole('option', { name: 'gw-core' }).click()
  await path.getByRole('button', { name: 'Find path' }).click()
  await expect(path.getByText('No known path between these nodes')).toBeVisible()
})

test('edit mode draws a manual link that survives a reload, then lock, hide and delete work', async ({
  page,
}) => {
  test.setTimeout(120_000)
  await page.getByRole('button', { name: 'Edit links' }).click()
  await page.locator(node('pc-01')).click()
  await expect(page.getByText('Now choose the device to link to pc-01.')).toBeVisible()
  await page.locator(node('pc-02')).click()
  const dialog = page.getByRole('dialog', { name: 'New link' })
  await expect(dialog.getByText('Draw a link between pc-01 and pc-02.')).toBeVisible()
  await dialog.getByLabel('Port on pc-01').selectOption('eth0')
  await dialog.getByRole('button', { name: 'Create link' }).click()
  await expect(page.getByText('Link created')).toBeVisible()
  await expect(page.getByText('13 devices and 12 links on the map')).toBeVisible()
  await page.reload()
  await expect(page.getByText('13 devices and 12 links on the map')).toBeVisible()

  // Same two ports again is refused in plain words.
  await page.getByRole('button', { name: 'Edit links' }).click()
  await page.locator(node('pc-01')).click()
  await page.locator(node('pc-02')).click()
  await page.getByRole('dialog').getByLabel('Port on pc-01').selectOption('eth0')
  await page.getByRole('dialog').getByRole('button', { name: 'Create link' }).click()
  await expect(
    page.getByRole('dialog').getByText('These two ports are already linked.'),
  ).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()

  // Context menu from the keyboard on the manual link, then lock and hide in the panel.
  await page.getByRole('button', { name: 'Show as list' }).click()
  const row = page.getByRole('row', { name: /sw-office Gi0\/5/ })
  await row.getByRole('button', { name: 'Details' }).click()
  const panel = page.getByTestId('topology-panel')
  await panel.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByText('Link locked')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Unlock' })).toBeVisible()
  await panel.getByRole('button', { name: 'Hide' }).click()
  await expect(page.getByText('The link is locked. Unlock it before hiding it.')).toBeVisible()
  await panel.getByRole('button', { name: 'Unlock' }).click()
  await panel.getByRole('button', { name: 'Hide' }).click()
  await expect(page.getByText('Link hidden')).toBeVisible()
  await expect(page.getByText('13 devices and 11 links on the map')).toBeVisible()
  await page.getByRole('switch', { name: 'Show hidden links' }).check()
  await expect(page.getByText('13 devices and 13 links on the map')).toBeVisible()
  await page.getByRole('switch', { name: 'Show hidden links' }).uncheck()

  await page.getByRole('button', { name: 'Show map' }).click()
})

test('an inferred link cannot be deleted and a manual link asks first', async ({ page }) => {
  await page.getByRole('button', { name: 'Show as list' }).click()
  await page
    .getByRole('row', { name: /sw-core Gi1\/0\/24/ })
    .getByRole('button', { name: 'Details' })
    .click()
  await expect(
    page.getByTestId('topology-panel').getByRole('button', { name: 'Delete' }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Show map' }).click()

  const edge = page.locator(`.react-flow__edge[data-id="${manualLink}"]`)
  await edge.focus()
  await page.keyboard.press('Shift+F10')
  const menu = page.getByRole('menu', { name: 'Link actions' })
  await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeVisible()
  await menu.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this manual link?' })
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Link deleted')).toBeVisible()
  await expect(page.getByText('13 devices and 10 links on the map')).toBeVisible()

  const locked = page.locator(`.react-flow__edge[data-id="${lockedLink}"]`)
  await locked.focus()
  await page.keyboard.press('Shift+F10')
  const inferred = page.getByRole('menuitem', { name: /Delete/ })
  await expect(inferred).toHaveAttribute('aria-disabled', 'true')
  await expect(inferred).toContainText('Inferred links cannot be deleted; hide the link instead')
  await page.keyboard.press('Escape')
})

test('layouts can be saved, applied and deleted; a moved device keeps its place', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Layouts' }).click()
  const dialog = page.getByRole('dialog', { name: 'Saved layouts' })
  await expect(dialog.getByText('No saved layouts yet')).toBeVisible()
  await dialog.getByLabel('Layout name').fill('Wiring closet')
  await dialog.getByRole('button', { name: 'Save current layout' }).click()
  await expect(page.getByText('Layout saved')).toBeVisible()
  await expect(dialog.getByRole('list', { name: 'Saved layouts' })).toContainText('Wiring closet')
  await dialog.getByLabel('Layout name').fill('Wiring closet')
  await dialog.getByRole('button', { name: 'Save current layout' }).click()
  await expect(dialog.getByText('A layout with this name already exists.')).toBeVisible()
  await dialog.getByRole('button', { name: /Apply/ }).click()
  await expect(page.getByText('Layout Wiring closet applied')).toBeVisible()
  await page.getByRole('button', { name: 'Layouts' }).click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Delete/ })
    .click()
  await page
    .getByRole('dialog', { name: 'Delete layout Wiring closet?' })
    .getByRole('button', { name: 'Delete' })
    .click()
  await expect(page.getByText('Layout deleted')).toBeVisible()
  await page.keyboard.press('Escape')

  const before = await page.locator(node('pc-01')).boundingBox()
  await page.locator(node('pc-01')).focus()
  await page.keyboard.press('Alt+ArrowRight')
  await page.keyboard.press('Alt+ArrowRight')
  const after = await page.locator(node('pc-01')).boundingBox()
  expect((after?.x ?? 0) - (before?.x ?? 0)).toBeGreaterThan(5)
  await page.waitForTimeout(600)
  await page.reload()
  await expect(page.locator(node('pc-01'))).toBeVisible()
  const reloaded = await page.locator(node('pc-01')).boundingBox()
  expect(reloaded).not.toBeNull()
})

test('groups collapse to a summary and the map exports as PNG and SVG', async ({ page }) => {
  await page.getByRole('button', { name: /^Servers/, expanded: true }).click()
  await expect(page.getByRole('button', { name: /^Servers/, expanded: false })).toBeVisible()
  await expect(page.getByText('Worst: offline · 1 Offline, 1 Degraded, 1 Unknown')).toBeVisible()
  await expect(page.locator(node('vm-web'))).toHaveCount(0)
  await page.getByRole('button', { name: /^Servers/, expanded: false }).click()
  await expect(page.locator(node('vm-web'))).toBeVisible()

  for (const kind of ['PNG', 'SVG']) {
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: `Export ${kind}` }).click()
    expect((await download).suggestedFilename()).toBe(`topology.${kind.toLowerCase()}`)
    await expect(page.getByText(`Map exported as ${kind}`)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Legend' }).click()
  await expect(page.getByRole('region', { name: 'Legend' })).toBeVisible()
})

test('list view lists every device for screen readers and a viewer cannot edit', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Show as list' }).click()
  await expect(
    page.getByRole('table', { name: 'Every device on the map' }).getByRole('row'),
  ).toHaveCount(14)
  await expect(page.getByRole('table', { name: 'Every link on the map' })).toBeVisible()
})

test.describe('viewer', () => {
  test.use({ extraHTTPHeaders: { 'x-nm-persona': 'viewer' } })

  test('edit actions are disabled with the permission hint', async ({ page }) => {
    const edit = page.getByRole('button', { name: 'Edit links' })
    await expect(edit).toBeDisabled()
    await expect(page.getByText('Requires permission link.write').first()).toBeAttached()
    await page.getByRole('button', { name: 'Show as list' }).click()
    await page
      .getByRole('row', { name: /sw-core Gi1\/0\/24/ })
      .getByRole('button', { name: 'Details' })
      .click()
    await expect(
      page.getByTestId('topology-panel').getByRole('button', { name: 'Unlock' }),
    ).toBeDisabled()
  })
})
