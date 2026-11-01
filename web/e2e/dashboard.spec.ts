import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

test('owner dashboard filters inventory and stays accessible across screen sizes and themes', async ({
  page,
}) => {
  test.setTimeout(180_000)
  await page.goto('/')

  await expect(page).toHaveTitle('Dashboard')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await expect(page.getByRole('status', { name: 'Live' })).toBeVisible()
  await expect(page.getByRole('link', { name: '23 Total' })).toHaveAttribute(
    'href',
    /\/inventory\?status=all/,
  )
  await expect(page.getByRole('link', { name: /1 Offline/ })).toContainText('1 powered off')
  await expect(page.getByRole('region', { name: 'Needs attention' })).toBeVisible()
  await expect(page.getByText('By type')).toBeVisible()
  await expect(page.getByText('By zone')).toBeVisible()
  await expect(page.getByRole('link', { name: '7 devices waiting for review' })).toHaveAttribute(
    'href',
    /tab=unrecognised/,
  )
  await expect(page.getByRole('heading', { name: 'Audit highlights' })).toBeVisible()

  await page.getByRole('link', { name: /1 Offline/ }).click()
  await expect(page).toHaveURL(/\/inventory\?status=offline/)
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible()

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  for (const width of [1280, 1440, 1920, 768]) {
    await page.setViewportSize({ width, height: 800 })
    const [documentWidth, viewportWidth] = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.clientWidth,
    ])
    expect(documentWidth, `${width}px dashboard horizontal overflow`).toBeLessThanOrEqual(
      viewportWidth,
    )
  }
  await expectScreens(page, 'dashboard')
})
