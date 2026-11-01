import type { Browser, Page } from '@playwright/test'
import { apiJson, codeAtStep } from './helpers'

const PASSWORD = 'Other-Long-Password-9!'

/**
 * Create a person as the signed-in Owner (`owner`), accept the invite, enrol the authenticator when the role needs it and
 * return a page signed in as that person. Names are unique per call, so re-runs never clash.
 */
export async function actAs(
  browser: Browser,
  owner: Page,
  role: 'Viewer' | 'Operator',
  scope = 'all',
): Promise<{ page: Page; email: string }> {
  const tag = Math.random().toString(36).slice(2, 8)
  const email = `${role.toLowerCase()}-${tag}@e2e.test`
  const made = await apiJson(owner, 'POST', '/users', {
    email,
    display_name: `E2E ${role} ${tag}`,
    role,
    scope,
  })
  if (made.status !== 201)
    throw new Error(`invite failed: ${made.status} ${JSON.stringify(made.body)}`)
  const baseURL = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:18080'
  const context = await browser.newContext({ baseURL })
  const req = context.request
  const accepted = await req.post('/api/v1/auth/accept-invite', {
    data: { invite_token: made.body.invite_token, password: PASSWORD },
  })
  if (accepted.status() !== 204)
    throw new Error(`accept failed: ${accepted.status()} ${await accepted.text()}`)
  const login = await req.post('/api/v1/auth/login', { data: { email, password: PASSWORD } })
  if (login.status() !== 200)
    throw new Error(`login failed: ${login.status()} ${await login.text()}`)
  const page = await context.newPage()
  await page.goto('/')
  const csrf = (await context.cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
  const headers = { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }
  const me = await (await req.get('/api/v1/me')).json()
  if (me.totp_enrolment_required) {
    const begin = await (await req.post('/api/v1/me/totp/begin', { headers, data: {} })).json()
    const code = codeAtStep(begin.totp_secret, Math.floor(Date.now() / 30_000))
    const en = await req.post('/api/v1/me/totp/enable', { headers, data: { totp_code: code } })
    if (en.status() >= 300) throw new Error(`enrol failed: ${en.status()} ${await en.text()}`)
    await page.goto('/')
  }
  return { page, email }
}
