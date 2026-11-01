import { axeClean, apiJson, AUTH_FILE, expect, freshCode, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(120_000)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now().toString(36)
const SECRET = `Zq9-Canary-${stamp}-Secret!`
let nodeId = ''

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: AUTH_FILE })
  const page = await ctx.newPage()
  await page.goto('/')
  const list = await apiJson(page, 'GET', '/nodes?limit=100')
  const node = list.body.items.find((n: { name: string }) => n.name.startsWith('sim-'))
  nodeId = node.id
  await ctx.close()
})

async function addCredential(
  page: import('@playwright/test').Page,
  fields: { kind: string; label: string; username?: string; secret?: string },
) {
  await page.getByRole('button', { name: 'Add credential' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Credential type').selectOption(fields.kind)
  await dialog.getByLabel('Label').fill(fields.label)
  if (fields.username) await dialog.getByLabel('Username').fill(fields.username)
  return dialog
}

test('node credentials: add every kind, validation, no secret in the list or the page', async ({
  page,
}) => {
  await page.goto(`/vault/node/${nodeId}`)
  await expect(page.getByRole('heading', { name: 'Stored credentials' })).toBeVisible()
  await axeClean(page, 'node credentials')

  // empty form: refused in plain words, nothing is stored
  let dialog = await addCredential(page, { kind: 'ssh', label: '' })
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a label.')
  await dialog.getByLabel('Label').fill(`ssh-${stamp}`)
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a username.')
  await dialog.getByLabel('Username').fill('admin')
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a secret.')
  await dialog.getByLabel('Password').fill('short')
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog.getByRole('alert')).toContainText('at least 8 characters')

  // the generator makes 20 characters
  await dialog.getByRole('button', { name: 'Generate a secure password' }).click()
  expect(await dialog.getByLabel('Password').inputValue()).toHaveLength(20)
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByText('Credential saved')).toBeVisible()
  await expect(dialog).toBeHidden()
  const row = page.getByRole('row', { name: new RegExp(`ssh-${stamp}`) })
  await expect(row).toContainText('SSH')
  await expect(row).toContainText('admin')

  // a duplicate label on the same device is refused
  dialog = await addCredential(page, { kind: 'ssh', label: `ssh-${stamp}`, username: 'admin' })
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(dialog.getByRole('alert')).toContainText('That label is already used on this device')
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // SSH key, web, SNMP v2c, SNMP v3 and API key
  dialog = await addCredential(page, { kind: 'ssh', label: `key-${stamp}`, username: 'root' })
  await dialog.getByLabel('Authentication method').selectOption('key')
  await dialog
    .getByLabel('Private key')
    .fill(
      `-----BEGIN OPENSSH PRIVATE KEY-----\nAAAAB3Nza-${stamp}\n-----END OPENSSH PRIVATE KEY-----`,
    )
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`key-${stamp}`) })).toBeVisible()

  dialog = await addCredential(page, { kind: 'web', label: `web-${stamp}`, username: 'admin' })
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`web-${stamp}`) })).toBeVisible()

  dialog = await addCredential(page, { kind: 'snmp-v2c', label: `v2c-${stamp}` })
  await dialog.getByLabel('Community string').fill('public')
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`v2c-${stamp}`) })).toContainText('Weak')

  dialog = await addCredential(page, {
    kind: 'snmp-v3',
    label: `v3-${stamp}`,
    username: 'nm-monitor',
  })
  await dialog.getByLabel('Authentication secret').fill('auth-secret-12345')
  await dialog.getByLabel('Privacy secret').fill('priv-secret-12345')
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`v3-${stamp}`) })).toBeVisible()

  dialog = await addCredential(page, { kind: 'api', label: `api-${stamp}`, username: 'svc' })
  await dialog.getByLabel('API key').fill(SECRET) // the same secret as the SSH password: reused
  await dialog.getByRole('button', { name: 'Store credential' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`api-${stamp}`) })).toContainText('Reused')

  // the secret is nowhere: not in the list response, not in the DOM
  const list = await apiJson(page, 'GET', `/nodes/${nodeId}/credentials`)
  expect(JSON.stringify(list.body)).not.toContain(SECRET)
  expect(await page.content()).not.toContain(SECRET)
  await expect(page.getByTestId(/^revealed-/)).toHaveCount(0)

  // light and dark
  await page.emulateMedia({ colorScheme: 'dark' })
  await axeClean(page, 'node credentials dark')
  await page.emulateMedia({ colorScheme: 'light' })
})

test('node credentials: rotate, versions drawer, restore, delete with typed confirmation', async ({
  page,
}) => {
  await page.goto(`/vault/node/${nodeId}`)
  const label = `web-${stamp}`
  const row = page.getByRole('row', { name: new RegExp(label) })
  await row.getByRole('button', { name: 'New version' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Password').fill(`Rotated-${stamp}-Pass!word`)
  await dialog.getByRole('button', { name: /Save credential|Store credential/ }).click()
  await expect(page.getByText('Credential rotated')).toBeVisible()
  await expect(row.getByRole('cell').nth(3)).toHaveText('2')

  // edit label (metadata only: the version does not change)
  await row.getByRole('button', { name: 'Edit credential' }).click()
  await dialog.getByLabel('Username').fill('administrator')
  await dialog.getByRole('button', { name: 'Save credential' }).click()
  await expect(page.getByText('Credential saved')).toBeVisible()
  await expect(row).toContainText('administrator')
  await expect(row.getByRole('cell').nth(3)).toHaveText('2')

  // versions drawer: metadata only, restore version 1
  await row.getByRole('button', { name: 'Version history' }).click()
  const drawer = page.getByRole('dialog')
  await expect(drawer).toContainText('Version 2')
  await expect(drawer).toContainText('Version 1')
  expect(await drawer.innerText()).not.toContain(SECRET)
  await axeClean(page, 'versions drawer')
  await drawer.getByRole('button', { name: 'Restore version' }).click()
  await expect(page.getByText('Version restored')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row.getByRole('cell').nth(3)).toHaveText('3')

  // delete: typed confirmation
  await row.getByRole('button', { name: 'Delete credential' }).click()
  const confirm = page.getByRole('dialog')
  await expect(confirm).toContainText(`Delete credential ${label}?`)
  await expect(confirm).toContainText('It is hidden at once and destroyed after 30 days.')
  const go = confirm.getByRole('button', { name: 'Delete credential' })
  await expect(go).toBeDisabled()
  await confirm.getByRole('textbox').fill(label)
  await go.click()
  await expect(page.getByText('Credential deleted')).toBeVisible()
  await expect(row).toHaveCount(0)

  // audit: who did what, never the secret
  const log = await apiJson(page, 'GET', '/audit?limit=200')
  const mine = log.body.items.filter(
    (e: { target_id: string; action: string }) =>
      e.target_id === nodeId && e.action.startsWith('credential.'),
  )
  const actions = new Set(mine.map((e: { action: string }) => e.action))
  for (const a of [
    'credential.created',
    'credential.rotated',
    'credential.restored',
    'credential.deleted',
  ])
    expect(actions.has(a), a).toBe(true)
  for (const e of mine) expect(e.actor_name).toBe('Viet Vu')
  const raw = JSON.stringify(log.body)
  expect(raw).not.toContain(SECRET)
  expect(raw).not.toContain(`Rotated-${stamp}`)
})

test('Vault page: locked until a code, unlock window, filters, lock again', async ({ page }) => {
  await apiJson(page, 'POST', '/vault/lock')
  await page.goto('/vault')
  await expect(page.getByRole('heading', { name: 'The vault is locked' })).toBeVisible()
  // the list is refused while locked
  expect((await apiJson(page, 'GET', '/vault/credentials')).status).toBe(423)
  await axeClean(page, 'vault locked')

  await page.getByLabel('Authenticator code').fill('000000')
  await page.getByRole('button', { name: 'Unlock vault' }).click()
  await expect(page.getByText('That code is not valid')).toBeVisible()
  await page.getByLabel('Authenticator code').fill(await freshCode())
  await page.getByRole('button', { name: 'Unlock vault' }).click()
  await expect(page.getByText('Vault unlocked for this session.')).toBeVisible()
  await expect(page.getByRole('cell', { name: `ssh-${stamp}` })).toBeVisible()
  const st = await apiJson(page, 'GET', '/vault/status')
  expect(st.body.unlocked).toBe(true)
  expect(new Date(st.body.unlocked_until).getTime()).toBeGreaterThan(Date.now())

  // filters, kept in the URL
  await page.getByLabel('Health').selectOption('reused')
  await expect(page).toHaveURL(/health=reused/)
  await expect(page.getByRole('cell', { name: `api-${stamp}` })).toBeVisible()
  await expect(page.getByRole('cell', { name: `key-${stamp}` })).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByRole('combobox', { name: /^Type/ }).selectOption('snmp-v3')
  await expect(page).toHaveURL(/kind=snmp-v3/)
  await expect(page.getByRole('cell', { name: `v3-${stamp}` })).toBeVisible()
  await expect(page.getByRole('cell', { name: `api-${stamp}` })).toHaveCount(0)
  await page.getByRole('button', { name: 'Clear filters' }).click()

  // row action: open the device
  await page
    .getByRole('row', { name: new RegExp(`api-${stamp}`) })
    .getByRole('link', { name: /^sim-/ })
    .click()
  await expect(page).toHaveURL(new RegExp(nodeId))
  await page.goBack()

  // the table fits the screen at common widths: the row actions are reachable without sideways scrolling
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    const over = await page.evaluate(() => {
      const wrap = document.querySelector('table')?.parentElement
      return wrap ? wrap.scrollWidth - wrap.clientWidth : 0
    })
    expect(over, `vault table at ${width}px scrolls sideways by ${over}px`).toBeLessThanOrEqual(0)
  }
  await page.setViewportSize({ width: 1280, height: 720 })

  // no secret in the page, then lock again
  expect(await page.content()).not.toContain(SECRET)
  await page.getByRole('button', { name: 'Lock vault' }).click()
  await expect(page.getByRole('heading', { name: 'The vault is locked' })).toBeVisible()
  expect((await apiJson(page, 'GET', '/vault/credentials')).status).toBe(423)
})
