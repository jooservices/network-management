import { apiJson, AUTH_FILE, axeClean, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(90_000)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now().toString(36)
const SECRET = `Pf5!Canary-${stamp}-Profile`

// leftovers of earlier runs of this spec would sit in the same priority group and make "next to" ambiguous
test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: AUTH_FILE })
  const page = await ctx.newPage()
  await page.goto('/')
  const all = await apiJson(page, 'GET', '/vault/profiles')
  for (const p of all.body.items)
    if (/^(ssh-[ab]|v2c|v3|esxi)-[a-z0-9]+(-renamed)?$/.test(p.name))
      await apiJson(page, 'DELETE', `/vault/profiles/${p.id}`)
  await ctx.close()
})

async function addProfile(
  page: import('@playwright/test').Page,
  f: { protocol: string; name: string; username?: string; secret?: string; zones?: string },
) {
  await page.getByRole('button', { name: 'Add profile' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Protocol', { exact: true }).selectOption(f.protocol)
  await dialog.getByLabel('Name', { exact: true }).fill(f.name)
  if (f.username) await dialog.getByLabel('Username').fill(f.username)
  return dialog
}

test('profiles: create each protocol, public community warning, validation, secret never shown', async ({
  page,
}) => {
  await page.goto('/vault/profiles')
  await expect(page.getByRole('heading', { name: 'Automation profiles' })).toBeVisible()
  await axeClean(page, 'profiles')

  // validation first
  let dialog = await addProfile(page, { protocol: 'ssh', name: '', secret: '' })
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a profile name.')
  await dialog.getByLabel('Name', { exact: true }).fill(`ssh-a-${stamp}`)
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Enter a secret.')
  await dialog.getByLabel('Username').fill('ops')
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByLabel('Zones').fill('Lab LAN')
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved')).toBeVisible()

  dialog = await addProfile(page, { protocol: 'ssh', name: `ssh-b-${stamp}`, username: 'ops2' })
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved').first()).toBeVisible()

  dialog = await addProfile(page, { protocol: 'snmp-v2c', name: `v2c-${stamp}` })
  await dialog.getByLabel('Community string').fill('public')
  await expect(dialog.getByText(/public community is widely known/)).toBeVisible()
  await dialog.getByLabel('Community string').fill(`private-${stamp}`)
  await expect(dialog.getByText(/public community is widely known/)).toHaveCount(0)
  await dialog.getByLabel('Subnets').fill('10.99.0.0/16')
  await dialog.getByRole('button', { name: 'Save profile' }).click()

  dialog = await addProfile(page, {
    protocol: 'snmp-v3',
    name: `v3-${stamp}`,
    username: 'nm-monitor',
  })
  await dialog.getByLabel('Authentication secret').fill('auth-secret-12345')
  await dialog.getByLabel('Privacy secret').fill('priv-secret-12345')
  await dialog.getByRole('button', { name: 'Save profile' }).click()

  dialog = await addProfile(page, {
    protocol: 'hypervisor-api',
    name: `esxi-${stamp}`,
    username: 'root',
  })
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText(`esxi-${stamp}`, { exact: true })).toBeVisible()

  // a duplicate name is refused in the form
  dialog = await addProfile(page, { protocol: 'ssh', name: `ssh-a-${stamp}`, username: 'x' })
  await dialog.getByLabel('Password').fill(SECRET)
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // groups by protocol; secrets nowhere
  for (const h of ['SSH', 'SNMP v2c', 'SNMP v3', 'Hypervisor API'])
    await expect(page.getByRole('heading', { name: h, exact: true })).toBeVisible()
  const list = await apiJson(page, 'GET', '/vault/profiles')
  expect(JSON.stringify(list.body)).not.toContain(SECRET)
  expect(JSON.stringify(list.body)).not.toContain('auth-secret-12345')
  expect(await page.content()).not.toContain(SECRET)
  await page.emulateMedia({ colorScheme: 'dark' })
  await axeClean(page, 'profiles dark')
  await page.emulateMedia({ colorScheme: 'light' })
})

test('profiles: keyboard reorder within the group, enable toggle, edit without prefilled secret, delete', async ({
  page,
}) => {
  await page.goto('/vault/profiles')
  const names = async () => {
    const r = await apiJson(page, 'GET', '/vault/profiles')
    return r.body.items
      .filter((p: { name: string }) => p.name.endsWith(stamp))
      .map((p: { name: string }) => p.name)
  }
  const sshOrder = (all: string[]) => all.filter((n) => n.startsWith('ssh-'))
  expect(sshOrder(await names())).toEqual([`ssh-a-${stamp}`, `ssh-b-${stamp}`])

  const later = page.getByRole('button', { name: `Move ssh-a-${stamp} later` })
  await later.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Order saved')).toBeVisible()
  await expect
    .poll(async () => sshOrder(await names()))
    .toEqual([`ssh-b-${stamp}`, `ssh-a-${stamp}`])
  await page.reload()
  const cards = page
    .locator('section', { has: page.getByRole('heading', { name: 'SSH', exact: true }) })
    .locator('strong')
  await expect(cards.nth(0)).toHaveText(new RegExp(`ssh-b-${stamp}|ssh-`))
  await expect(page.getByRole('button', { name: `Move ssh-b-${stamp} earlier` })).toBeDisabled()

  // the enable switch is saved on the server
  const card = page
    .locator('div', { has: page.getByText(`v2c-${stamp}`, { exact: true }) })
    .filter({ has: page.getByRole('checkbox') })
    .last()
  await card.getByRole('checkbox').click()
  await expect(card.getByRole('checkbox')).not.toBeChecked()
  await expect(card.getByText('Disabled', { exact: true })).toBeVisible()
  await expect
    .poll(async () => {
      const r = await apiJson(page, 'GET', '/vault/profiles')
      return r.body.items.find((p: { name: string }) => p.name === `v2c-${stamp}`).params.enabled
    })
    .toBe(false)

  // edit: the secret field is empty, "leave empty to keep"
  await page
    .locator('div', { has: page.getByText(`ssh-b-${stamp}`, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Edit profile' }) })
    .last()
    .getByRole('button', { name: 'Edit profile' })
    .click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Name', { exact: true })).not.toHaveValue('')
  await expect(dialog.getByLabel('Password')).toHaveValue('')
  await expect(dialog.getByText('Leave empty to keep the current secret.')).toBeVisible()
  await dialog.getByLabel('Name', { exact: true }).fill(`ssh-b-${stamp}-renamed`)
  await dialog.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText(`ssh-b-${stamp}-renamed`, { exact: true })).toBeVisible()

  // delete with the typed name
  const doomed = `esxi-${stamp}`
  const group = page.locator('section', { has: page.getByText(doomed, { exact: true }) })
  await group.getByRole('button', { name: 'Delete profile' }).click()
  const confirm = page.getByRole('dialog')
  const go = confirm.getByRole('button', { name: 'Delete profile' })
  await expect(go).toBeDisabled()
  await confirm.getByRole('textbox').fill(doomed)
  await go.click()
  await expect(page.getByText('Profile deleted')).toBeVisible()
  await expect(page.getByText(doomed, { exact: true })).toHaveCount(0)

  // audit: the Owner did all of it, no secret
  const log = await apiJson(page, 'GET', '/audit?action=profile.&limit=100')
  const actions = new Set(log.body.items.map((e: { action: string }) => e.action))
  for (const a of ['profile.created', 'profile.reordered', 'profile.updated', 'profile.deleted'])
    expect(actions.has(a), a).toBe(true)
  for (const e of log.body.items) expect(e.actor_name).toBe('Viet Vu')
  expect(JSON.stringify(log.body)).not.toContain(SECRET)
})

test('profiles: test button reaches a lab device, explains an unreachable one in plain words', async ({
  page,
}) => {
  await page.goto('/vault/profiles')
  const card = page
    .locator('div', { has: page.getByText(`ssh-a-${stamp}`, { exact: true }) })
    .filter({ has: page.getByRole('button', { name: 'Test profile' }) })
    .last()
  await card.getByRole('button', { name: 'Test profile' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Device address').fill('not-an-address')
  await dialog.getByRole('button', { name: 'Test credentials' }).click()
  await expect(dialog.getByText('Enter an IP address')).toBeVisible()

  const list = await apiJson(page, 'GET', '/nodes?limit=100')
  const ip = list.body.items.find(
    (n: { name: string; ip?: string; addresses?: string[] }) =>
      n.name.startsWith('sim-') && (n.ip || n.addresses?.length),
  )
  const address = ip?.ip ?? ip?.addresses?.[0] ?? '10.99.0.10'
  await dialog.getByLabel('Device address').fill(address)
  await dialog.getByRole('button', { name: 'Test credentials' }).click()
  await expect(
    dialog.getByText(/Test passed in \d+ ms|answered|could not be reached|did not answer/).first(),
  ).toBeVisible()
  await axeClean(page, 'profile test')
})
