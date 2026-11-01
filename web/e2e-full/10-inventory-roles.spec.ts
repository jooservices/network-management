import type { Browser, Page } from '@playwright/test'
import { apiJson, axeClean, AUTH_FILE, codeAtStep, expect, test } from './helpers'
import { removeNodesNamed } from './10-support'

test.use({ storageState: AUTH_FILE })

test.afterEach(async ({ page }) => {
  await removeNodesNamed(page, 'op-node')
})

const PASSWORD = 'Roles-Long-Password-1!'

/** Create a person through the Owner's API, accept the invite, and return a page signed in as them. */
async function personPage(
  browser: Browser,
  owner: Page,
  role: 'Viewer' | 'Operator',
  scope: string,
): Promise<Page> {
  const email = `${role.toLowerCase()}-${Date.now().toString(36)}@e2e.test`
  const made = await apiJson(owner, 'POST', '/users', {
    email,
    display_name: `E2E ${role}`,
    role,
    scope,
  })
  expect(made.status).toBe(201)
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:18081' })
  const accept = await context.request.post('/api/v1/auth/accept-invite', {
    data: { invite_token: made.body.invite_token, password: PASSWORD },
    headers: { Origin: 'http://127.0.0.1:18081' },
  })
  expect(accept.status()).toBe(204)
  const page = await context.newPage()
  await page.goto('/sign-in?next=%2Finventory')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  // Operators and above must enrol an authenticator before they get in; do it the way a person would.
  const enrol = page.getByRole('heading', { name: 'Set up two-factor sign-in' })
  await expect(enrol.or(page.getByRole('heading', { name: 'Inventory', level: 1 }))).toBeVisible()
  if (await enrol.isVisible()) {
    const key = (await page.locator('code').first().textContent()) ?? ''
    await page
      .getByLabel('Authenticator code')
      .fill(codeAtStep(key, Math.floor(Date.now() / 30_000)))
    await page.getByRole('button', { name: 'Verify and continue' }).click()
    await page.getByLabel('I have saved these codes').check()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.goto('/inventory')
  }
  await expect(page.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible()
  return page
}

test('a Viewer can look but not change: Add, Import, Edit, Archive and selection are off with the reason', async ({
  page,
  browser,
}) => {
  const viewer = await personPage(browser, page, 'Viewer', 'all')
  await expect(viewer.getByRole('heading', { name: 'Inventory', level: 1 })).toBeVisible()
  await expect(viewer.getByRole('link', { name: 'sim-esxi-01' })).toBeVisible()
  await expect(
    viewer.getByRole('status').filter({ hasText: 'Requires permission inventory.write' }),
  ).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Add a device' }).first()).toBeDisabled()
  await expect(viewer.getByRole('button', { name: 'Import' })).toBeDisabled()
  await expect(viewer.getByRole('button', { name: 'Export' })).toBeEnabled()
  await expect(
    viewer.getByRole('row', { name: /sim-esxi-01/ }).getByRole('checkbox'),
  ).toBeDisabled()
  await axeClean(viewer, 'viewer inventory')

  await viewer.getByRole('link', { name: 'sim-esxi-01' }).click()
  await expect(viewer.getByRole('heading', { name: 'sim-esxi-01', level: 1 })).toBeVisible()
  await expect(viewer.getByRole('button', { name: 'Edit' })).toBeDisabled()
  await expect(viewer.getByRole('button', { name: 'Archive' })).toBeDisabled()

  // the server says the same
  const node = (await apiJson(viewer, 'GET', '/nodes?q=sim-esxi-01')).body.items[0]
  expect((await apiJson(viewer, 'POST', '/nodes', { name: 'nope', type: 'server' })).status).toBe(
    403,
  )
  expect((await apiJson(viewer, 'PATCH', `/nodes/${node.id}`, { notes: 'x' })).status).toBe(403)
  expect((await apiJson(viewer, 'POST', `/nodes/${node.id}/archive`)).status).toBe(403)
  await viewer.context().close()
})

test('a zone-scoped Operator sees only their zone, can work in it and nowhere else', async ({
  page,
  browser,
}) => {
  const op = await personPage(browser, page, 'Operator', 'zone:Servers')
  const all = (await apiJson(page, 'GET', '/nodes?limit=200')).body.items as Array<{
    name: string
    zone: string
    id: string
  }>
  const servers = all.filter((n) => n.zone === 'Servers')
  const outside = all.find((n) => n.zone === 'Lab LAN')!
  await expect(op.getByText(`${servers.length} devices`)).toBeVisible()
  await expect(op.getByRole('link', { name: outside.name })).toHaveCount(0)
  await axeClean(op, 'operator inventory')

  // a device outside the scope is simply not found
  await op.goto(`/inventory/${outside.id}`)
  await expect(op.getByText('Node not found')).toBeVisible()
  expect((await apiJson(op, 'GET', `/nodes/${outside.id}/status`)).status).toBe(404)

  // inside the scope the Operator can add and edit
  const name = `op-node-${Date.now().toString(36)}`
  await op.goto('/inventory')
  await op.getByRole('button', { name: 'Add a device' }).first().click()
  const dialog = op.getByRole('dialog')
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('Zone').selectOption('Servers')
  await dialog.getByRole('button', { name: 'Add device' }).click()
  await expect(op.getByText('Node created')).toBeVisible()
  const mine = (await apiJson(op, 'GET', `/nodes?q=${name}`)).body.items[0]
  expect(mine.zone).toBe('Servers')

  // creating in another zone is refused by the server and the form says so in plain words
  await op.getByRole('button', { name: 'Add a device' }).first().click()
  await op.getByRole('dialog').getByLabel('Name').fill(`${name}-x`)
  await op.getByRole('dialog').getByLabel('Zone').selectOption('Workstations')
  await op.getByRole('dialog').getByRole('button', { name: 'Add device' }).click()
  await expect(op.getByRole('dialog').getByRole('alert')).toContainText(
    'Your role does not allow this. Ask an Owner.',
  )
  expect((await apiJson(page, 'GET', `/nodes?q=${name}-x`)).body.items).toHaveLength(0)
  await op.context().close()

  // clean up what the Operator made
  const v = (await apiJson(page, 'GET', `/nodes/${mine.id}`)).body
  expect(v.version).toBe(1)
})

test('the dashboard counts for a zone-scoped Operator match their inventory', async ({
  page,
  browser,
}) => {
  const op = await personPage(browser, page, 'Operator', 'zone:Remote')
  const remote = (await apiJson(page, 'GET', '/nodes?zone=Remote&limit=100')).body.total
  await op.goto('/')
  await expect(
    op.getByRole('navigation', { name: /status summary/i }).getByRole('link', { name: /Total/ }),
  ).toContainText(String(remote))
  await op
    .getByRole('navigation', { name: /status summary/i })
    .getByRole('link', { name: /Total/ })
    .click()
  await expect(op.getByText(`${remote} devices`)).toBeVisible()
  await op.context().close()
})
