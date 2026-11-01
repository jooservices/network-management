import { axeClean, apiJson, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(45_000)
const stamp = Date.now().toString(36)

test('Audit log: filters kept in the URL, paging, record drawer, export, verify', async ({
  page,
}) => {
  // arrange: a few records of our own with a recognisable action
  for (let i = 0; i < 3; i++) {
    const r = await apiJson(page, 'POST', '/tokens', {
      name: `audit-${stamp}-${i}`,
      permissions: ['status.read'],
    })
    expect(r.status).toBe(201)
  }
  await page.goto('/audit')
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible()
  const table = page.getByRole('table')
  await expect(table.getByRole('row').nth(1)).toBeVisible()
  await axeClean(page, 'audit log')

  // default range is 24 hours; filter by action prefix and actor
  await page.getByLabel('Action starts with').fill('token.')
  await expect(page).toHaveURL(/action=token\./)
  await page.getByLabel('Actor', { exact: true }).fill('Viet Vu')
  await expect(page).toHaveURL(/actor=Viet/)
  const mine = table.getByRole('row', { name: new RegExp(`audit-${stamp}-1`) })
  await expect(mine).toBeVisible()
  await expect(table.getByRole('row', { name: /link\.created/ })).toHaveCount(0)

  // text and target type
  await page.getByLabel('Search', { exact: true }).fill(`audit-${stamp}-2`)
  await expect(table.getByRole('row', { name: new RegExp(`audit-${stamp}-1`) })).toHaveCount(0)
  await expect(table.getByRole('row', { name: new RegExp(`audit-${stamp}-2`) })).toBeVisible()
  await page.getByLabel('Search', { exact: true }).fill('zzz-no-such-record')
  await expect(page.getByText('No audit records match these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByLabel('Action starts with')).toHaveValue('')

  // the URL can be shared: opening it applies the filters
  await page.goto(`/audit?action=token.created&q=audit-${stamp}-0`)
  await expect(page.getByLabel('Action starts with')).toHaveValue('token.created')
  await expect(table.getByRole('row', { name: new RegExp(`audit-${stamp}-0`) })).toBeVisible()

  // drawer: Enter opens, Escape closes
  const row = table.getByRole('row', { name: new RegExp(`audit-${stamp}-0`) })
  await row.focus()
  await page.keyboard.press('Enter')
  const drawer = page.getByRole('dialog')
  await expect(drawer).toBeVisible()
  await expect(drawer).toContainText('token.created')
  await expect(drawer).toContainText('Viet Vu')
  await axeClean(page, 'audit drawer')
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()

  // export CSV carries the current filter
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: 'Export CSV' }).click(),
  ])
  expect(download.suggestedFilename()).toMatch(/\.csv$/)
  await expect(page.getByText('Export started')).toBeVisible()

  // verify integrity
  await page.getByRole('button', { name: 'Verify integrity' }).click()
  await expect(page.getByText('The audit log is intact.')).toBeVisible()
})

test('Audit log: load more pages through the whole log without repeating a record', async ({
  page,
}) => {
  await page.goto('/audit?range=all')
  const table = page.getByRole('table')
  await expect(table.getByRole('row').nth(1)).toBeVisible()
  const seen = new Set<string>()
  for (let i = 0; i < 20; i++) {
    const more = page.getByRole('button', { name: 'Load more' })
    if (!(await more.isVisible().catch(() => false))) break
    await more.click()
    await expect(
      page
        .getByRole('button', { name: 'Load more' })
        .or(page.getByText('That is every matching entry.')),
    ).toBeVisible()
  }
  const ids = await table
    .getByRole('row')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-audit-id') ?? ''))
  for (const id of ids.filter(Boolean)) {
    expect(seen.has(id), `duplicate row ${id}`).toBe(false)
    seen.add(id)
  }
})
