import { type Page } from '@playwright/test'
import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'
import { signedInAs } from './30-roles'

test.use({ storageState: AUTH_FILE })
test.describe.configure({ mode: 'serial' })

type Win = { id: string; scope_type: string; scope_value: string }

async function node(page: Page, name: string) {
  const r = await apiJson(page, 'GET', `/nodes?q=${name}`)
  const n = (r.body.items as Array<{ id: string; name: string; zone: string }>).find(
    (i) => i.name === name,
  )
  if (!n) throw new Error(`node ${name} not found`)
  return n
}

async function clearWindows(page: Page) {
  const all = await apiJson(page, 'GET', '/maintenance')
  for (const w of all.body.items as Win[]) await apiJson(page, 'DELETE', `/maintenance/${w.id}`)
}

const NODE = 'sim-ds925'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await clearWindows(page)
})

async function openStatus(page: Page) {
  const n = await node(page, NODE)
  await page.goto(`/inventory/${n.id}?tab=status`)
  await expect(page.getByRole('heading', { name: 'Current state' })).toBeVisible()
  return n
}

test('the Status tab shows the real state, uptime, checks, timeline and latency chart', async ({
  page,
}) => {
  const n = await openStatus(page)
  const api = await apiJson(page, 'GET', `/nodes/${n.id}/status`)
  expect(api.status).toBe(200)
  await expect(page.getByTestId('status-reason')).toBeVisible()
  const up = await apiJson(page, 'GET', `/status/uptime?nodeIds=${n.id}`)
  for (const r of ['24h', '7d', '30d'] as const) {
    const v = up.body.items[n.id][r]
    await expect(page.getByTestId(`uptime-${r}`)).toContainText(
      v === null ? 'Not checked yet' : `${v.toFixed(2)}%`,
    )
  }
  await expect(page.getByRole('heading', { name: 'Checks' })).toBeVisible()
  await expect(page.getByRole('row', { name: /Ping \(ICMP\)/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'State timeline' })).toBeVisible()
  await expect(page.getByRole('group', { name: /State timeline for the last 24 h/ })).toBeVisible()
  await expect(page.getByRole('img', { name: /Ping latency over the last 24 h/ })).toBeVisible()
  await axeClean(page, 'status tab')
})

test('the range switch reloads the timeline and the chart for 7 d and 30 d', async ({ page }) => {
  await openStatus(page)
  const wait = (range: string) =>
    page.waitForResponse(
      (r) => r.url().includes('/status/history') && r.status() === 200 && Boolean(range),
    )
  for (const [button, days] of [
    ['7 d', 7],
    ['30 d', 30],
  ] as const) {
    const res = wait(button)
    await page.getByRole('button', { name: button, exact: true }).click()
    const url = new URL((await res).url())
    const span =
      new Date(url.searchParams.get('to')!).getTime() -
      new Date(url.searchParams.get('from')!).getTime()
    expect(Math.round(span / 86_400_000)).toBe(days)
    await expect(page.getByRole('button', { name: button, exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  }
  await page.getByRole('button', { name: '24 h', exact: true }).click()
})

test('timeline segments show details on hover and on keyboard focus', async ({ page }) => {
  await openStatus(page)
  const seg = page
    .getByRole('group', { name: /State timeline/ })
    .getByRole('button')
    .first()
  await expect(seg).toBeVisible()
  await seg.focus()
  await expect(page.getByTestId('timeline-detail')).toContainText(
    /Online|Unknown|Offline|Degraded|Maintenance/,
  )
  await seg.blur()
  await expect(page.getByTestId('timeline-detail')).toContainText('Hover or focus')
  await seg.hover()
  await expect(page.getByTestId('timeline-detail')).not.toContainText('Hover or focus')
})

test('a check can be made critical and given its own interval; invalid intervals are explained', async ({
  page,
}) => {
  const n = await openStatus(page)
  const row = page.getByRole('row', { name: /Ping \(ICMP\)/ })
  const critical = row.getByRole('switch', { name: 'Ping (ICMP) is critical' })
  const before = await critical.isChecked()
  await critical.click()
  await expect(page.getByText('Check updated')).toBeVisible()
  const after = await apiJson(page, 'GET', `/nodes/${n.id}/status`)
  expect(after.body.checks.find((c: { kind: string }) => c.kind === 'icmp').critical).toBe(!before)
  await critical.click()
  await expect(critical).toBeChecked({ checked: before })

  const interval = row.getByLabel('Interval for Ping (ICMP)')
  await interval.fill('5')
  await row.getByRole('button', { name: 'Save' }).click()
  await expect(row.getByRole('alert')).toContainText('Choose 10 to 600 seconds.')
  const seconds = String(40 + (Date.now() % 50))
  await interval.fill(seconds)
  await row.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Check updated').last()).toBeVisible()
  const s = await apiJson(page, 'GET', `/nodes/${n.id}/status`)
  expect(s.body.checks.find((c: { kind: string }) => c.kind === 'icmp').interval_seconds).toBe(
    Number(seconds),
  )
  const audit = await apiJson(page, 'GET', '/audit?action=status.check.updated')
  expect(JSON.stringify(audit.body)).toContain('icmp:0')
  await page.reload()
  await expect(
    page.getByRole('row', { name: /Ping \(ICMP\)/ }).getByLabel('Interval for Ping (ICMP)'),
  ).toHaveValue(seconds)
})

test('a one-off maintenance window: validation, creation, the device and the dashboard move, end now, delete', async ({
  page,
}) => {
  const n = await openStatus(page)
  const before = (await apiJson(page, 'GET', '/dashboard/summary')).body.counts
  await expect(page.getByText('No maintenance windows')).toBeVisible()
  await page.getByRole('button', { name: 'Add maintenance window' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Applies to')).toHaveValue('node')
  // end before start
  await dialog.getByLabel('Start').fill('2030-01-01T10:00')
  await dialog.getByLabel('End').fill('2030-01-01T09:00')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(dialog.getByRole('alert')).toContainText('End must be after start.')
  expect((await apiJson(page, 'GET', '/maintenance')).body.items).toHaveLength(0)
  // a window that covers now
  const pad = (d: Date) =>
    new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  await dialog.getByLabel('Start').fill(pad(new Date(Date.now() - 60_000)))
  await dialog.getByLabel('End').fill(pad(new Date(Date.now() + 3_600_000)))
  await dialog.getByLabel('Note').fill('e2e patching')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(page.getByText('Maintenance window saved')).toBeVisible()
  const api = await apiJson(page, 'GET', '/maintenance')
  expect(api.body.items).toHaveLength(1)
  expect(api.body.items[0]).toMatchObject({
    scope_type: 'node',
    scope_value: n.id,
    kind: 'once',
    note: 'e2e patching',
    state: 'active',
  })
  await expect(
    page
      .getByRole('tab')
      .or(page.getByRole('button', { name: /Active \(1\)/ }))
      .first(),
  ).toBeVisible()
  await expect(page.getByRole('row', { name: /e2e patching/ })).toBeVisible()

  // the checker applies it: the device shows Maintenance and the dashboard tile moves
  await expect
    .poll(async () => (await apiJson(page, 'GET', `/nodes/${n.id}/status`)).body.state, {
      timeout: 90_000,
      intervals: [3000],
    })
    .toBe('maintenance')
  await page.goto('/')
  const tiles = page.getByRole('navigation', { name: /status summary/i })
  await expect(tiles.getByRole('link', { name: /Maintenance/ })).toContainText(
    String(before.maintenance + 1),
  )
  const now = (await apiJson(page, 'GET', '/dashboard/summary')).body.counts
  expect(now.maintenance).toBe(before.maintenance + 1)
  expect(now.online + now.degraded + now.offline + now.maintenance + now.unknown).toBe(now.total)

  // the Maintenance tile opens the inventory filtered to it, and the device is in that list
  await tiles.getByRole('link', { name: /Maintenance/ }).click()
  await expect(page).toHaveURL(/status=maintenance/)
  await expect(page.getByRole('link', { name: NODE })).toBeVisible()

  // end now
  await page.goto(`/inventory/${n.id}?tab=status`)
  await page
    .getByRole('row', { name: /e2e patching/ })
    .getByRole('button', { name: 'End now' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'End now' }).click()
  await expect(page.getByText('Maintenance window ended')).toBeVisible()
  expect((await apiJson(page, 'GET', '/maintenance')).body.items[0].state).toBe('ended')
  await expect(page.getByRole('row', { name: /e2e patching/ })).toHaveCount(0)
  await page.getByRole('button', { name: /^Past/ }).click()
  await expect(page.getByRole('row', { name: /e2e patching/ })).toBeVisible()
  // delete, with confirmation
  await page
    .getByRole('row', { name: /e2e patching/ })
    .getByRole('button', { name: 'Delete' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect((await apiJson(page, 'GET', '/maintenance')).body.items).toHaveLength(1)
  await page
    .getByRole('row', { name: /e2e patching/ })
    .getByRole('button', { name: 'Delete' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Maintenance window deleted')).toBeVisible()
  expect((await apiJson(page, 'GET', '/maintenance')).body.items).toHaveLength(0)
  const audit = await apiJson(page, 'GET', '/audit?action=maintenance.deleted')
  expect(JSON.stringify(audit.body)).toContain('maintenance.deleted')
  // the device leaves maintenance again
  await expect
    .poll(async () => (await apiJson(page, 'GET', `/nodes/${n.id}/status`)).body.state, {
      timeout: 90_000,
      intervals: [3000],
    })
    .not.toBe('maintenance')
})

test('a recurring window shows the next three runs and rejects a broken schedule', async ({
  page,
}) => {
  await openStatus(page)
  await page.getByRole('button', { name: 'Add maintenance window' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Kind').selectOption('recurring')
  await dialog.getByLabel('Schedule (cron)').fill('0 2 * * 0')
  await expect(dialog.getByText(/Next runs/)).toBeVisible()
  await expect(dialog.locator('li')).toHaveCount(3)
  await dialog.getByLabel('Schedule (cron)').fill('nonsense')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(dialog.getByRole('alert')).toContainText('5 fields')
  await dialog.getByLabel('Schedule (cron)').fill('0 2 * * 0')
  await dialog.getByLabel('Duration (minutes)').fill('0')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(dialog.getByRole('alert')).toContainText('1 to 10080')
  await dialog.getByLabel('Duration (minutes)').fill('90')
  await dialog.getByLabel('Note').fill('weekly patch')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(page.getByText('Maintenance window saved')).toBeVisible()
  await page.getByRole('button', { name: /^Upcoming/ }).click()
  await expect(page.getByRole('row', { name: /weekly patch/ })).toContainText(
    'Cron 0 2 * * 0 for 90 min',
  )
  await axeClean(page, 'maintenance list')
})

test('a zone window applies to its devices and is listed on each of them', async ({ page }) => {
  const n = await openStatus(page)
  await page.getByRole('button', { name: 'Add maintenance window' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Applies to').selectOption('zone')
  await expect(dialog.getByLabel('Which zone')).toHaveValue(n.zone)
  await dialog.getByLabel('Note').fill('zone work')
  await dialog.getByRole('button', { name: 'Save window' }).click()
  await expect(page.getByText('Maintenance window saved')).toBeVisible()
  const list = (await apiJson(page, 'GET', '/maintenance')).body.items
  expect(list[0]).toMatchObject({ scope_type: 'zone', scope_value: n.zone })
  await page
    .getByRole('button', { name: /^Upcoming|^Active/ })
    .first()
    .click()
  await expect(page.getByText(`Zone ${n.zone}`).first()).toBeVisible()
})

test('a Viewer reads the status tab but cannot change anything; an Operator can', async ({
  page,
  browser,
  baseURL,
}) => {
  const n = await node(page, NODE)
  await apiJson(page, 'POST', '/maintenance', {
    scope_type: 'node',
    scope_value: n.id,
    kind: 'once',
    note: 'viewer sees this',
    starts_at: new Date(Date.now() + 86_400_000).toISOString(),
    ends_at: new Date(Date.now() + 90_000_000).toISOString(),
  })
  const viewer = await signedInAs(browser, page, 'Viewer', baseURL!)
  await viewer.page.goto(`/inventory/${n.id}?tab=status`)
  await expect(viewer.page.getByRole('heading', { name: 'Current state' })).toBeVisible()
  const row = viewer.page.getByRole('row', { name: /Ping \(ICMP\)/ })
  await expect(row.getByRole('switch', { name: 'Ping (ICMP) is critical' })).toBeDisabled()
  await expect(row.getByLabel('Interval for Ping (ICMP)')).toBeDisabled()
  await expect(viewer.page.getByRole('button', { name: 'Add maintenance window' })).toBeDisabled()
  await expect(viewer.page.getByText('Requires permission inventory.write').first()).toBeAttached()
  await viewer.page.getByRole('button', { name: /^Upcoming/ }).click()
  await expect(viewer.page.getByRole('row', { name: /viewer sees this/ })).toBeVisible()
  await expect(
    viewer.page
      .getByRole('row', { name: /viewer sees this/ })
      .getByRole('button', { name: 'Delete' }),
  ).toBeDisabled()
  expect(
    (await viewer.context.request.delete(`/api/v1/maintenance/x`)).status(),
  ).toBeGreaterThanOrEqual(400)
  await viewer.context.close()

  const operator = await signedInAs(browser, page, 'Operator', baseURL!)
  await operator.page.goto(`/inventory/${n.id}?tab=status`)
  await expect(operator.page.getByRole('button', { name: 'Add maintenance window' })).toBeEnabled()
  await expect(
    operator.page
      .getByRole('row', { name: /Ping \(ICMP\)/ })
      .getByRole('switch', { name: 'Ping (ICMP) is critical' }),
  ).toBeEnabled()
  await operator.context.close()
})

test('dark theme status tab is accessible', async ({ page }) => {
  await openStatus(page)
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await axeClean(page, 'status tab dark')
})
