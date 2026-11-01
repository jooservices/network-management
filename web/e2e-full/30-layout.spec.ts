import { type Page } from '@playwright/test'
import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

const WIDTHS = [768, 1280, 1440, 1920]
const THEMES = ['light', 'dark'] as const

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme)
}

async function noHorizontalScroll(page: Page, label: string) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  )
  expect(over, `${label}: horizontal scroll`).toBeLessThanOrEqual(0)
}

const PAGES: Array<{ path: string; ready: RegExp }> = [
  { path: '/settings', ready: /^Organisation$/ },
  { path: '/settings/jobs', ready: /^Schedules$/ },
  { path: '/settings/system', ready: /^System$/ },
  { path: '/settings/vault', ready: /^Vault status$/ },
  { path: '/settings/about', ready: /^About$/ },
]

for (const width of WIDTHS) {
  test(`settings pages fit at ${width} px in both themes`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    for (const { path, ready } of PAGES) {
      await page.goto(path)
      await expect(page.getByRole('heading', { name: ready }).first()).toBeVisible()
      for (const theme of THEMES) {
        await setTheme(page, theme)
        await noHorizontalScroll(page, `${path} ${theme} ${width}`)
        if (width === 768 || width === 1920) {
          await page.screenshot({
            path: testInfo.outputPath(`${path.replaceAll('/', '_')}-${theme}-${width}.png`),
            fullPage: true,
          })
        }
      }
      await axeClean(page, `${path} ${width} dark`)
    }
  })

  test(`the node Status tab fits at ${width} px in both themes`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    const r = await apiJson(page, 'GET', '/nodes?q=sim-ds925')
    const id = r.body.items.find((n: { name: string }) => n.name === 'sim-ds925').id
    await page.goto(`/inventory/${id}?tab=status`)
    await expect(page.getByRole('heading', { name: 'Maintenance windows' })).toBeVisible()
    await expect(page.getByRole('img', { name: /Ping latency/ })).toBeVisible()
    for (const theme of THEMES) {
      await setTheme(page, theme)
      await noHorizontalScroll(page, `status ${theme} ${width}`)
      await axeClean(page, `status ${theme} ${width}`)
      if (width === 768 || width === 1280) {
        await page.screenshot({
          path: testInfo.outputPath(`status-${theme}-${width}.png`),
          fullPage: true,
        })
      }
    }
  })
}
