import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

const uniq = () => Math.random().toString(36).slice(2, 8)

test('targets page: empty state offers the suggested networks, create, edit, validation, delete', async ({
  page,
}) => {
  const name = `e2e-net-${uniq()}`
  await page.goto('/discovery')
  await expect(page.getByRole('heading', { name: 'Discovery', level: 1 })).toBeVisible()
  await axeClean(page, 'discovery targets')

  const sug = await apiJson(page, 'GET', '/discovery/targets/suggestions')
  expect(sug.status).toBe(200)

  await page.getByRole('button', { name: 'Add a network' }).first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()

  // invalid first: empty submit shows inline messages
  await dialog.getByRole('button', { name: 'Save target' }).click()
  await expect(dialog.getByText('Enter a name.')).toBeVisible()

  // server-side validation maps inline (bad CIDR)
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('Networks (CIDR)').fill('not-a-cidr')
  await dialog.getByRole('button', { name: 'Save target' }).click()
  await expect(dialog.getByRole('alert').or(dialog.locator('[id$="-error"]')).first()).toBeVisible()
  await expect(dialog).toBeVisible()

  await dialog.getByLabel('Networks (CIDR)').fill('10.99.7.0/24')
  await dialog.getByLabel('Leave out').fill('10.99.7.200')
  await dialog.getByRole('button', { name: 'Save target' }).click()
  await expect(page.getByText('Target saved')).toBeVisible()
  await expect(dialog).toBeHidden()

  const row = page.getByRole('row', { name: new RegExp(name) })
  await expect(row).toContainText('10.99.7.0/24')
  await expect(row).toContainText('Every 6 hours')

  const list = await apiJson(page, 'GET', '/discovery/targets')
  const t = list.body.items.find((x: { name: string }) => x.name === name)
  expect(t.excludes).toContain('10.99.7.200')

  // edit
  await page.getByRole('button', { name: `Edit ${name}` }).click()
  const ed = page.getByRole('dialog')
  await ed.getByLabel('Every (minutes)').fill('120')
  await ed.getByRole('button', { name: 'Save target' }).click()
  await expect(page.getByText('Target saved').first()).toBeVisible()
  await expect(page.getByRole('row', { name: new RegExp(name) })).toContainText('Every 2 hours')

  // delete
  await page.getByRole('button', { name: `Delete ${name}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Target deleted')).toBeVisible()
  await expect(page.getByRole('row', { name: new RegExp(name) })).toHaveCount(0)
  const after = await apiJson(page, 'GET', '/discovery/targets')
  expect(after.body.items.some((x: { name: string }) => x.name === name)).toBe(false)
})
