import { axeClean, apiJson, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(45_000)
const stamp = Date.now().toString(36)

test('API tokens: create, shown once, used as a Bearer token, revoked, then refused', async ({
  page,
  playwright,
  baseURL,
}) => {
  await page.goto('/users?tab=tokens')
  await expect(page.getByRole('tab', { name: 'API tokens', selected: true })).toBeVisible()
  await axeClean(page, 'tokens tab')

  await page.getByRole('button', { name: 'Create token' }).first().click()
  const dialog = page.getByRole('dialog')
  // invalid: nothing chosen
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await expect(dialog.getByText('Enter a name of up to 80 characters.')).toBeVisible()

  // vault.reveal and other never-grantable permissions are not offered
  await expect(dialog.getByText('credential.reveal')).toHaveCount(0)
  await expect(dialog.getByText('tokens.manage')).toHaveCount(0)

  await dialog.getByLabel('Name', { exact: true }).fill(`ci-${stamp}`)
  await dialog.getByLabel('node.read').check()
  await dialog.getByLabel('Scope', { exact: true }).selectOption({ label: 'Zone: Lab LAN' })
  await dialog.getByRole('button', { name: 'Create token' }).click()

  const value = (await dialog.getByTestId('token-value').innerText()).trim()
  expect(value).toMatch(/^nmt_/)
  await expect(dialog.getByText('Copy this token now. It will not be shown again.')).toBeVisible()
  await expect(dialog.getByText(`curl -H "Authorization: Bearer ${value}"`)).toBeVisible()

  // closing asks first; going back keeps the value
  await page.keyboard.press('Escape')
  await expect(page.getByText('Did you copy the token?')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog.getByTestId('token-value')).toBeVisible()
  await dialog.getByRole('button', { name: 'I have copied it' }).click()
  await expect(page.getByTestId('token-value')).toHaveCount(0)

  const row = page.getByRole('row', { name: new RegExp(`ci-${stamp}`) })
  await expect(row).toContainText('nmt_')
  await expect(row).toContainText('Zone: Lab LAN')
  await expect(row).toContainText('Never used')
  // the list never contains the full value
  const list = await apiJson(page, 'GET', '/tokens')
  expect(JSON.stringify(list.body)).not.toContain(value)

  // the token works as a Bearer token, within its permission
  const bearer = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders: { Authorization: `Bearer ${value}` },
  })
  const me = await bearer.get('/api/v1/me')
  expect(me.status()).toBe(200)
  expect((await me.json()).permissions).toEqual(['node.read'])
  expect((await bearer.get('/api/v1/users')).status()).toBe(403)
  expect((await bearer.get('/api/v1/tokens')).status()).toBe(403)

  await page.reload()
  await expect(row).toContainText(/ago|just now|\d{4}|\d:\d\d/i)

  // revoke
  await page.getByRole('button', { name: `Revoke ci-${stamp}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke token' }).click()
  await expect(row).toContainText('Revoked')
  expect((await bearer.get('/api/v1/me')).status()).toBe(401)
  await bearer.dispose()

  // audit: created and revoked, by the Owner, never the value
  const log = await apiJson(page, 'GET', '/audit?limit=200')
  const mine = log.body.items.filter(
    (e: { target_name: string }) => e.target_name === `ci-${stamp}`,
  )
  expect(mine.map((e: { action: string }) => e.action).sort()).toEqual(
    expect.arrayContaining(['token.created', 'token.revoked']),
  )
  for (const e of mine.filter((x: { action: string }) => x.action !== 'token.rejected'))
    expect(e.actor_name).toBe('Viet Vu')
  // the refused use of the revoked token is recorded against the token, not a person
  expect(mine.some((e: { action: string }) => e.action === 'token.rejected')).toBe(true)
  expect(JSON.stringify(log.body)).not.toContain(value)
})

test('API tokens: expiry options, permission refusal and the all-users toggle', async ({
  page,
}) => {
  await page.goto('/users?tab=tokens')
  await page.getByRole('button', { name: 'Create token' }).first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill(`never-${stamp}`)
  await dialog.getByLabel('status.read').check()
  await dialog.getByLabel('Expires').selectOption('never')
  await dialog.getByRole('button', { name: 'Create token' }).click()
  await dialog.getByRole('button', { name: 'I have copied it' }).click()
  await expect(page.getByRole('row', { name: new RegExp(`never-${stamp}`) })).toContainText('Never')

  // the server refuses a permission the person does not hold or may never give
  const refused = await apiJson(page, 'POST', '/tokens', {
    name: 'x',
    permissions: ['credential.reveal'],
  })
  expect(refused.status).toBe(422)
  const tooLong = await apiJson(page, 'POST', '/tokens', {
    name: 'x',
    permissions: ['node.read'],
    expires_in_days: 400,
  })
  expect(tooLong.status).toBe(422)

  await page.getByLabel("All users' tokens").check()
  await expect(page.getByRole('columnheader', { name: 'Owner' })).toBeVisible()
  await expect(page.getByRole('row', { name: new RegExp(`never-${stamp}`) })).toContainText(
    'Viet Vu',
  )
})
