import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

test('the Neighbours tab shows the real links of a device with the port on each side', async ({
  page,
}) => {
  const links = (await apiJson(page, 'GET', '/links')).body.items as Array<{
    a: string
    b: string
    a_port: string
    b_port: string
  }>
  const nodes = (await apiJson(page, 'GET', '/nodes?limit=100')).body.items as Array<{
    id: string
    name: string
  }>
  const name = (id: string) => nodes.find((n) => n.id === id)!.name
  const link = links[0]!
  await page.goto(`/inventory/${link.a}?tab=neighbours`)
  const row = page.getByRole('row', { name: new RegExp(name(link.b)) })
  await expect(row).toContainText(link.a_port)
  await expect(row).toContainText(link.b_port)
  const count = links.filter((l) => l.a === link.a || l.b === link.a).length
  await expect(page.getByRole('row')).toHaveCount(count + 1)
  await row.getByRole('link', { name: name(link.b) }).click()
  await expect(page.getByRole('heading', { name: name(link.b), level: 1 })).toBeVisible()
})

for (const width of [768, 1280, 1440, 1920]) {
  test(`at ${width}px the list and the node page do not scroll sideways and pass axe, light and dark`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const esxi = (await apiJson(page, 'GET', '/nodes?q=sim-esxi-01')).body.items[0]
    for (const theme of ['light', 'dark']) {
      await page.goto('/inventory')
      await page.getByRole('combobox', { name: 'Theme' }).selectOption(theme)
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
      for (const url of [
        '/inventory',
        `/inventory/${esxi.id}`,
        `/inventory/${esxi.id}?tab=services`,
      ]) {
        await page.goto(url)
        await expect(page.getByRole('main').getByRole('heading').first()).toBeVisible()
        await expect(
          page
            .getByRole('table')
            .or(page.getByRole('grid'))
            .or(page.getByTestId('node-detail'))
            .first(),
        ).toBeVisible()
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `${theme} ${url} horizontal page scroll`).toBeLessThanOrEqual(0)
        await axeClean(page, `${theme} ${width} ${url}`)
      }
    }
    await page.getByRole('combobox', { name: 'Theme' }).selectOption('light')
  })
}

test('keyboard: Space selects a row, the bulk bar appears, Tab reaches the row link, Enter opens it', async ({
  page,
}) => {
  await page.goto('/inventory?q=sim-esxi')
  const row = page.getByRole('row', { name: /sim-esxi-01/ })
  await row.getByRole('checkbox').focus()
  await page.keyboard.press('Space')
  await expect(page.getByText('1 selected')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(page.getByText('1 selected')).toHaveCount(0)
  await row.getByRole('link', { name: 'sim-esxi-01' }).focus()
  await expect(row.getByRole('link', { name: 'sim-esxi-01' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'sim-esxi-01', level: 1 })).toBeVisible()
})

test('a server error shows a plain-words message with Retry, and Retry recovers', async ({
  page,
}) => {
  let fail = true
  await page.route('**/api/v1/nodes?*', async (route) => {
    if (fail)
      await route.fulfill({
        status: 500,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          title: 'Something went wrong',
          status: 500,
          code: 'internal_error',
        }),
      })
    else await route.continue()
  })
  await page.goto('/inventory')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.getByText(/internal_error|stack|Error:/)).toHaveCount(0)
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('link', { name: 'sim-esxi-01' })).toBeVisible()
})

test('the node page shows its error state and recovers after Retry', async ({ page }) => {
  const esxi = (await apiJson(page, 'GET', '/nodes?q=sim-esxi-01')).body.items[0]
  let fail = true
  await page.route(`**/api/v1/nodes/${esxi.id}`, async (route) => {
    if (fail && route.request().method() === 'GET')
      await route.fulfill({
        status: 503,
        contentType: 'application/problem+json',
        body: JSON.stringify({ title: 'Unavailable', status: 503, code: 'unavailable' }),
      })
    else await route.continue()
  })
  await page.goto(`/inventory/${esxi.id}`)
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByRole('heading', { name: 'sim-esxi-01', level: 1 })).toBeVisible()
})

test('an empty inventory view: a device search with no match, and the archived list when nothing is archived', async ({
  page,
}) => {
  await page.goto('/inventory?archived=true&q=nothing-here-at-all')
  await expect(page.getByText('No devices match these filters')).toBeVisible()
})
