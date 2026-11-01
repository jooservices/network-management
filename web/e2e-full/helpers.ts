import { createHmac } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { expect, test as base, type Page } from '@playwright/test'

export const OWNER = { name: 'Viet Vu', email: 'owner@e2e.test', password: 'E2e-Long-Password-1!' }
const STATE_FILE = process.env.E2E_STATE_FILE
export const state: { totpSecret: string; recoveryCodes: string[] } =
  STATE_FILE && existsSync(STATE_FILE)
    ? JSON.parse(readFileSync(STATE_FILE, 'utf8'))
    : { totpSecret: '', recoveryCodes: [] }
/** Phase 1 creates the Owner; later phases need the same authenticator secret. */
export function saveState(): void {
  if (STATE_FILE) writeFileSync(STATE_FILE, JSON.stringify(state))
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function base32(input: string): Buffer {
  let bits = ''
  for (const c of input.replace(/[\s=-]/g, '').toUpperCase())
    bits += B32.indexOf(c).toString(2).padStart(5, '0')
  const bytes: number[] = []
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2))
  return Buffer.from(bytes)
}

/** RFC 6238 code (SHA-1, 6 digits, 30 s) for a base32 secret at a given step counter. */
export function codeAtStep(secret: string, counter: number): string {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', base32(secret)).update(buf).digest()
  const o = h[h.length - 1]! & 0xf
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}

/**
 * The server accepts a code once, in increasing order, and tolerates one step either side of now. So at most three codes
 * (previous, current, next step) are available at any moment; when they are used up the helper waits for the clock.
 */
const LAST_STEP_FILE = process.env.E2E_STATE_FILE ? `${process.env.E2E_STATE_FILE}.laststep` : ''
function readLast(): number {
  return LAST_STEP_FILE && existsSync(LAST_STEP_FILE)
    ? Number(readFileSync(LAST_STEP_FILE, 'utf8'))
    : 0
}
export async function freshCode(): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const cur = Math.floor(Date.now() / 30_000)
    const step = Math.max(readLast() + 1, cur - 1)
    if (step <= cur + 1) {
      if (LAST_STEP_FILE) writeFileSync(LAST_STEP_FILE, String(step))
      return codeAtStep(state.totpSecret, step)
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error('no fresh authenticator code')
}

/** Fails the test on console errors, page errors and failed requests (a status line from an expected 4xx is fine). */
export const test = base.extend({
  page: async ({ page }, use) => {
    const problems: string[] = []
    page.on('console', (m) => {
      if (
        m.type() === 'error' &&
        !m.text().startsWith('Failed to load resource: the server responded with a status of')
      )
        problems.push(`console: ${m.text()}`)
    })
    page.on('response', (r) => {
      if (r.status() >= 400 && r.url().includes('/api/'))
        console.log(
          'API',
          r.status(),
          r.request().method(),
          r.url().replace(/^https?:\/\/[^/]+/, ''),
        )
    })
    page.on('pageerror', (e) => {
      console.log('PAGEERROR', e.message)
      problems.push(`pageerror: ${e.message}`)
    })
    page.on('requestfailed', (r) => {
      if (!(r.failure()?.errorText ?? '').includes('ERR_ABORTED'))
        problems.push(`request failed: ${r.url()}`)
    })
    await use(page)
    expect(problems, problems.join('\n')).toEqual([])
  },
})
export { expect }

/** No serious or critical accessibility violation on the current page. */
export async function axeClean(page: Page, label: string): Promise<void> {
  const r = await new AxeBuilder({ page }).analyze()
  const bad = r.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(' | ')}`)
  expect(bad, `${label}: accessibility`).toEqual([])
}

export async function signIn(page: Page, next = '/'): Promise<void> {
  await page.goto(`/sign-in?next=${encodeURIComponent(next)}`)
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Authenticator code').fill(await freshCode())
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).not.toHaveURL(/sign-in/)
}

/** The signed-in Owner session saved by 02-login.spec.ts, shared by every later spec file. */
export const AUTH_FILE = process.env.E2E_AUTH ?? 'e2e-auth.json'

/** Create a person through the API as the signed-in Owner and return a page signed in as them. */
export async function apiJson(
  page: Page,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
  path: string,
  data?: unknown,
) {
  const csrf = (await page.context().cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
  const res = await page.request.fetch(`/api/v1${path}`, {
    method,
    data,
    headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' },
  })
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper: responses are asserted field by field
  return { status: res.status(), body: body as Record<string, any> }
}
