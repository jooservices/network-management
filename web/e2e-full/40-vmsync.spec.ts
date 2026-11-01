import { actAs } from './40-actas'
import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.describe.configure({ mode: 'serial' })

const tag = Math.random().toString(36).slice(2, 7)
const NAME = `e2e-esxi-${tag}`
let connId = ''
let hostId = ''

async function vms(page: Parameters<typeof apiJson>[0]) {
  const r = await apiJson(page, 'GET', `/nodes?q=sim-vm-&limit=100`)
  return (
    r.body.items as {
      id: string
      name: string
      host_id: string | null
      vm_state: string
      archived: boolean
    }[]
  ).filter((n) => n.name.startsWith('sim-vm-'))
}

/** Start from the state the sample lab ships in: no e2e connections, no duplicate sample VMs left by an interrupted earlier run. */
test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({
    storageState: AUTH_FILE,
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:18080',
  })
  const page = await ctx.newPage()
  await page.goto('/vm-sync')
  const conns = await apiJson(page, 'GET', '/hypervisor/connections')
  for (const c of conns.body.items) {
    if (c.name.startsWith('e2e-esxi-') || c.name.startsWith('tmp-'))
      await apiJson(page, 'DELETE', `/hypervisor/connections/${c.id}?vms=keep`)
  }
  const csrf = (await ctx.cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
  const nodes = await apiJson(page, 'GET', '/nodes?q=sim-vm-&limit=100&archived=include')
  for (const n of nodes.body.items as {
    id: string
    name: string
    zone: string
    version: number
    archived: boolean
  }[]) {
    if (!n.name.startsWith('sim-vm-')) continue
    const dupe = n.zone === 'Lab LAN' // the sample VMs live in "Servers"; a sync that could not adopt them creates copies elsewhere
    let version = n.version
    if (!n.archived && dupe) {
      const a = await page.request.post(`/api/v1/nodes/${n.id}/archive`, {
        headers: { 'X-CSRF-Token': csrf, 'If-Match': `"${version}"` },
      })
      version = Number((a.headers().etag ?? '').replace(/"/g, '')) || version + 1
    }
    if (dupe)
      await apiJson(page, 'DELETE', `/nodes/${n.id}?confirm_name=${encodeURIComponent(n.name)}`)
    else if (n.archived)
      await page.request.post(`/api/v1/nodes/${n.id}/restore`, {
        headers: { 'X-CSRF-Token': csrf, 'If-Match': `"${version}"` },
      })
  }
  await ctx.close()
})

test('the wizard offers the lab type only because the server lists it, tests, and saves a connection', async ({
  page,
}) => {
  await page.goto('/vm-sync')
  await expect(page.getByRole('heading', { name: 'VM sync', level: 1 })).toBeVisible()
  const list = await apiJson(page, 'GET', '/hypervisor/connections')
  expect(list.body.types).toContain('lab')

  await page.getByRole('button', { name: 'Add connection' }).first().click()
  const d = page.getByRole('dialog')
  await expect(d.getByRole('option', { name: 'Simulated lab' })).toHaveCount(1)
  // validation first
  await d.getByRole('button', { name: 'Test connection' }).click()
  await expect(d.getByText('Enter a name.')).toBeVisible()
  await expect(d.getByText('Enter the address of the system.')).toBeVisible()

  await d.getByLabel('Name').fill(NAME)
  await d.getByLabel('Type').selectOption('lab')
  await d.getByLabel('Address').fill('https://bad')
  await d.getByRole('button', { name: 'Test connection' }).click()
  // a wrong endpoint is explained, not a raw code
  await expect(d.getByRole('alert')).toBeVisible()
  await d.getByRole('button', { name: 'Back' }).click()

  await d.getByLabel('Address').fill('lab://esxi-01')
  await d.getByRole('button', { name: 'Test connection' }).click()
  await expect(d.getByText('The connection works.')).toBeVisible()
  await expect(d.getByText('esxi-01', { exact: true })).toBeVisible()
  await expect(d.getByText('6', { exact: true })).toBeVisible()
  await axeClean(page, 'vm sync wizard')
  await d.getByRole('button', { name: 'Save connection' }).click()
  await expect(page.getByText('Connection saved')).toBeVisible()

  const after = await apiJson(page, 'GET', '/hypervisor/connections')
  const c = after.body.items.find((x: { name: string }) => x.name === NAME)
  expect(c.type).toBe('lab')
  connId = c.id
  hostId = c.host_node_id
  expect(hostId).toBeTruthy()
  await expect(page.getByRole('region', { name: NAME })).toBeVisible()
})

test('Sync now brings the VMs into the inventory under the host; a second sync changes nothing', async ({
  page,
}) => {
  await page.goto('/vm-sync')
  const card = page.getByRole('region', { name: NAME })
  await card.getByRole('button', { name: `Sync now for ${NAME}` }).click()
  await expect(page.getByText('Sync started')).toBeVisible()
  await expect(card.getByText('Synced')).toBeVisible()
  await expect(
    card.getByText('VMs', { exact: true }).locator('xpath=following-sibling::dd'),
  ).toHaveText('6')

  const mine = (await vms(page)).filter((n) => n.host_id === hostId)
  expect(mine.map((n) => n.name).sort()).toEqual([
    'sim-vm-app-01',
    'sim-vm-db-01',
    'sim-vm-db-02',
    'sim-vm-monitor-01',
    'sim-vm-old-01',
    'sim-vm-web-01',
  ])
  expect(mine.find((n) => n.name === 'sim-vm-old-01')!.vm_state).toBe('powered-off')
  expect(mine.find((n) => n.name === 'sim-vm-web-01')!.vm_state).toBe('running')

  // the inventory page shows them
  await page.goto('/inventory?q=sim-vm-db-01')
  await expect(page.getByText('sim-vm-db-01').first()).toBeVisible()

  // idempotent: nothing changes the second time
  const before = await apiJson(page, 'GET', '/nodes?q=sim-vm-&limit=100')
  const second = await apiJson(page, 'POST', `/hypervisor/connections/${connId}/sync`)
  expect(second.status).toBe(200)
  expect(second.body.created).toBe(0)
  expect(second.body.updated).toBe(0)
  expect(second.body.missing).toBe(0)
  const afterNodes = await apiJson(page, 'GET', '/nodes?q=sim-vm-&limit=100')
  expect(
    afterNodes.body.items.map((n: { id: string; version: number }) => [n.id, n.version]).sort(),
  ).toEqual(before.body.items.map((n: { id: string; version: number }) => [n.id, n.version]).sort())
})

test('sync history drawer shows both syncs with their counts', async ({ page }) => {
  await page.goto('/vm-sync')
  await page.getByRole('button', { name: `History of ${NAME}` }).click()
  const d = page.getByRole('dialog')
  // newest first; the sample lab already holds these VMs, so the first sync adopts (updates) them instead of creating
  const rows = d.getByRole('row')
  await expect(rows.nth(1)).toContainText('0 created, 0 updated, 0 gone, 6 unchanged')
  await expect(rows.nth(2)).toContainText(/(6 created, 0 updated|0 created, 6 updated), 0 gone/)
  await axeClean(page, 'sync history')
})

test('disabling a connection stops Sync now; enabling brings it back', async ({ page }) => {
  await page.goto('/vm-sync')
  const card = page.getByRole('region', { name: NAME })
  await card.getByRole('switch', { name: `Enabled for ${NAME}` }).click()
  await expect(page.getByText('Connection disabled')).toBeVisible()
  await expect(card.getByRole('button', { name: `Sync now for ${NAME}` })).toBeDisabled()
  const c = (await apiJson(page, 'GET', `/hypervisor/connections/${connId}`)).body
  expect(c.enabled).toBe(false)
  const refused = await apiJson(page, 'POST', `/hypervisor/connections/${connId}/sync`)
  expect(refused.status).toBeGreaterThanOrEqual(400)
  await card.getByRole('switch', { name: `Enabled for ${NAME}` }).click()
  await expect(page.getByText('Connection enabled')).toBeVisible()
  await expect(card.getByRole('button', { name: `Sync now for ${NAME}` })).toBeEnabled()
})

test('a failing endpoint is shown in plain words on the card', async ({ page }) => {
  await page.goto('/vm-sync')
  const r = await apiJson(page, 'POST', '/hypervisor/connections', {
    name: `${NAME}-bad`,
    type: 'lab',
    endpoint: 'lab://down',
  })
  expect(r.status).toBe(201)
  await page.reload()
  const card = page.getByRole('region', { name: `${NAME}-bad` })
  await card.getByRole('button', { name: `Sync now for ${NAME}-bad` }).click()
  await expect(page.getByText('The sync finished with an error')).toBeVisible()
  await expect(card.getByRole('alert')).toContainText('connection refused')
  await expect(card.getByText('Needs attention')).toBeVisible()
  await apiJson(page, 'DELETE', `/hypervisor/connections/${r.body.id}?vms=keep`)
})

test('a Viewer sees the connections read-only', async ({ browser, page }) => {
  const { page: v } = await actAs(browser, page, 'Viewer')
  await v.goto('/vm-sync')
  await expect(v.getByRole('heading', { name: 'VM sync', level: 1 })).toBeVisible()
  const card = v.getByRole('region', { name: NAME })
  await expect(card.getByRole('button', { name: `Sync now for ${NAME}` })).toBeDisabled()
  await expect(card.getByRole('button', { name: `Delete ${NAME}` })).toBeDisabled()
  await expect(card.getByRole('button', { name: `Edit ${NAME}` })).toBeDisabled()
  await expect(v.getByRole('button', { name: 'Add connection' })).toBeDisabled()
  await v.context().close()
})

test('delete with "Archive VMs" archives the synced VMs', async ({ page }) => {
  await page.goto('/vm-sync')
  await page.getByRole('button', { name: `Delete ${NAME}` }).click()
  const d = page.getByRole('dialog')
  await expect(d.getByText('Keep VMs as manual nodes')).toBeVisible()
  await d.getByLabel('Archive VMs').check()
  await d.getByRole('button', { name: 'Delete connection' }).click()
  await expect(page.getByText('Connection deleted')).toBeVisible()
  await expect(page.getByRole('region', { name: NAME })).toHaveCount(0)
  const after = await apiJson(page, 'GET', '/nodes?q=sim-vm-&limit=100&archived=include')
  const mine = after.body.items.filter((n: { host_id: string | null }) => n.host_id === hostId)
  expect(mine.length === 0 || mine.every((n: { archived: boolean }) => n.archived)).toBe(true)
  // leave the shared sample lab as it was: bring the archived sample VMs back
  for (const n of after.body.items.filter(
    (x: { archived: boolean; name: string }) => x.archived && x.name.startsWith('sim-vm-'),
  )) {
    const csrf = (await page.context().cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
    await page.request.post(`/api/v1/nodes/${n.id}/restore`, {
      headers: { 'X-CSRF-Token': csrf, 'If-Match': `"${n.version}"` },
    })
  }
})

test('delete with "Keep VMs" leaves them as manual nodes', async ({ page }) => {
  const r = await apiJson(page, 'POST', '/hypervisor/connections', {
    name: `${NAME}-keep`,
    type: 'lab',
    endpoint: 'lab://esxi-02',
  })
  expect(r.status).toBe(201)
  expect((await apiJson(page, 'POST', `/hypervisor/connections/${r.body.id}/sync`)).status).toBe(
    200,
  )
  await page.goto('/vm-sync')
  await page.getByRole('button', { name: `Delete ${NAME}-keep` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete connection' }).click()
  await expect(page.getByText('Connection deleted')).toBeVisible()
  const kept = (await vms(page)).filter((n) => !n.archived)
  expect(kept.length).toBeGreaterThan(0)
})
