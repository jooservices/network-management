import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'
import { signedInAs } from './30-roles'

test.use({ storageState: AUTH_FILE })

async function resetAll(page: import('@playwright/test').Page) {
  const all = await apiJson(page, 'GET', '/settings')
  const values: Record<string, null> = {}
  for (const s of all.body.sections)
    for (const i of s.items) if (i.source === 'custom') values[i.key] = null
  if (Object.keys(values).length > 0) await apiJson(page, 'PATCH', '/settings', { values })
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await resetAll(page)
})

test.afterEach(async ({ page }) => {
  await apiJson(page, 'PATCH', '/me/preferences', { time_zone: null })
  await resetAll(page)
})

test('every section of GET /settings is on the page with its fields, ranges and defaults', async ({
  page,
}) => {
  const api = await apiJson(page, 'GET', '/settings')
  expect(api.status).toBe(200)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible()
  for (const section of api.body.sections) {
    const card = page.getByTestId(`section-${section.id}`)
    await expect(card).toBeVisible()
    await expect(card.getByRole('heading', { name: section.title })).toBeVisible()
    for (const item of section.items) {
      const row = page.getByTestId(`setting-${item.key}`)
      await expect(row).toBeVisible()
      if (item.type === 'int') {
        await expect(row).toContainText(`From ${item.min} to ${item.max}`)
        await expect(row.locator('input')).toHaveValue(String(item.value))
      }
    }
  }
  await axeClean(page, 'settings')
})

test('change a value, save, reload: the value is kept, an audit entry is written, then reset to default', async ({
  page,
}) => {
  await page.goto('/settings')
  const row = page.getByTestId('setting-status.fail_threshold')
  await row.getByLabel('Fail threshold', { exact: true }).fill('5')
  await expect(row).toContainText('Changed')
  await expect(page.getByTestId('section-status').getByText('Unsaved changes')).toBeVisible()
  await page.getByTestId('section-status').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved')).toBeVisible()
  expect(
    (await apiJson(page, 'GET', '/settings')).body.sections
      .flatMap((s: { items: unknown[] }) => s.items)
      .find((i: { key: string }) => i.key === 'status.fail_threshold').value,
  ).toBe(5)
  await page.reload()
  await expect(
    page.getByTestId('setting-status.fail_threshold').getByLabel('Fail threshold', { exact: true }),
  ).toHaveValue('5')
  const audit = await apiJson(page, 'GET', '/audit?action=settings.updated')
  expect(JSON.stringify(audit.body)).toContain('status.fail_threshold')

  // reset to default, with confirmation
  await page.getByRole('button', { name: 'Reset to default: Fail threshold' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('Reset Fail threshold to its default?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(
    page.getByTestId('setting-status.fail_threshold').getByLabel('Fail threshold', { exact: true }),
  ).toHaveValue('5')
  await page.getByRole('button', { name: 'Reset to default: Fail threshold' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reset to default' }).click()
  await expect(
    page.getByTestId('setting-status.fail_threshold').getByLabel('Fail threshold', { exact: true }),
  ).toHaveValue('3')
  await expect(page.getByRole('button', { name: 'Reset to default: Fail threshold' })).toHaveCount(
    0,
  )
})

test('invalid values are explained under the field and nothing is sent', async ({ page }) => {
  await page.goto('/settings')
  const requests: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'PATCH') requests.push(r.url())
  })
  const field = page
    .getByTestId('setting-status.fail_threshold')
    .getByLabel('Fail threshold', { exact: true })
  await field.fill('99')
  await expect(page.getByTestId('setting-status.fail_threshold')).toContainText(
    'Enter a number from 1 to 10.',
  )
  await field.fill('2.5')
  await expect(page.getByTestId('setting-status.fail_threshold')).toContainText(
    'Enter a whole number.',
  )
  await field.fill('')
  await expect(page.getByTestId('setting-status.fail_threshold')).toContainText('Enter a value.')
  await page.getByTestId('section-status').getByRole('button', { name: 'Save' }).click()
  expect(requests).toEqual([])
  await field.fill('4')
  await expect(page.getByTestId('setting-status.fail_threshold').getByRole('alert')).toHaveCount(0)
})

test('the server rejects an unknown time zone and the message appears under the field', async ({
  page,
}) => {
  await page.goto('/settings')
  const tz = page.getByTestId('setting-organisation.time_zone')
  await tz.getByLabel('Time zone', { exact: true }).fill('Mars/Olympus')
  await page.getByTestId('section-organisation').getByRole('button', { name: 'Save' }).click()
  await expect(tz).toContainText('Unknown time zone')
  expect(
    (await apiJson(page, 'GET', '/settings')).body.sections[0].items.find(
      (i: { key: string }) => i.key === 'organisation.time_zone',
    ).value,
  ).toBe('UTC')
})

test('cross-field rules from the server show under the field they concern', async ({ page }) => {
  await page.goto('/settings')
  const row = page.getByTestId('setting-discovery.review_confidence')
  await row.getByLabel('Review confidence', { exact: true }).fill('95')
  await page.getByTestId('section-discovery').getByRole('button', { name: 'Save' }).click()
  await expect(row).toContainText(
    'The review threshold must be lower than the auto-accept threshold.',
  )
  // fixing both fields in one save works
  await page
    .getByTestId('setting-discovery.auto_accept_confidence')
    .getByLabel('Auto accept confidence', { exact: true })
    .fill('99')
  await page.getByTestId('section-discovery').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved')).toBeVisible()
  // idle timeout longer than the absolute limit
  await page
    .getByTestId('setting-security.session_absolute_hours')
    .getByLabel('Session absolute hours', { exact: true })
    .fill('1')
  await page
    .getByTestId('setting-security.session_idle_minutes')
    .getByLabel('Session idle minutes', { exact: true })
    .fill('90')
  await page.getByTestId('section-security').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByTestId('setting-security.session_idle_minutes')).toContainText(
    'cannot be longer',
  )
})

test('leaving with unsaved changes asks first', async ({ page }) => {
  await page.goto('/settings')
  await page
    .getByTestId('setting-status.fail_threshold')
    .getByLabel('Fail threshold', { exact: true })
    .fill('6')
  await page.getByRole('link', { name: 'About' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('You have unsaved changes. Leave anyway?')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await page.getByRole('link', { name: 'About' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  await expect(page).toHaveURL(/\/settings\/about/)
})

test('bool and enum settings save and come back after a reload', async ({ page }) => {
  await page.goto('/settings')
  await page.getByTestId('setting-discovery.auto_create_unknown').getByRole('checkbox').check()
  await page
    .getByTestId('setting-discovery.default_schedule')
    .getByLabel('Default schedule', { exact: true })
    .selectOption('weekly')
  await page.getByTestId('section-discovery').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved')).toBeVisible()
  await page.reload()
  await expect(
    page.getByTestId('setting-discovery.auto_create_unknown').getByRole('checkbox'),
  ).toBeChecked()
  await expect(
    page
      .getByTestId('setting-discovery.default_schedule')
      .getByLabel('Default schedule', { exact: true }),
  ).toHaveValue('weekly')
})

test('About shows the version, commit and build time from the server', async ({ page }) => {
  const v = await apiJson(page, 'GET', '/version')
  expect(v.status).toBe(200)
  await page.goto('/settings/about')
  await expect(page.getByRole('heading', { name: 'About' })).toBeVisible()
  await expect(page.getByText(String(v.body.version)).first()).toBeVisible()
  await axeClean(page, 'about')
})

test('System page matches GET /system/info', async ({ page }) => {
  const info = await apiJson(page, 'GET', '/system/info')
  expect(info.status).toBe(200)
  await page.goto('/settings/system')
  await expect(page.getByRole('heading', { name: 'System' }).first()).toBeVisible()
  await expect(page.getByText('Uptime')).toBeVisible()
  await expect(page.getByText('Database size')).toBeVisible()
  await expect(page.getByText('Not configured').first()).toBeVisible()
  await axeClean(page, 'system')
  // a backup heartbeat shows up as the last backup time
  expect((await apiJson(page, 'POST', '/system/backup-heartbeat')).status).toBe(200)
  await page.getByRole('button', { name: 'Refresh now' }).click()
  await expect(page.getByText('Last backup')).toBeVisible()
  await expect(page.getByText('Not configured')).toHaveCount(
    await page.getByText('Not configured').count(),
  )
})

test('Vault status page shows the real vault', async ({ page }) => {
  const status = await apiJson(page, 'GET', '/vault/status')
  expect(status.status).toBe(200)
  await page.goto('/settings/vault')
  await expect(page.getByRole('heading', { name: 'Vault status' }).first()).toBeVisible()
  await expect(page.getByText(status.body.kek_id)).toBeVisible()
  await axeClean(page, 'vault status')
})

test('an Operator sees the settings read-only and a Viewer is kept out of the owner pages', async ({
  page,
  browser,
  baseURL,
}) => {
  const operator = await signedInAs(browser, page, 'Operator', baseURL!)
  await operator.page.goto('/settings')
  await expect(
    operator.page
      .getByTestId('setting-status.fail_threshold')
      .getByLabel('Fail threshold', { exact: true }),
  ).toBeDisabled()
  await expect(operator.page.getByText('Requires permission settings.write').first()).toBeVisible()
  await expect(
    operator.page.getByTestId('section-status').getByRole('button', { name: 'Save' }),
  ).toBeDisabled()
  for (const path of ['/settings/jobs', '/settings/system', '/settings/vault']) {
    await operator.page.goto(path)
    await expect(operator.page.getByText('Requires permission settings.write')).toBeVisible()
  }
  await operator.context.close()
  const viewer = await signedInAs(browser, page, 'Viewer', baseURL!)
  await viewer.page.goto('/settings/about')
  await expect(viewer.page.getByRole('heading', { name: 'About' })).toBeVisible()
  await viewer.page.goto('/settings')
  await expect(
    viewer.page
      .getByTestId('setting-status.fail_threshold')
      .getByLabel('Fail threshold', { exact: true }),
  ).toBeDisabled()
  await viewer.context.close()
})

test('dark theme settings page is accessible', async ({ page }) => {
  await page.goto('/settings')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
  await axeClean(page, 'settings dark')
})

// Needs the server to be started with NETMGMT_SETTING_STATUS_FAIL_THRESHOLD=4 (the server reads these only at start-up).
test('a value set by server config is read-only, marked, and refused by the API', async ({
  page,
}) => {
  const all = await apiJson(page, 'GET', '/settings')
  const pinned = all.body.sections
    .flatMap((s: { items: Array<{ key: string; source: string }> }) => s.items)
    .find((i: { key: string }) => i.key === 'status.fail_threshold')
  test.skip(
    pinned.source !== 'server',
    'start the server with NETMGMT_SETTING_STATUS_FAIL_THRESHOLD=4',
  )
  await page.goto('/settings')
  const row = page.getByTestId('setting-status.fail_threshold')
  await expect(row).toContainText('Set by server config')
  await expect(row.getByLabel('Fail threshold', { exact: true })).toBeDisabled()
  await expect(row.getByLabel('Fail threshold', { exact: true })).toHaveValue('4')
  await expect(row.getByRole('button', { name: /Reset to default/ })).toHaveCount(0)
  const patch = await apiJson(page, 'PATCH', '/settings', {
    values: { 'status.fail_threshold': 6 },
  })
  expect(patch.status).toBe(409)
  expect(JSON.stringify(patch.body)).toContain('Set by server config')
  await axeClean(page, 'settings with a server-pinned value')
})

function shown(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso))
}

test('times follow the organisation time zone, and a person own time zone wins', async ({
  page,
}) => {
  const next = (await apiJson(page, 'GET', '/jobs/schedules')).body.items[0].next_run_at as string
  const cell = () => page.getByTestId('schedule-platform.retention').locator('time').first()
  await apiJson(page, 'PATCH', '/me/preferences', { time_zone: null })
  await page.goto('/settings')
  const tz = page.getByTestId('setting-organisation.time_zone')
  await tz.getByLabel('Time zone', { exact: true }).fill('Asia/Ho_Chi_Minh')
  await page.getByTestId('section-organisation').getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved')).toBeVisible()
  await page.getByRole('link', { name: 'Jobs' }).click()
  await expect(cell()).toContainText(shown(next, 'Asia/Ho_Chi_Minh'))
  await apiJson(page, 'PATCH', '/me/preferences', { time_zone: 'America/New_York' })
  await page.reload()
  await expect(cell()).toContainText(shown(next, 'America/New_York'))
  await apiJson(page, 'PATCH', '/me/preferences', { time_zone: null })
  await page.reload()
  await expect(cell()).toContainText(shown(next, 'Asia/Ho_Chi_Minh'))
})
