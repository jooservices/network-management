import AxeBuilder from '@axe-core/playwright'
import { expect, test } from './fixtures'

type AxeViolation = {
  id: string
  impact?: string | null
  nodes: { html: string }[]
}

const version = {
  version: '1.4.0',
  commit: 'abc123',
  built: '2026-01-01T00:00:00Z',
}

function blockingViolations(violations: AxeViolation[]) {
  return violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => node.html),
    }))
}

test('placeholder home page shows the version and recovers from a server error', async ({
  page,
}) => {
  await page.route('**/api/v1/version', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(version),
    })
  })

  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Network Management' })).toBeVisible()
  await expect(page.getByText('1.4.0', { exact: true })).toBeVisible()
  await expect(page.getByText('abc123', { exact: true })).toBeVisible()

  const loaded = await new AxeBuilder({ page }).analyze()
  expect(blockingViolations(loaded.violations)).toEqual([])
  await expect(page).toHaveScreenshot('home.png')

  await page.route('**/api/v1/version', async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Server error',
        status: 500,
        detail: 'The version endpoint failed.',
        code: 'version_unavailable',
      }),
    })
  })

  await page.reload()
  await expect(page.getByText('Could not reach the server.')).toBeVisible()
  const retry = page.getByRole('button', { name: 'Retry' })
  await expect(retry).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(retry).toBeFocused()
  await expect(retry).toHaveCSS('outline-style', 'solid')

  const failed = await new AxeBuilder({ page }).analyze()
  expect(blockingViolations(failed.violations)).toEqual([])
})
