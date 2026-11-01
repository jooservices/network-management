import type { Browser, BrowserContext, Page } from '@playwright/test'
import { codeAtStep, apiJson } from './helpers'

const PASSWORD = 'Another-Long-Password-1!'

/**
 * A person with the given role, signed in through the real API (invite, accept, sign in, enrol an authenticator) in their
 * own browser context. `owner` is a page that is signed in as the Owner.
 */
export async function signedInAs(
  browser: Browser,
  owner: Page,
  role: 'Operator' | 'Viewer',
  baseURL: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const email = `${role.toLowerCase()}-${Date.now()}@e2e.test`
  const invite = await apiJson(owner, 'POST', '/users', {
    email,
    display_name: `E2E ${role}`,
    role,
  })
  if (invite.status !== 201)
    throw new Error(`invite failed: ${invite.status} ${JSON.stringify(invite.body)}`)
  const context = await browser.newContext({ baseURL })
  const req = context.request
  const post = async (path: string, data?: unknown) => {
    const csrf = (await context.cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
    return req.post(`/api/v1${path}`, {
      data,
      headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
    })
  }
  const accepted = await post('/auth/accept-invite', {
    invite_token: invite.body.invite_token,
    password: PASSWORD,
  })
  if (accepted.status() !== 204) throw new Error(`accept failed: ${accepted.status()}`)
  const login = await post('/auth/login', { email, password: PASSWORD })
  if (login.status() !== 200) throw new Error(`login failed: ${login.status()}`)
  const begin = await post('/me/totp/begin')
  const secret = ((await begin.json()) as { totp_secret: string }).totp_secret
  const enable = await post('/me/totp/enable', {
    totp_code: codeAtStep(secret, Math.floor(Date.now() / 30_000)),
  })
  if (enable.status() !== 200)
    throw new Error(`enrol failed: ${enable.status()} ${await enable.text()}`)
  return { context, page: await context.newPage() }
}
