import { AUTH_FILE, expect, signIn, test } from './helpers'

test('sign in once and keep the session for the rest of the suite', async ({ page, context }) => {
  await page.waitForTimeout(12000) // stay inside the sign-in rate limit after the first-run specs
  await signIn(page)
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
  await context.storageState({ path: AUTH_FILE })
})
