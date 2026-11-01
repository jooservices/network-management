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

/** RFC 6238 code (SHA-1, 6 digits, 30 s) for a base32 secret. `stepOffset` shifts by whole steps. */
export function totp(secret: string, stepOffset = 0): string {
  const counter = Math.floor(Date.now() / 30_000) + stepOffset
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(BigInt(counter))
  const h = createHmac('sha1', base32(secret)).update(buf).digest()
  const o = h[h.length - 1]! & 0xf
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000
  return String(code).padStart(6, '0')
}

/** A code the server has not seen yet: each code is accepted once, so wait for the next step when the current one was used. */
let lastUsed = ''
export async function freshCode(): Promise<string> {
  for (let i = 0; i < 70; i++) {
    const c = totp(state.totpSecret)
    if (c !== lastUsed) {
      lastUsed = c
      return c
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
