import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'
import { removeNodesNamed } from './10-support'

test.use({ storageState: AUTH_FILE })

test.afterEach(async ({ page }) => {
  for (const prefix of ['e2e-node', 'e2e-edit', 'e2e-val', 'e2e-bulk', 'op-node'])
    await removeNodesNamed(page, prefix)
})

const unique = (prefix: string) => `${prefix}-${Date.now().toString(36)}`

async function nodeByName(page: import('@playwright/test').Page, name: string) {
  const r = await apiJson(page, 'GET', `/nodes?q=${encodeURIComponent(name)}&limit=50`)
  return (r.body.items as Array<Record<string, any>>).find((n) => n.name === name) // eslint-disable-line @typescript-eslint/no-explicit-any
}

test('node detail: every tab opens and shows what the API holds', async ({ page }) => {
  const list = await apiJson(page, 'GET', '/nodes?q=sim-esxi-01')
  const api = list.body.items[0]
  await page.goto('/inventory')
  await page.getByRole('link', { name: 'sim-esxi-01' }).click()
  await expect(page).toHaveURL(new RegExp(`/inventory/${api.id}`))
  await expect(page.getByRole('heading', { name: 'sim-esxi-01', level: 1 })).toBeVisible()
  await expect(page.getByTestId('node-detail')).toContainText('10.99.10.2')
  await expect(page.getByTestId('node-detail')).toContainText('VMware')
  await axeClean(page, 'node overview')

  await page.getByRole('tab', { name: 'Interfaces & IPs' }).click()
  await expect(page).toHaveURL(/tab=interfaces/)
  for (const i of api.interfaces) await expect(page.getByRole('table')).toContainText(i.name)
  await page.getByRole('tab', { name: 'Services' }).click()
  for (const s of api.services)
    await expect(page.getByRole('table')).toContainText(`${s.port}/${s.proto}`)
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page.getByRole('table')).toContainText('node.created')
  await page.getByRole('tab', { name: 'Status', exact: true }).click()
  const status = await apiJson(page, 'GET', `/nodes/${api.id}/status`)
  await expect(
    page
      .getByTestId('node-detail')
      .getByText(/online|degraded|offline|unknown|maintenance/i)
      .first(),
  ).toBeVisible()
  expect(status.body.state).toBe(api.status)
  await expect(page.getByRole('heading', { name: 'Status' }).first()).toBeVisible()
  await page.getByRole('tab', { name: 'Credentials' }).click()
  await expect(page.getByRole('tabpanel')).toBeVisible()
  await page.getByRole('tab', { name: 'Metrics' }).click()
  await expect(page.getByText('Metrics are not available yet')).toBeVisible()
  await page.getByRole('tab', { name: 'Neighbours' }).click()
  await expect(
    page
      .getByRole('columnheader', { name: 'Connected device' })
      .or(page.getByText('No neighbours found')),
  ).toBeVisible()
  await axeClean(page, 'node tabs')
})

test('tabs work with the keyboard (arrow keys move between them)', async ({ page }) => {
  const api = (await apiJson(page, 'GET', '/nodes?q=sim-esxi-01')).body.items[0]
  await page.goto(`/inventory/${api.id}`)
  await page.getByRole('tab', { name: 'Overview' }).focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('tab', { name: 'Interfaces & IPs' })).toBeFocused()
})

test('the status shown in the list and on the node equals the status API for every device', async ({
  page,
}) => {
  const list = (await apiJson(page, 'GET', '/nodes?limit=100')).body.items as Array<{
    id: string
    name: string
    status: string
  }>
  for (const n of list) {
    const s = await apiJson(page, 'GET', `/nodes/${n.id}/status`)
    expect(s.body.state, n.name).toBe(n.status)
  }
  await page.goto('/inventory?q=sim-esxi-02')
  const badge = page.getByRole('row', { name: /sim-esxi-02/ })
  const expected = list.find((n) => n.name === 'sim-esxi-02')!.status
  await expect(badge).toContainText(new RegExp(expected, 'i'))
})

test('an unknown node shows Node not found with a way back', async ({ page }) => {
  await page.goto('/inventory/00000000-0000-0000-0000-000000000000')
  await expect(page.getByText('Node not found')).toBeVisible()
  await page.getByRole('link', { name: 'Inventory' }).last().click()
  await expect(page).toHaveURL(/\/inventory$/)
})

test('create a device: validation first, then a duplicate, then success; archive, restore, delete', async ({
  page,
}) => {
  const name = unique('e2e-node')
  await page.goto('/inventory')
  await page.getByRole('button', { name: 'Add a device' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Name')).toBeFocused()

  // empty name
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(dialog.getByText('Enter a device name.')).toBeVisible()

  // bad IP: the server's 422 lands on the IP field
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('IP addresses').fill('10.1.1.5, 300.1.1.1')
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(dialog.getByText(/not a valid IP address/)).toBeVisible()
  expect(await nodeByName(page, name)).toBeUndefined()

  // duplicate of an existing device in the same zone
  await dialog.getByLabel('IP addresses').fill('10.1.1.5')
  await dialog.getByLabel('Name').fill('sim-esxi-01')
  await dialog.getByLabel('Zone').selectOption('Servers')
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(
    dialog.getByText('A node named sim-esxi-01 already exists in zone Servers.'),
  ).toBeVisible()
  await expect(dialog.getByRole('link', { name: 'Open sim-esxi-01' })).toBeVisible()

  // success
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('Device type').selectOption('server')
  await dialog.getByLabel('Tags').fill('e2e, Temp')
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(page.getByText('Node created')).toBeVisible()
  const created = await nodeByName(page, name)
  expect(created).toMatchObject({
    type: 'server',
    zone: 'Servers',
    tags: ['e2e', 'temp'],
    version: 1,
  })
  expect(created!.ips.map((i: { ip: string }) => i.ip)).toEqual(['10.1.1.5'])

  // archive from the detail page
  await page.goto(`/inventory/${created!.id}`)
  await page.getByRole('button', { name: 'Archive' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByText('Node archived')).toBeVisible()
  await expect(page.getByText(/Archived on .* by Viet Vu/)).toBeVisible()
  expect((await apiJson(page, 'GET', `/nodes/${created!.id}`)).body.archived).toBe(true)

  // it is only in the archived list
  await page.goto('/inventory?archived=true')
  await expect(page.getByRole('link', { name })).toBeVisible()
  await page.goto('/inventory?q=' + name)
  await expect(page.getByText('No devices match these filters')).toBeVisible()

  // restore
  await page.goto(`/inventory/${created!.id}`)
  await page.getByRole('button', { name: 'Restore' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click()
  await expect(page.getByText('Node restored')).toBeVisible()
  expect((await apiJson(page, 'GET', `/nodes/${created!.id}`)).body.archived).toBe(false)

  // archive again and delete permanently: needs the typed name
  await page.getByRole('button', { name: 'Archive' }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive' }).click()
  await expect(page.getByText('Node archived')).toBeVisible()
  await page.getByRole('button', { name: 'Delete permanently' }).click()
  const del = page.getByRole('dialog')
  await expect(del.getByRole('button', { name: 'Delete permanently' })).toBeDisabled()
  await expect(del).toContainText(/interfaces/)
  await del.getByLabel(`Type ${name} to confirm`).fill(name)
  await del.getByRole('button', { name: 'Delete permanently' }).click()
  await expect(page.getByText('Node deleted')).toBeVisible()
  await expect(page).toHaveURL(/\/inventory$/)
  expect((await apiJson(page, 'GET', `/nodes/${created!.id}`)).status).toBe(404)
  const audit = await apiJson(page, 'GET', `/audit?action=node.deleted&limit=5`)
  expect(JSON.stringify(audit.body)).toContain(name)
})

test('editing a device saves, is audited, and two editors conflict with a reload message', async ({
  page,
  browser,
}) => {
  const name = unique('e2e-edit')
  const made = await apiJson(page, 'POST', '/nodes', {
    name,
    type: 'server',
    zone: 'Servers',
    ips: ['10.1.2.3'],
  })
  expect(made.status).toBe(201)
  const id = made.body.id as string

  await page.goto(`/inventory/${id}`)
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Vendor', { exact: true }).fill('Acme')
  await dialog.getByLabel('Notes').fill('password: hunter2')
  await expect(
    dialog.getByText('This looks like a password. Store secrets in the Vault instead.'),
  ).toBeVisible()
  await dialog.getByLabel('Notes').fill('first note')

  // a second person changes the node while the dialog is open
  const other = await browser.newContext({ storageState: AUTH_FILE })
  const otherPage = await other.newPage()
  await otherPage.goto('/')
  const bumped = await apiJson(otherPage, 'PATCH', `/nodes/${id}`, { model: 'X1' })
  expect(bumped.status).toBe(428) // no If-Match
  const csrfCall = await otherPage.request.fetch(`/api/v1/nodes/${id}`, {
    method: 'PATCH',
    data: { model: 'X1' },
    headers: {
      'If-Match': '"1"',
      'X-CSRF-Token': (await other.cookies()).find((c) => c.name === 'nm_csrf')?.value ?? '',
      'Content-Type': 'application/json',
    },
  })
  expect(csrfCall.status()).toBe(200)
  await other.close()

  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(
    dialog.getByText('Someone else changed this node. Reload to see their changes.'),
  ).toBeVisible()
  await dialog.getByRole('button', { name: 'Reload' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByTestId('node-detail')).toContainText('X1')

  // edit again on the fresh version
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('dialog').getByLabel('Vendor', { exact: true }).fill('Acme')
  await page.getByRole('dialog').getByLabel('Notes').fill('first note')
  await page.getByRole('dialog').getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  const saved = (await apiJson(page, 'GET', `/nodes/${id}`)).body
  expect(saved).toMatchObject({ vendor: 'Acme', model: 'X1', notes: 'first note', version: 3 })
  await page.getByRole('tab', { name: 'History' }).click()
  await expect(page.getByRole('table')).toContainText('node.updated')
  await apiJson(page, 'POST', `/nodes/${id}/archive`).catch(() => undefined)
})

test('an invalid value is refused by the server and shown on its field (custom field, MAC)', async ({
  page,
}) => {
  const name = unique('e2e-val')
  const made = await apiJson(page, 'POST', '/nodes', { name, type: 'switch', zone: 'Servers' })
  const id = made.body.id as string
  await page.goto(`/inventory/${id}`)
  await page.getByRole('button', { name: 'Edit' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('MAC address', { exact: true }).first().fill('zz:zz')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog.getByText('Use the format aa:bb:cc:dd:ee:ff.')).toBeVisible()
  await dialog.getByLabel('MAC address', { exact: true }).first().fill('aa:bb:cc:00:11:22')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByText('Changes saved')).toBeVisible()
  expect((await apiJson(page, 'GET', `/nodes/${id}`)).body.interfaces[0].mac).toBe(
    'aa:bb:cc:00:11:22',
  )
})

test('bulk actions: tag, move zone, archive and restore several devices', async ({ page }) => {
  const names = [unique('e2e-bulk-a'), unique('e2e-bulk-b')]
  for (const n of names)
    await apiJson(page, 'POST', '/nodes', { name: n, type: 'server', zone: 'Servers' })
  await page.goto('/inventory?q=e2e-bulk')
  await expect(page.getByRole('link', { name: names[0]! })).toBeVisible()
  await page.getByRole('checkbox', { name: /Select all/i }).check()
  await expect(page.getByText('2 selected')).toBeVisible()
  await page.getByLabel('Add tag').fill('bulk-tag')
  await page.getByRole('button', { name: 'Update tags' }).click()
  await expect(page.getByText('Tags updated')).toBeVisible()
  for (const n of names) expect((await nodeByName(page, n))!.tags).toContain('bulk-tag')

  await page.getByRole('checkbox', { name: /Select all/i }).check()
  await page.getByLabel('Choose zone').selectOption('Workstations')
  await page.getByRole('button', { name: 'Move to zone' }).click()
  await expect(page.getByText('Zone updated')).toBeVisible()
  for (const n of names) expect((await nodeByName(page, n))!.zone).toBe('Workstations')

  await page.getByRole('checkbox', { name: /Select all/i }).check()
  await page
    .getByRole('region', { name: '2 selected' })
    .getByRole('button', { name: 'Archive' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Archive selected' }).click()
  await expect(page.getByText('2 nodes archived')).toBeVisible()
  for (const n of names) expect(await nodeByName(page, n)).toBeUndefined()

  await page.goto('/inventory?archived=true&q=e2e-bulk')
  await page.getByRole('checkbox', { name: /Select all/i }).check()
  await page
    .getByRole('region', { name: '2 selected' })
    .getByRole('button', { name: 'Restore' })
    .click()
  await page.getByRole('dialog').getByRole('button', { name: 'Restore selected' }).click()
  await expect(page.getByText('2 nodes restored')).toBeVisible()
  for (const n of names) expect(await nodeByName(page, n)).toBeDefined()
})

test('Ctrl+K searches the sample devices and opens one with Enter', async ({ page }) => {
  await page.goto('/inventory')
  await expect(page.getByText(/\d+ devices/)).toBeVisible()
  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog')
  await palette.getByRole('searchbox').fill('esxi-02')
  await expect(palette.getByRole('button', { name: /sim-esxi-02/ })).toBeVisible()
  await palette.getByRole('searchbox').press('ArrowDown')
  await expect(palette.getByRole('button', { name: /sim-esxi-02/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'sim-esxi-02', level: 1 })).toBeVisible()
  // by IP
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').getByRole('searchbox').fill('10.99.10.10')
  await expect(page.getByRole('dialog').getByRole('button', { name: /sim-linux-01/ })).toBeVisible()
  await page.keyboard.press('Escape')
  // an action
  await page.keyboard.press('Control+k')
  await page.getByRole('dialog').getByRole('searchbox').fill('Add node')
  await expect(page.getByRole('dialog').getByRole('button', { name: /Add node/ })).toBeVisible()
  await page.keyboard.press('Escape')
})
