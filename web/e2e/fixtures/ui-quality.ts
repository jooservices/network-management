import AxeBuilder from '@axe-core/playwright'
import { test as base, expect, type Page } from '@playwright/test'

const widths = [1280, 1440, 1920, 768] as const
const colorSchemes = ['light', 'dark'] as const

function isBrowserStatusLine(text: string): boolean {
  return text.startsWith('Failed to load resource: the server responded with a status of')
}

export const uiQuality = base.extend({
  page: async ({ page }, use) => {
    const problems: string[] = []

    page.on('console', (message) => {
      if (message.type() !== 'error') {
        return
      }
      const text = message.text()
      if (isBrowserStatusLine(text)) {
        return
      }
      problems.push(`console error: ${text}`)
    })
    page.on('pageerror', (error) => {
      problems.push(`page error: ${error.message}`)
    })
    page.on('requestfailed', (request) => {
      const errorText = request.failure()?.errorText ?? ''
      if (errorText.includes('ERR_ABORTED')) {
        return
      }
      problems.push(`failed request: ${request.method()} ${request.url()} ${errorText}`.trim())
    })

    await use(page)
    expect(problems, problems.join('\n')).toEqual([])
  },
})

export async function expectScreens(page: Page, name: string): Promise<void> {
  await page.addStyleTag({
    content:
      '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}',
  })
  await page.evaluate(() => document.fonts.ready)

  for (const width of widths) {
    for (const colorScheme of colorSchemes) {
      await page.setViewportSize({ width, height: 800 })
      await page.emulateMedia({ colorScheme })
      await expect
        .poll(async () => page.locator('html').getAttribute('data-theme'), {
          timeout: 5_000,
        })
        .toBe(colorScheme)
      await page.evaluate(() => {
        const active = document.activeElement
        if (active instanceof HTMLElement) {
          active.blur()
        }
      })

      const analysis = await new AxeBuilder({ page }).analyze()
      const blocking = analysis.violations
        .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
        .map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.map((node) => node.html),
        }))
      expect(blocking, `${name} ${width}px ${colorScheme}`).toEqual([])
      await expect(page).toHaveScreenshot(`${name}-${width}-${colorScheme}.png`)
    }
  }
}

export { expect }
