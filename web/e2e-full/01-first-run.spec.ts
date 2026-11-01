import { axeClean, expect, freshCode, OWNER, saveState, signIn, state, test } from './helpers'

test.describe.configure({ mode: 'serial' })

test('an empty install shows the setup wizard, not the sign-in page', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Welcome to Network Management' })).toBeVisible()
  await axeClean(page, 'setup welcome')
})

test('a wrong setup token is refused with a clear message', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Setup token').fill('SETUP-WRONG-TOKEN')
  await page.getByRole('button', { name: 'Start setup' }).click()
  await page.getByLabel('Organisation name').fill('E2E Lab')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Your name').fill(OWNER.name)
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password', { exact: true }).fill(OWNER.password)
  await page.getByLabel('Repeat the password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByText(/setup token is not valid/i)).toBeVisible()
})

test('the Owner is created through the wizard with a real authenticator code', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('Setup token').fill(process.env.E2E_SETUP_TOKEN ?? '')
  await page.getByRole('button', { name: 'Start setup' }).click()
  await page.getByLabel('Organisation name').fill('E2E Lab')
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Your name').fill(OWNER.name)
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password', { exact: true }).fill(OWNER.password)
  await page.getByLabel('Repeat the password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Continue' }).click()
  await expect(page.getByRole('img', { name: 'QR code for the authenticator app' })).toBeVisible()
  state.totpSecret = ((await page.locator('code').first().textContent()) ?? '').replace(/\s/g, '')
  expect(state.totpSecret.length).toBeGreaterThanOrEqual(16)
  saveState()
  await axeClean(page, 'setup totp')
  await page.getByLabel('6-digit code').fill('000000')
  await page.getByRole('button', { name: 'Verify and continue' }).click()
  await expect(page.getByText(/not correct/i)).toBeVisible()
  await page.getByLabel('6-digit code').fill(await freshCode())
  await page.getByRole('button', { name: 'Verify and continue' }).click()
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible()
  const codes = (
    await page.locator('li code, ol code, [data-testid="recovery-code"]').allTextContents()
  )
    .map((s) => s.trim())
    .filter(Boolean)
  state.recoveryCodes = codes
  saveState()
  expect(codes.length).toBe(10)
  await page.getByRole('checkbox', { name: 'I have saved these recovery codes' }).check()
  await page.getByRole('button', { name: 'Finish' }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
})

test('setup cannot be run twice', async ({ page }) => {
  await page.goto('/sign-in')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  const res = await page.request.post('/api/v1/setup/begin', {
    data: {
      setup_token: 'x',
      org_name: 'x',
      owner_display_name: 'x',
      email: 'x@x.co',
      password: 'x',
    },
  })
  expect([409, 401, 403, 422]).toContain(res.status())
})

test('sign out, then a wrong password and a wrong code are refused, the right ones get in', async ({
  page,
}) => {
  await signIn(page)
  await page.waitForTimeout(8000) // the sign-in rate limit refills slowly: stay inside it
  await page.getByTestId('account-menu').click()
  await page.getByRole('menuitem', { name: 'Sign out' }).click()
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  await page.getByLabel('Email').fill(OWNER.email)
  await page.getByLabel('Password').fill('wrong-password-123')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText(/incorrect/i)).toBeVisible()
  await page.getByLabel('Password').fill(OWNER.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.getByLabel('Authenticator code').fill('000000')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText(/incorrect/i)).toBeVisible()
  await page.getByLabel('Authenticator code').fill(await freshCode())
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible()
})

test('an unauthenticated visit to a deep link returns there after sign-in', async ({
  page,
  context,
}) => {
  await context.clearCookies()
  await page.waitForTimeout(12000)
  await page.goto('/inventory')
  await expect(page).toHaveURL(/sign-in\?next=%2Finventory/)
  await signIn(page, '/inventory')
  await expect(page).toHaveURL(/\/inventory/)
})
