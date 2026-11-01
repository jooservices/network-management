import { actAs } from './40-actas'
import { apiJson, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })

test('a Viewer can read discovery but cannot scan, change or review anything', async ({
  browser,
  page,
}) => {
  const { page: v } = await actAs(browser, page, 'Viewer')
  await v.goto('/discovery')
  await expect(v.getByRole('heading', { name: 'Discovery', level: 1 })).toBeVisible()
  await expect(v.getByRole('button', { name: 'Add by IP' })).toHaveCount(0)
  await expect(v.getByRole('button', { name: 'Add a network' }).first()).toBeDisabled()
  await v.getByRole('tab', { name: /Review queue/ }).click()
  await expect(v.getByRole('button', { name: /^Accept 10\./ }).first()).toBeDisabled()
  await expect(v.getByRole('button', { name: /^Ignore 10\./ }).first()).toBeDisabled()
  // the API agrees
  const r = await apiJson(v, 'POST', '/discovery/probe', { ip: '10.99.7.30' })
  expect(r.status).toBe(403)
  await v.context().close()
})

test('a zone-scoped Operator can review and scan inside the zone only', async ({
  browser,
  page,
}) => {
  const { page: o } = await actAs(browser, page, 'Operator', 'zone:Servers')
  await o.goto('/discovery')
  await expect(o.getByRole('heading', { name: 'Discovery', level: 1 })).toBeVisible()
  await expect(o.getByRole('button', { name: 'Add by IP' })).toBeVisible()
  // probing into the default zone ("Unassigned") is outside the scope
  const out = await apiJson(o, 'POST', '/discovery/probe', { ip: '10.99.7.31' })
  expect(out.status).toBe(403)
  const inside = await apiJson(o, 'POST', '/discovery/probe', { ip: '10.99.7.31', zone: 'Servers' })
  expect(inside.status).toBe(200)
  await o.context().close()
})
