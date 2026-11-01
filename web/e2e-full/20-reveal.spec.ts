import { apiJson, AUTH_FILE, axeClean, expect, freshCode, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.setTimeout(120_000)
test.describe.configure({ mode: 'serial' })

const stamp = Date.now().toString(36)
const SECRET = `Rv7!Canary-${stamp}-Reveal`
let nodeId = ''
let credId = ''

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: AUTH_FILE })
  const page = await ctx.newPage()
  await page.goto('/')
  const list = await apiJson(page, 'GET', '/nodes?limit=100')
  nodeId = list.body.items.filter((n: { name: string }) => n.name.startsWith('sim-'))[1].id
  const made = await apiJson(page, 'POST', `/nodes/${nodeId}/credentials`, {
    label: `reveal-${stamp}`,
    kind: 'web',
    username: 'admin',
    secret: SECRET,
  })
  expect(made.status).toBe(201)
  credId = made.body.id
  await ctx.close()
})

test('reveal: reason, wrong code, fresh code, countdown, auto-hide; the secret is never in the DOM while hidden', async ({
  page,
}) => {
  await page.goto(`/vault/node/${nodeId}`)
  const row = page.getByRole('row', { name: new RegExp(`reveal-${stamp}`) })
  await expect(row).toBeVisible()
  expect(await page.content()).not.toContain(SECRET)

  await row.getByRole('button', { name: 'Reveal', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Reveal secret' })
  await expect(dialog).toBeVisible()
  await axeClean(page, 'reveal dialog')

  // a short reason is refused before anything is sent
  await dialog.getByLabel(/Reason/).fill('abc')
  await dialog.getByLabel('Authenticator code').fill('123456')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(dialog.getByRole('alert')).toContainText('at least 5 characters')

  // a wrong code is refused by the server
  await dialog.getByLabel(/Reason/).fill('Firmware check on ticket 42')
  await dialog.getByLabel('Authenticator code').fill('000000')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(dialog.getByRole('alert')).toContainText('That code is not valid')
  expect(await page.content()).not.toContain(SECRET)

  // the right, fresh code shows the value with a countdown
  await dialog.getByLabel('Authenticator code').fill(await freshCode())
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  const value = page.getByTestId(`revealed-${credId}`)
  await expect(value).toHaveValue(SECRET)
  await expect(dialog).toContainText(/Hides automatically in \d+ seconds?/)
  // masked until the person asks to see it
  await expect(value).toHaveAttribute('type', 'password')
  await dialog.getByRole('button', { name: 'Show secret' }).click()
  await expect(value).toHaveAttribute('type', 'text')

  // it removes itself from the page after the countdown
  await expect(value).toHaveCount(0, { timeout: 25_000 })
  expect(await page.content()).not.toContain(SECRET)
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // the audit log has who, why and when; never the secret
  const log = await apiJson(page, 'GET', '/audit?action=credential.reveal&limit=50')
  const revealed = log.body.items.find(
    (e: { action: string; detail: { reason?: string } }) =>
      e.action === 'credential.revealed' && e.detail.reason === 'Firmware check on ticket 42',
  )
  expect(revealed.actor_name).toBe('Viet Vu')
  expect(revealed.target_id).toBe(nodeId)
  expect(JSON.stringify(log.body)).not.toContain(SECRET)
  const denied = log.body.items.find(
    (e: { action: string }) => e.action === 'credential.reveal.denied',
  )
  expect(denied.actor_name).toBe('Viet Vu')

  // the list shows who revealed last
  await page.reload()
  await expect(page.getByRole('row', { name: new RegExp(`reveal-${stamp}`) })).toContainText(
    'Viet Vu',
  )
})

test('reveal: recent reasons are offered as chips, and Copy puts the value on the clipboard', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto(`/vault/node/${nodeId}`)
  const row = page.getByRole('row', { name: new RegExp(`reveal-${stamp}`) })
  await row.getByRole('button', { name: 'Copy secret' }).click()
  const dialog = page.getByRole('dialog', { name: 'Reveal secret' })
  await dialog.getByRole('button', { name: 'Firmware check on ticket 42' }).click()
  await expect(dialog.getByLabel(/Reason/)).toHaveValue('Firmware check on ticket 42')
  await dialog.getByLabel('Authenticator code').fill(await freshCode())
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(page.getByText(/Copied\. Clipboard will be cleared in \d+ s/)).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(SECRET)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await page.content()).not.toContain(SECRET)
})

test('reveal: Escape cancels, and too many attempts are refused with a plain message (429)', async ({
  page,
}) => {
  await page.goto(`/vault/node/${nodeId}`)
  const row = page.getByRole('row', { name: new RegExp(`reveal-${stamp}`) })
  await row.getByRole('button', { name: 'Reveal', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  let status = 0
  for (let i = 0; i < 8 && status !== 429; i++)
    status = (
      await apiJson(page, 'POST', `/credentials/${credId}/reveal`, {
        reason: 'rate limit probe',
        totp_code: '000000',
      })
    ).status
  expect(status).toBe(429)

  await row.getByRole('button', { name: 'Reveal', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Reveal secret' })
  await dialog.getByLabel(/Reason/).fill('Another attempt')
  await dialog.getByLabel('Authenticator code').fill('123456')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(dialog.getByRole('alert')).toContainText(
    /Too many reveals\. Try again in \d+ minutes?\./,
  )
  expect(await page.content()).not.toContain(SECRET)
  // let the one-minute reveal limit refill so the next run (or spec) can reveal again
  await page.waitForTimeout(61_000)
})
