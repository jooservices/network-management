import { apiJson, AUTH_FILE, axeClean, codeAtStep, expect, test } from './helpers'
import type { Browser, Page } from '@playwright/test'

test.use({ storageState: AUTH_FILE })
test.setTimeout(90_000)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now().toString(36)
const PASSWORD = 'Role-Test-Password-1!'
let nodeId = ''
let credLabel = ''

/** Invite a person as the Owner, accept the invitation and sign in; an Operator also enrols an authenticator. */
async function personPage(
  owner: Page,
  browser: Browser,
  role: 'Viewer' | 'Operator',
): Promise<Page> {
  const email = `${role.toLowerCase()}-${stamp}@e2e.test`
  const invited = await apiJson(owner, 'POST', '/users', {
    email,
    display_name: `${role} ${stamp}`,
    role,
    scope: 'all',
  })
  expect(invited.status).toBe(201)
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const page = await ctx.newPage()
  await page.goto('/sign-in')
  const accepted = await page.request.post('/api/v1/auth/accept-invite', {
    data: { invite_token: invited.body.invite_token, password: PASSWORD },
  })
  expect(accepted.status()).toBe(204)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/sign-in/)
  if (role === 'Operator') {
    // the role requires an authenticator: the app sends a new Operator to enrolment before anything else
    await expect(page.getByRole('heading', { name: 'Set up two-factor sign-in' })).toBeVisible()
    const key = (
      await page
        .getByText(/^[A-Z2-7]{4}( [A-Z2-7]{4}){3,}/)
        .first()
        .innerText()
    ).replace(/\s/g, '')
    await page
      .getByLabel('Authenticator code')
      .fill(codeAtStep(key, Math.floor(Date.now() / 30_000)))
    await page.getByRole('button', { name: 'Verify and continue' }).click()
    await page.getByLabel('I have saved these codes').check()
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.goto('/')
  }
  return page
}

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: AUTH_FILE })
  const owner = await ctx.newPage()
  await owner.goto('/')
  const list = await apiJson(owner, 'GET', '/nodes?limit=100')
  nodeId = list.body.items.filter((n: { name: string }) => n.name.startsWith('sim-'))[2].id
  credLabel = `roles-${stamp}`
  const made = await apiJson(owner, 'POST', `/nodes/${nodeId}/credentials`, {
    label: credLabel,
    kind: 'ssh',
    username: 'secret-username',
    secret: `Roles-Canary-${stamp}!`,
  })
  expect(made.status).toBe(201)
  // a second version, so there is something to restore
  expect(
    (
      await apiJson(owner, 'POST', `/credentials/${made.body.id}/rotate`, {
        secret: `Roles-Two-${stamp}!`,
      })
    ).status,
  ).toBe(200)
  await ctx.close()
})

test('Viewer: reads, but has no Users, no Vault entry; credentials show label and kind only', async ({
  page: owner,
  browser,
}) => {
  await owner.goto('/')
  const page = await personPage(owner, browser, 'Viewer')
  const nav = page.getByRole('navigation', { name: 'Main' })
  await expect(nav.getByRole('link', { name: 'Inventory' })).toBeVisible()
  await expect(nav.getByRole('link', { name: 'Vault' })).toHaveCount(0)
  await expect(nav.getByRole('link', { name: 'Users & tokens' })).toHaveCount(0)

  await page.goto('/vault')
  await expect(page.getByText('Requires permission')).toBeVisible()
  await page.goto('/users')
  await expect(page.getByText('Requires permission')).toBeVisible()

  // the node's credentials: label and kind, never the username, never a Reveal button
  await page.goto(`/vault/node/${nodeId}`)
  const row = page.getByRole('row', { name: new RegExp(credLabel) })
  await expect(row).toBeVisible()
  await expect(row).toContainText('SSH')
  await expect(page.getByText('secret-username')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reveal' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Add credential' }).first()).toBeDisabled()

  // and the server agrees
  expect((await apiJson(page, 'GET', '/users')).status).toBe(403)
  expect((await apiJson(page, 'GET', '/tokens')).status).toBe(403)
  expect(
    (
      await apiJson(page, 'POST', `/nodes/${nodeId}/credentials`, {
        label: 'x',
        kind: 'ssh',
        secret: 'y',
      })
    ).status,
  ).toBe(403)
  expect((await apiJson(page, 'POST', '/vault/unlock', { totp_code: '123456' })).status).toBe(422) // may unlock the metadata page, only with a code
  expect((await apiJson(page, 'GET', '/audit/verify')).status).toBe(403)
  await axeClean(page, 'viewer node credentials')
  await page.context().close()
})

test('Operator: stores and reveals credentials, sees Users read-only, cannot verify audit or manage people', async ({
  page: owner,
  browser,
}) => {
  await owner.goto('/')
  const page = await personPage(owner, browser, 'Operator')
  const nav = page.getByRole('navigation', { name: 'Main' })
  for (const name of ['Vault', 'Audit log', 'Users & tokens', 'Inventory'])
    await expect(nav.getByRole('link', { name })).toBeVisible()

  // People tab: visible, every control disabled with its reason
  await page.goto('/users')
  await expect(
    page.getByText('You can see who has access. Only Owners can change it.'),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'Invite user' }).first()).toBeDisabled()
  expect(
    (
      await apiJson(page, 'POST', '/users', {
        email: 'x@e2e.test',
        display_name: 'X',
        role: 'Viewer',
      })
    ).status,
  ).toBe(403)
  expect((await apiJson(page, 'GET', '/audit/verify')).status).toBe(403)

  // tokens: an Operator may create their own, but not see everybody's
  await page.goto('/users?tab=tokens')
  await expect(page.getByRole('button', { name: 'Create token' }).first()).toBeEnabled()
  await expect(page.getByLabel("All users' tokens")).toHaveCount(0)
  expect((await apiJson(page, 'GET', '/tokens?user=all')).status).toBe(403)

  // the Vault page needs an authenticator code before it lists anything
  expect((await apiJson(page, 'GET', '/vault/credentials')).status).toBe(423)
  await page.goto(`/vault/node/${nodeId}`)
  const row = page.getByRole('row', { name: new RegExp(credLabel) })
  await expect(row).toContainText('secret-username')
  await expect(row.getByRole('button', { name: 'Reveal', exact: true })).toBeEnabled()
  await expect(row.getByRole('button', { name: 'New version' })).toBeEnabled()
  // version restore is for the Owner only
  const mine = (await apiJson(page, 'GET', `/nodes/${nodeId}/credentials`)).body.items.find(
    (c: { label: string }) => c.label === credLabel,
  )
  expect(
    (await apiJson(page, 'POST', `/credentials/${mine.id}/restore`, { version: 1 })).status,
  ).toBe(403)
  await row.getByRole('button', { name: 'Version history' }).click()
  await expect(
    page.getByRole('dialog').getByText('Only the Owner can restore a version'),
  ).toBeAttached()
  await page.keyboard.press('Escape')

  // an Operator's actions are in the audit log under their own name
  const log = await apiJson(owner, 'GET', '/audit?limit=100')
  const names = new Set(log.body.items.map((e: { actor_name: string }) => e.actor_name))
  expect(names.has(`Operator ${stamp}`)).toBe(true)
  await page.context().close()
})
