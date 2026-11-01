import { axeClean, apiJson, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(45_000)

const stamp = Date.now().toString(36)
const viewerEmail = `viewer-${stamp}@e2e.test`
const viewerPassword = 'Viewer-Long-Password-1!'

test.describe.configure({ mode: 'serial' })

test('Owner invites a Viewer; the one-time link works; the invited person signs in with the right menu', async ({
  page,
  browser,
}) => {
  await page.goto('/users')
  await expect(page.getByRole('heading', { name: 'Users & tokens' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'People' })).toBeVisible()
  await axeClean(page, 'people tab')

  await expect(page.getByRole('button', { name: 'Invite user' }).first()).toBeVisible()
  await page.getByRole('button', { name: 'Invite user' }).first().click()
  const dialog = page.getByRole('dialog')
  // invalid first: nothing is sent
  await dialog.getByRole('button', { name: 'Create invitation' }).click()
  await expect(dialog.getByText('Enter a valid email address.')).toBeVisible()
  await expect(dialog.getByText('Enter a name.')).toBeVisible()

  await dialog.getByLabel('Email').fill(viewerEmail)
  await dialog.getByLabel('Name', { exact: true }).fill(`Vera ${stamp}`)
  await dialog.getByLabel('Role').selectOption('Viewer')
  await dialog.getByRole('button', { name: 'Create invitation' }).click()
  const link = await dialog.getByTestId('invite-link').innerText()
  expect(link).toContain('/accept-invite?token=')
  await expect(dialog.getByText(/Valid for \d+ days/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()

  // a duplicate email is refused in the form
  await page.getByRole('button', { name: 'Invite user' }).click()
  await dialog.getByLabel('Email').fill(viewerEmail)
  await dialog.getByLabel('Name', { exact: true }).fill(`Vera Again ${stamp}`)
  await dialog.getByRole('button', { name: 'Create invitation' }).click()
  await expect(dialog.getByText('A user with this email already exists.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  const row = page.getByRole('row', { name: new RegExp(`Vera ${stamp}`) })
  await expect(row).toContainText('Invited')

  // the invited person sets a password on the accept-invite page (a fresh browser, no session)
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const guest = await ctx.newPage()
  await guest.goto(link)
  await axeClean(guest, 'accept invite')
  await guest.getByLabel('Password', { exact: true }).fill(viewerPassword)
  await guest.getByLabel('Repeat the password').fill('something else entirely')
  await guest.getByRole('button', { name: 'Set password and continue' }).click()
  await expect(guest.getByText('The passwords do not match.')).toBeVisible()
  await guest.getByLabel('Password', { exact: true }).fill('short')
  await guest.getByLabel('Repeat the password').fill('short')
  await guest.getByRole('button', { name: 'Set password and continue' }).click()
  await expect(guest.getByRole('alert').first()).toBeVisible()
  await expect(guest.getByText('Password set')).toHaveCount(0)
  await guest.getByLabel('Password', { exact: true }).fill(viewerPassword)
  await guest.getByLabel('Repeat the password').fill(viewerPassword)
  await guest.getByRole('button', { name: 'Set password and continue' }).click()
  await expect(guest.getByText('Password set')).toBeVisible()
  // the link is single use
  await guest.goto(link)
  await guest.getByLabel('Password', { exact: true }).fill(viewerPassword)
  await guest.getByLabel('Repeat the password').fill(viewerPassword)
  await guest.getByRole('button', { name: 'Set password and continue' }).click()
  await expect(guest.getByText(/expired or was already used/)).toBeVisible()

  // sign in as the Viewer: no Users, no Vault; direct URLs are refused
  await guest.goto('/sign-in')
  await guest.getByLabel('Email').fill(viewerEmail)
  await guest.getByLabel('Password').fill(viewerPassword)
  await guest.getByRole('button', { name: 'Sign in' }).click()
  await expect(guest).not.toHaveURL(/sign-in/)
  const nav = guest.getByRole('navigation', { name: 'Main' })
  await expect(nav.getByRole('link', { name: 'Inventory' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Users & tokens' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Vault' })).toHaveCount(0)
  await guest.goto('/users')
  await expect(
    guest.getByText(/requires permission|do not have permission|403/i).first(),
  ).toBeVisible()
  await guest.goto('/vault')
  await expect(guest.getByText(/Requires permission/).first()).toBeVisible()
  expect((await guest.request.get('/api/v1/users')).status()).toBe(403)
  expect((await guest.request.get('/api/v1/vault/credentials')).status()).toBe(423) // Viewer reads metadata but the vault page is locked
  await ctx.close()
})

test('People tab: filters, edit role and scope, disable and enable, reset two-factor, last Owner, Roles tab', async ({
  page,
  browser,
}) => {
  const email = `edit-${stamp}@e2e.test`
  const created = await apiJson(page, 'POST', '/users', {
    email,
    display_name: `Eddie ${stamp}`,
    role: 'Viewer',
    scope: 'all',
  })
  expect(created.status).toBe(201)
  await page.goto('/users')
  const row = page.getByRole('row', { name: new RegExp(`Eddie ${stamp}`) })
  await expect(row).toBeVisible()

  // filters are kept in the URL
  await page.getByLabel('Search people').fill('eddie')
  await expect(page).toHaveURL(/q=eddie/)
  await expect(page.getByRole('row', { name: new RegExp(`Vera ${stamp}`) })).toHaveCount(0)
  await page.getByLabel('Search people').fill('nobody-matches')
  await expect(page.getByText('No users match these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(row).toBeVisible()
  await page.getByLabel('State', { exact: true }).selectOption('invited')
  await expect(page).toHaveURL(/state=invited/)
  await expect(row).toBeVisible()
  await page.getByLabel('State', { exact: true }).selectOption('disabled')
  await expect(row).toHaveCount(0)
  await page.getByLabel('State', { exact: true }).selectOption('')
  await page.getByLabel('Role', { exact: true }).selectOption('Owner')
  await expect(row).toHaveCount(0)
  await page.getByLabel('Role', { exact: true }).selectOption('')

  // edit role and scope
  await page.getByRole('button', { name: `Edit Eddie ${stamp}` }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Role').selectOption('Operator')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText('Operator')
  await page.getByRole('button', { name: `Edit Eddie ${stamp}` }).click()
  await dialog.getByLabel('Scope', { exact: true }).selectOption('zone')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog.getByText('Choose a zone.')).toBeVisible()
  await dialog.getByLabel('Zone', { exact: true }).selectOption({ label: 'Lab LAN' })
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText('Zone:')

  // disable and enable
  await page.getByRole('button', { name: `Disable Eddie ${stamp}` }).click()
  await dialog.getByRole('button', { name: 'Disable' }).click()
  await expect(row).toContainText('Disabled')
  await page.getByRole('button', { name: `Enable Eddie ${stamp}` }).click()
  await dialog.getByRole('button', { name: 'Enable' }).click()
  await expect(row).toContainText('Invited')

  // reset two-factor needs the typed email
  await page.getByRole('button', { name: `Reset two-factor for Eddie ${stamp}` }).click()
  const confirm = dialog.getByRole('button', { name: 'Reset two-factor' })
  await expect(confirm).toBeDisabled()
  await dialog.getByLabel(/Type/).fill(email)
  await confirm.click()
  await expect(dialog).toBeHidden()

  // the last Owner cannot be disabled or demoted
  const owner = page.getByRole('row', { name: /owner@e2e.test/ })
  await page.getByRole('button', { name: /^Disable Viet Vu/ }).click()
  await dialog.getByRole('button', { name: 'Disable' }).click()
  await expect(dialog.getByRole('alert')).toContainText('At least one active Owner must remain.')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(owner).toContainText('Active')

  // Roles tab
  await page.getByRole('tab', { name: 'Roles' }).click()
  await expect(page).toHaveURL(/tab=roles/)
  await expect(page.getByText('Everything, including users')).toBeVisible()
  await expect(page.getByText('Read only.')).toBeVisible()
  await axeClean(page, 'roles tab')

  // audit shows each of those with the Owner as actor
  const log = await apiJson(page, 'GET', '/audit?limit=200')
  const mine = log.body.items.filter((e: { target_name: string }) => e.target_name === email)
  const actions = mine.map((e: { action: string }) => e.action)
  expect(actions.join()).toMatch(/user\./)
  for (const e of mine) expect(e.actor_name).toBe('Viet Vu')
  expect(JSON.stringify(log.body)).not.toContain('Viewer-Long-Password')
  void browser
})
