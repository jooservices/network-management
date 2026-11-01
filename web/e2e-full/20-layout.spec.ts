import { apiJson, AUTH_FILE, axeClean, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(120_000)

const widths = [768, 1280, 1440, 1920]

test('vault and admin pages fit the screen (no clipped page, no sideways scroll) and pass axe in both themes', async ({
  page,
}) => {
  await page.goto('/')
  const nodes = await apiJson(page, 'GET', '/nodes?limit=100')
  const nodeId = nodes.body.items.find((n: { name: string }) => n.name.startsWith('sim-')).id
  // make sure the lists have something in them
  await apiJson(page, 'POST', `/nodes/${nodeId}/credentials`, {
    label: `layout-${Date.now().toString(36)}`,
    kind: 'ssh',
    username: 'admin',
    secret: `Layout-Secret-${Date.now()}!`,
  })
  const pages: [string, string][] = [
    ['users', '/users'],
    ['roles', '/users?tab=roles'],
    ['tokens', '/users?tab=tokens'],
    ['audit', '/audit'],
    ['node credentials', `/vault/node/${nodeId}`],
    ['profiles', '/vault/profiles'],
  ]
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    for (const width of widths) {
      await page.setViewportSize({ width, height: 900 })
      for (const [label, url] of pages) {
        await page.goto(url)
        await expect(page.getByRole('main')).toBeVisible()
        await expect(page.getByText('This page hit a problem')).toHaveCount(0)
        await page.waitForLoadState('networkidle')
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(
          overflow,
          `${label} at ${width}px ${scheme}: page scrolls sideways`,
        ).toBeLessThanOrEqual(0)
        if (width >= 1280) {
          const wide = await page.evaluate(() =>
            [...document.querySelectorAll('table')]
              .map((t) => t.parentElement)
              .filter((w): w is HTMLElement => !!w && w.scrollWidth - w.clientWidth > 0)
              .map((w) => w.scrollWidth - w.clientWidth),
          )
          expect(wide, `${label} at ${width}px ${scheme}: a table scrolls sideways`).toEqual([])
        }
        if (width === 1280) await axeClean(page, `${label} ${scheme}`)
      }
    }
  }
})
