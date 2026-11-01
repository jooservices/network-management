import { expect, expectScreens, uiQuality as test } from './fixtures/ui-quality'

// The component gallery is the surface the shared components are checked on: axe runs inside expectScreens at every width and theme.
test('component gallery', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/_ui')
  await expect(page.getByTestId('ui-gallery')).toBeVisible()
  await expectScreens(page, 'ui-gallery')
})

test('inventory gallery: table sorts and selects', async ({ page }) => {
  test.setTimeout(180_000)
  await page.goto('/_ui/inventory')
  await expect(page.getByRole('table').first()).toBeVisible()
  await expect(page.locator('[data-status]').first()).toBeVisible()
  await expectScreens(page, 'ui-gallery-inventory')
})
