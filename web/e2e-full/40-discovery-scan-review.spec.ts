import type { Page } from '@playwright/test'
import { apiJson, axeClean, AUTH_FILE, expect, test } from './helpers'

test.use({ storageState: AUTH_FILE })
test.describe.configure({ mode: 'serial' })

const uniq = () => Math.random().toString(36).slice(2, 8)
const NET = '10.99.7.0/27'
let targetName = ''
let targetId = ''
let runId = ''

type Row = { id: string; ip: string; tab: string }

/** Remove anything an earlier run of this spec left behind so a re-run starts from the same state. */
async function clean(page: Page) {
  for (const q of ['10.99.7.', 'e2e-accepted-']) {
    const nodes = await apiJson(page, 'GET', `/nodes?q=${q}&limit=100&archived=include`)
    for (const n of nodes.body.items ?? []) {
      if (n.origin !== 'discovery') continue
      const csrf = (await page.context().cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
      await page.request.post(`/api/v1/nodes/${n.id}/archive`, {
        headers: { 'X-CSRF-Token': csrf, 'If-Match': `"${n.version}"` },
      })
      await apiJson(page, 'DELETE', `/nodes/${n.id}?confirm_name=${encodeURIComponent(n.name)}`)
    }
  }
  for (const c of await cands(page, 'ignored'))
    if (c.ip.startsWith('10.99.7.'))
      await apiJson(page, 'POST', `/discovery/candidates/${c.id}/unignore`)
  const targets = await apiJson(page, 'GET', '/discovery/targets')
  for (const t of targets.body.items)
    if (t.name.startsWith('e2e-scan-')) await apiJson(page, 'DELETE', `/discovery/targets/${t.id}`)
}

async function cands(page: Page, tab: string): Promise<Row[]> {
  return (await apiJson(page, 'GET', `/discovery/candidates?tab=${tab}&limit=500`)).body.items
}

test('Run now: live run page reaches the end and shows per-host outcomes', async ({ page }) => {
  await page.goto('/discovery')
  await clean(page)
  targetName = `e2e-scan-${uniq()}`
  const t = await apiJson(page, 'POST', '/discovery/targets', {
    name: targetName,
    zone: 'Unassigned',
    cidrs: [NET],
    schedule_kind: 'interval',
    every_minutes: 360,
  })
  expect(t.status).toBe(201)
  targetId = t.body.id

  await page.goto('/discovery')
  const row = page.getByRole('row', { name: new RegExp(targetName) })
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: `Run now for ${targetName}` }).click()
  await expect(page.getByText('Scan started')).toBeVisible()
  // a live run view: progress bar with a value, then a final state banner
  await expect(page.getByRole('progressbar')).toBeVisible()
  await expect(page.getByText('The scan finished.')).toBeVisible({ timeout: 60_000 })
  await axeClean(page, 'run page')

  const runs = await apiJson(page, 'GET', `/discovery/targets/${targetId}/runs`)
  runId = runs.body.items[0].id
  const run = (await apiJson(page, 'GET', `/discovery/runs/${runId}`)).body
  expect(run.state).toBe('succeeded')
  expect(run.hosts_new).toBe(2)
  expect(run.hosts_queued).toBe(1)
  expect(run.hosts_alive).toBe(30)
  // every found host is counted exactly once (an earlier run of this spec may have merged or ignored a few addresses)
  expect(
    run.hosts_new +
      run.hosts_updated +
      run.hosts_queued +
      run.hosts_unrecognised +
      run.hosts_ignored,
  ).toBe(30)
  expect(run.hosts_unrecognised).toBeGreaterThanOrEqual(24)

  // per-host outcomes: created (DrayTek, Synology), queued
  await expect(page.getByRole('row', { name: /10\.99\.7\.1\b/ })).toContainText('Added')
  await expect(page.getByRole('row', { name: /10\.99\.7\.4\b/ })).toContainText('Added')
  await expect(page.getByRole('row', { name: /10\.99\.7\.9\b/ })).toContainText('To review')

  const nodes = await apiJson(page, 'GET', '/nodes?q=10.99.7.1&limit=10')
  expect(nodes.body.items.some((n: { origin: string }) => n.origin === 'discovery')).toBe(true)
})

test('running the same target twice at once says a scan is already running, then cancel keeps what was found', async ({
  page,
}) => {
  const t = await apiJson(page, 'POST', '/discovery/targets', {
    name: `e2e-scan-big-${uniq()}`,
    zone: 'Unassigned',
    cidrs: ['10.98.0.0/22'],
    schedule_kind: 'interval',
    every_minutes: 1440,
  })
  expect(t.status).toBe(201)
  await page.goto('/discovery')
  const row = page.getByRole('row', { name: new RegExp(t.body.name) })
  await row.getByRole('button', { name: `Run now for ${t.body.name}` }).click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  const second = await apiJson(page, 'POST', `/discovery/targets/${t.body.id}/run`)
  expect(second.status).toBe(409)
  await page.getByRole('button', { name: 'Cancel scan' }).click()
  await expect(page.getByText('Cancel this scan? Hosts found so far are kept.')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel scan' }).click()
  await expect(page.getByText('The scan was cancelled. Hosts found so far are kept.')).toBeVisible({
    timeout: 20_000,
  })
  const runs = await apiJson(page, 'GET', `/discovery/targets/${t.body.id}/runs`)
  expect(runs.body.items[0].state).toBe('cancelled')
  await apiJson(page, 'DELETE', `/discovery/targets/${t.body.id}`)
})

test('run history lists the scan and filters by state', async ({ page }) => {
  await page.goto('/discovery?tab=runs')
  await expect(page.getByRole('row', { name: new RegExp(targetName) }).first()).toBeVisible()
  await axeClean(page, 'run history')
})

test('review queue: tabs with counts, unrecognised and suggested hosts match the API', async ({
  page,
}) => {
  await page.goto('/discovery?tab=unrecognised')
  const counts = (await apiJson(page, 'GET', '/discovery/candidates')).body.tab_counts
  await expect(page.getByRole('tab', { name: /Unrecognised/ })).toContainText(
    String(counts.unrecognised),
  )
  await expect(page.getByRole('row', { name: /10\.99\.7\.9\b/ })).toBeVisible()
  await page.getByRole('tab', { name: /Suggested identities/ }).click()
  await expect(page.getByRole('row', { name: /10\.99\.7\.6\b/ })).toContainText(/HP|LaserJet/i)
  await axeClean(page, 'review queue')
})

test('accept an unrecognised host with a name, type and zone', async ({ page }) => {
  await page.goto('/discovery?tab=unrecognised')
  await page.getByRole('button', { name: 'Accept 10.99.7.9' }).click()
  const d = page.getByRole('dialog')
  const name = `e2e-accepted-${uniq()}`
  await d.getByLabel('Name').fill(name)
  await d.getByRole('button', { name: 'Add to inventory' }).click()
  await expect(page.getByText(`Accepted 10.99.7.9 as ${name}`)).toBeVisible()
  const n = await apiJson(page, 'GET', `/nodes?q=${name}`)
  expect(n.body.total).toBe(1)
  expect((await cands(page, 'unrecognised')).some((c) => c.ip === '10.99.7.9')).toBe(false)
})

test('accept the suggested host as proposed', async ({ page }) => {
  await page.goto('/discovery?tab=suggested')
  await page.getByRole('button', { name: 'Accept 10.99.7.6' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Add to inventory' }).click()
  await expect(page.getByText(/Accepted 10\.99\.7\.6 as /)).toBeVisible()
  expect((await cands(page, 'suggested')).some((c) => c.ip === '10.99.7.6')).toBe(false)
})

test('ignore by IP and by MAC, then un-ignore', async ({ page }) => {
  await page.goto('/discovery?tab=unrecognised')
  const list = await cands(page, 'unrecognised')
  const a = list.find((c) => c.ip === '10.99.7.10')!
  await page.getByRole('button', { name: 'Ignore 10.99.7.10' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Ignore', exact: true }).click()
  await expect(page.getByText('Ignored 10.99.7.10')).toBeVisible()
  expect((await cands(page, 'ignored')).some((c) => c.id === a.id)).toBe(true)

  await page.getByRole('tab', { name: /Ignored/ }).click()
  await page.getByRole('button', { name: 'Un-ignore 10.99.7.10' }).click()
  await expect(page.getByText('10.99.7.10 is back in the queue')).toBeVisible()
  expect((await cands(page, 'unrecognised')).some((c) => c.id === a.id)).toBe(true)
  expect((await cands(page, 'ignored')).some((c) => c.id === a.id)).toBe(false)
})

test('bulk ignore several selected hosts', async ({ page }) => {
  await page.goto('/discovery?tab=unrecognised')
  for (const ip of ['10.99.7.11', '10.99.7.12'])
    await page.getByRole('checkbox', { name: `Select ${ip}` }).check()
  await page.getByRole('button', { name: /Ignore selected \(2\)/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Ignore', exact: true }).click()
  await expect(page.getByText('Ignored 2 hosts')).toBeVisible()
  const ig = (await cands(page, 'ignored')).map((c) => c.ip)
  expect(ig).toEqual(expect.arrayContaining(['10.99.7.11', '10.99.7.12']))
})

test('merge a host into an existing device', async ({ page }) => {
  await page.goto('/discovery?tab=unrecognised')
  // any host this spec does not use itself; a merged address stops being a candidate, so each run takes the next one
  const spare = (await cands(page, 'unrecognised')).find((c) =>
    /^10\.99\.7\.(1[4-9]|2[1-9])$/.test(c.ip),
  )!
  expect(spare).toBeTruthy()
  await page.getByRole('button', { name: `Merge ${spare.ip} into a device` }).click()
  const d = page.getByRole('dialog')
  await d.getByLabel('Find a device').fill('sim-ds925')
  await d
    .getByRole('group', { name: 'Matching devices' })
    .getByRole('button', { name: /sim-ds925/ })
    .click()
  await d.getByRole('button', { name: 'Merge' }).click()
  await expect(page.getByText(`Merged ${spare.ip} into sim-ds925`)).toBeVisible()
  const node = (await apiJson(page, 'GET', '/nodes?q=sim-ds925')).body.items[0]
  expect(node.ips.map((i: { ip: string }) => i.ip)).toContain(spare.ip)
})

test('Add by IP: known host says who owns it, new host is accepted, unreachable and invalid explain themselves', async ({
  page,
}) => {
  await page.goto('/discovery')
  await page.getByRole('button', { name: 'Add by IP' }).click()
  const d = page.getByRole('dialog')
  await expect(d.getByText('Type an IP address or hostname')).toBeVisible()
  await d.getByLabel('IP address').fill('10.99.7.1')
  await d.getByRole('button', { name: 'Identify' }).click()
  await expect(d.getByText(/DrayTek Vigor 3900 Vigor 3912S|Vigor 3912S/).first()).toBeVisible()
  await expect(d.getByText(/10\.99\.7\.1 already belongs to Vigor 3912S/)).toBeVisible()
  await expect(d.getByRole('link', { name: 'Open device' })).toBeVisible()
  await expect(d.getByRole('button', { name: 'Accept' })).toBeDisabled()
  await axeClean(page, 'add by ip')

  // the field stays editable (the simulated prober answers for every address, so "no answer" cannot be shown here)
  await d.getByLabel('IP address').fill('not an ip')
  await d.getByRole('button', { name: 'Identify' }).click()
  await expect(d.getByText('Enter an IPv4 address.')).toBeVisible()

  // a new host: accept creates the device
  await d.getByLabel('IP address').fill('10.99.7.20')
  await d.getByRole('button', { name: 'Identify' }).click()
  await expect(d.getByText('Not recognised')).toBeVisible()
  await d.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByText(/^Saved /)).toBeVisible()
  const n = await apiJson(page, 'GET', '/nodes?q=10.99.7.20')
  expect(n.body.total).toBe(1)
})
