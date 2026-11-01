import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import { expect, uiQuality as test } from './fixtures/ui-quality'

const widths = [1280, 768] as const
const colorSchemes = ['light', 'dark'] as const

async function expectHeaderScreenshots(page: Page, state: string) {
  const header = page.getByRole('banner')
  const analysis = await new AxeBuilder({ page }).analyze()
  const blocking = analysis.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => violation.id)
  expect(blocking, `${state} header axe violations`).toEqual([])

  for (const width of widths) {
    for (const colorScheme of colorSchemes) {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme })
      await expect
        .poll(async () => page.locator('html').getAttribute('data-theme'), { timeout: 5_000 })
        .toBe(colorScheme)
      const documentWidth = await page.evaluate(() => document.documentElement.scrollWidth)
      const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth)
      expect(
        documentWidth,
        `${state} ${width}px ${colorScheme} horizontal overflow`,
      ).toBeLessThanOrEqual(viewportWidth)
      await expect(header).toHaveScreenshot(`header-${state}-${width}-${colorScheme}.png`, {
        // The retry countdown changes while this test captures all viewport and theme variants.
        maxDiffPixels: state === 'reconnecting' ? 64 : 0,
      })
    }
  }
}

test('header stays Live without changing its reserved space', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T00:00:00.000Z') })
  await page.goto('/')
  await expect(page.getByRole('status', { name: 'Live' })).toBeVisible()
  await expectHeaderScreenshots(page, 'live')
})

test('header announces reconnecting and shows the retry countdown', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T00:00:00.000Z') })
  await page.addInitScript(() => {
    ;(window as Window & { __NM_FAKE_WS_MODE__?: 'live' | 'disconnected' }).__NM_FAKE_WS_MODE__ =
      'disconnected'
  })
  await page.goto('/')
  await expect(page.getByRole('status', { name: /Reconnecting\.\.\. \d+s/ })).toBeVisible()
  await expectHeaderScreenshots(page, 'reconnecting')
})

test('header announces Offline after sixty seconds without a connection', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-02T00:00:00.000Z') })
  await page.addInitScript(() => {
    ;(window as Window & { __NM_FAKE_WS_MODE__?: 'live' | 'disconnected' }).__NM_FAKE_WS_MODE__ =
      'disconnected'
  })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await page.clock.runFor(61_000)
  await expect(
    page.getByRole('status', { name: 'Offline - data may be out of date' }),
  ).toBeVisible()
  await expectHeaderScreenshots(page, 'offline')
})
