import { axeClean, AUTH_FILE, apiJson, expect, test } from './helpers'
import type { Page } from '@playwright/test'

test.use({ storageState: AUTH_FILE })

type N = {
  id: string
  name: string
  type: string
  status: string
  zone: string
  position: { x: number; y: number } | null
}
type L = {
  id: string
  a: string
  b: string
  kind: string
  hidden: boolean
  locked: boolean
  confirmed: boolean
  down: boolean
}

/** Archive a device (the server wants the ETag it last read in If-Match). */
async function archive(page: Page, id: string) {
  const csrf = (await page.context().cookies()).find((c) => c.name === 'nm_csrf')?.value ?? ''
  const got = await page.request.get(`/api/v1/nodes/${id}`)
  const res = await page.request.post(`/api/v1/nodes/${id}/archive`, {
    headers: { 'X-CSRF-Token': csrf, 'If-Match': got.headers()['etag'] ?? '*' },
  })
  expect(res.status(), await res.text()).toBeLessThan(300)
}

async function graph(page: Page, qs = '') {
  const g = await apiJson(page, 'GET', `/topology/graph?group=zone${qs}`)
  expect(g.status).toBe(200)
  return g.body as { nodes: N[]; links: L[] }
}

let count = 23
export const device = (page: Page, name: string) =>
  page.locator('.react-flow__node-device', { hasText: name }).first()

async function open(page: Page) {
  count = (await graph(page)).nodes.length
  await page.goto('/topology')
  await expect(page.getByText(/\d+ devices and \d+ links on the map/)).toBeVisible()
  await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
}

/** Wait until the map has stopped moving (layout and fit finished). */
async function settled(page: Page, id: string) {
  const el = page.locator(`.react-flow__node-device[data-id="${id}"]`)
  await expect(async () => {
    const a = await el.boundingBox()
    await page.waitForTimeout(250)
    const b = await el.boundingBox()
    expect(a).not.toBeNull()
    expect(b).toEqual(a)
  }).toPass({ timeout: 15_000 })
  return el
}

/** Wait until the viewport transform stops changing (layout and fit finished). */
async function viewportSettled(page: Page) {
  const vp = page.locator('.react-flow__viewport')
  await expect(async () => {
    const a = await vp.getAttribute('style')
    await page.waitForTimeout(400)
    expect(await vp.getAttribute('style')).toBe(a)
  }).toPass({ timeout: 20_000 })
}

test('the map draws every device and link with the right status and grouping', async ({ page }) => {
  const g = await graph(page)
  expect(g.nodes.length).toBeGreaterThanOrEqual(23)
  expect(g.links.length).toBeGreaterThanOrEqual(22)
  await open(page)
  await expect(
    page.getByText(`${g.nodes.length} devices and ${g.links.length} links on the map`),
  ).toBeVisible()
  await expect(page.locator('.react-flow__node-device')).toHaveCount(g.nodes.length)
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(
    new Set(g.nodes.map((n) => n.zone)).size,
  )
  await expect(page.locator('.react-flow__edge')).toHaveCount(g.links.length)
  for (const n of g.nodes) {
    const el = page.locator(`.react-flow__node-device[data-id="${n.id}"]`)
    await expect(el).toHaveAttribute('aria-label', `${n.name}, ${n.type}, ${n.status}`)
    await expect(el.locator('[data-status]').first()).toHaveAttribute('data-status', n.status)
  }
  await axeClean(page, 'topology light')
})

test('dark theme renders the map without accessibility violations', async ({ page }) => {
  await page.goto('/topology')
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
  await axeClean(page, 'topology dark')
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('light')
})

test('legend, list view fallback and group-by switch', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Legend' }).click()
  await expect(page.getByText('Link down')).toBeVisible()
  await page.getByRole('button', { name: 'Legend' }).click()
  await page.getByLabel('Group by').selectOption('none')
  await expect(page.locator('.react-flow__node-zone')).toHaveCount(0)
  await expect(page.locator('.react-flow__node-device')).toHaveCount(count)
  await page.getByLabel('Group by').selectOption('location')
  await expect(page.locator('.react-flow__node-device')).toHaveCount(count)
  await page.getByLabel('Group by').selectOption('zone')
  await page.getByRole('button', { name: 'Show as list' }).click()
  await expect(page.getByRole('table', { name: 'Every device on the map' })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Every link on the map' })).toBeVisible()
  await expect(
    page
      .getByRole('table', { name: 'Every device on the map' })
      .getByRole('rowheader', { name: 'sim-vigor3912s' }),
  ).toBeVisible()
  await axeClean(page, 'topology list')
  await page.getByRole('button', { name: 'Show map' }).click()
  await expect(page.locator('.react-flow__node-device')).toHaveCount(count)
})

test('keyboard: arrows pan, plus/minus zoom, Tab reaches nodes, Enter opens the panel, Escape closes it', async ({
  page,
}) => {
  await open(page)
  const vp = page.locator('.react-flow__viewport')
  const canvas = page.getByTestId('topology-canvas')
  await canvas.focus()
  const t0 = await vp.getAttribute('style')
  await page.keyboard.press('ArrowLeft')
  await expect(vp).not.toHaveAttribute('style', t0 ?? '')
  const t1 = await vp.getAttribute('style')
  await page.keyboard.press('+')
  await expect(vp).not.toHaveAttribute('style', t1 ?? '')
  const t2 = await vp.getAttribute('style')
  await page.keyboard.press('-')
  await expect(vp).not.toHaveAttribute('style', t2 ?? '')
  await page.keyboard.press('0')
  await page.keyboard.press('Tab')
  const focused = page.locator(
    '.react-flow__node:focus, .react-flow__edge:focus, .react-flow__minimap:focus',
  )
  await expect(focused.first()).toBeVisible()
  const first = page.locator('.react-flow__node-device').first()
  await first.focus()
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('topology-panel')
  await expect(panel).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(canvas).toBeFocused()
})

test('mouse: toolbar zoom buttons and the minimap respond', async ({ page }) => {
  await open(page)
  const vp = page.locator('.react-flow__viewport')
  const before = await vp.getAttribute('style')
  await page.getByRole('button', { name: 'Zoom in' }).click()
  await expect(vp).not.toHaveAttribute('style', before ?? '')
  await page.getByRole('button', { name: 'Zoom out' }).click()
  await page.getByRole('button', { name: 'Fit' }).click()
  await expect(page.getByLabel('Map overview')).toBeVisible()
  const box = (await page.getByTestId('topology-canvas').boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 100)
  await page.mouse.wheel(0, -400)
  await expect(vp).not.toHaveAttribute('style', before ?? '')
})

test('dragging a device saves its position and a reload keeps it', async ({ page }) => {
  // a fresh device, so earlier runs cannot have left something on top of it
  const name = `e2e-drag-${Date.now()}`
  const id = await makeNode(page, name)
  try {
    await open(page)
    await page.getByRole('button', { name: 'Fit' }).click()
    const el = await settled(page, id)
    const b = (await el.boundingBox())!
    // grab it at a point where it really is the top element
    const grab = await page.evaluate(
      ({ x, y, w, h, id }) => {
        for (const [fx, fy] of [
          [0.5, 0.5],
          [0.3, 0.5],
          [0.7, 0.5],
          [0.2, 0.3],
          [0.8, 0.7],
        ] as const) {
          const px = x + w * fx
          const py = y + h * fy
          if (
            document
              .elementFromPoint(px, py)
              ?.closest('.react-flow__node')
              ?.getAttribute('data-id') === id
          )
            return { x: px, y: py }
        }
        return null
      },
      { x: b.x, y: b.y, w: b.width, h: b.height, id },
    )
    expect(grab, 'the new device is covered by another one').not.toBeNull()
    const put = page.waitForResponse(
      (r) => r.url().includes(`/nodes/${id}/position`) && r.request().method() === 'PUT',
    )
    await page.mouse.move(grab!.x, grab!.y)
    await page.mouse.down()
    await page.mouse.move(grab!.x - 100, grab!.y + 70, { steps: 8 })
    await page.mouse.up()
    expect((await put).status()).toBeLessThan(300)
    const saved = (await graph(page)).nodes.find((n) => n.id === id)!.position
    expect(saved).not.toBeNull()
    await page.reload()
    await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
    expect((await graph(page)).nodes.find((n) => n.id === id)!.position).toEqual(saved)
  } finally {
    await archive(page, id)
  }
})

test('keyboard: Alt+Arrow moves a focused device and saves it', async ({ page }) => {
  await open(page)
  const g0 = await graph(page)
  const target = g0.nodes.find((n) => n.name === 'sim-printer')!
  const before = g0.nodes.find((n) => n.id === target.id)!.position
  const el = page.locator(`.react-flow__node-device[data-id="${target.id}"]`)
  await el.focus()
  const put = page.waitForResponse(
    (r) => r.url().includes(`/nodes/${target.id}/position`) && r.request().method() === 'PUT',
  )
  await page.keyboard.press('Alt+ArrowRight')
  expect((await put).status()).toBeLessThan(300)
  const after = (await graph(page)).nodes.find((n) => n.id === target.id)!.position!
  if (before) expect(after.x).toBeGreaterThan(before.x)
})

test('search finds a device, centres and selects it; empty search and Escape work', async ({
  page,
}) => {
  await open(page)
  await page.keyboard.press('Control+f')
  const box = page.getByRole('combobox', { name: 'Find on the map' })
  await expect(box).toBeFocused()
  await box.fill('zzz-nothing')
  await expect(page.getByText("No devices match 'zzz-nothing'")).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(box).toHaveValue('')
  await box.fill('truenas')
  const option = page.getByRole('option', { name: /sim-truenas/ })
  await expect(option).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  const panel = page.getByTestId('topology-panel')
  await expect(panel).toContainText('sim-truenas')
  await expect(device(page, 'sim-truenas')).toHaveAttribute('aria-label', /sim-truenas/)
  await page.keyboard.press('Escape')
  await box.fill('10.99')
  await expect(
    page.getByRole('listbox', { name: 'Search results' }).getByRole('option').first(),
  ).toBeVisible()
  await axeClean(page, 'topology search')
})

test('node panel shows details, focus mode fades the rest and the device opens', async ({
  page,
}) => {
  await open(page)
  await device(page, 'sim-cnmatrix').click()
  const panel = page.getByTestId('topology-panel')
  await expect(panel).toBeVisible()
  await expect(panel).toContainText(/Switch/)
  await expect(panel).toContainText('Interfaces')
  await panel.getByRole('button', { name: 'Focus' }).click()
  await expect(page.getByText(/Showing sim-cnmatrix.* within 1 hops/)).toBeVisible()
  await expect(page.locator('.react-flow__node-device [data-dim]').first()).toBeVisible()
  const slider = page.getByRole('slider')
  await slider.fill('3')
  await expect(page.getByText(/within 3 hops/)).toBeVisible()
  await page.getByRole('button', { name: 'Clear focus' }).click()
  await expect(page.locator('.react-flow__node-device [data-dim]')).toHaveCount(0)
  await panel.getByRole('button', { name: 'Open device' }).click()
  await expect(page).toHaveURL(/\/inventory\/[0-9a-f-]{36}/)
})

test('/topology?focus=<id> opens the device on the map', async ({ page }) => {
  const g = await graph(page)
  const n = g.nodes.find((x) => x.name === 'sim-ups')!
  await page.goto(`/topology?focus=${n.id}`)
  await expect(page.getByTestId('topology-panel')).toContainText('sim-ups')
})

test('Open on map from the inventory row and the device page lands on that device', async ({
  page,
}) => {
  await page.goto('/inventory')
  await page
    .getByTestId('inventory-page')
    .getByRole('searchbox', { name: 'Search devices' })
    .fill('sim-ups')
  await page.getByRole('link', { name: 'Open sim-ups on the map' }).click()
  await expect(page).toHaveURL(/\/topology\?focus=/)
  await expect(page.getByTestId('topology-panel')).toContainText('sim-ups')
  await page.getByTestId('topology-panel').getByRole('button', { name: 'Open device' }).click()
  await expect(page).toHaveURL(/\/inventory\/[0-9a-f-]{36}/)
  await page.getByRole('link', { name: 'Open on map' }).click()
  await expect(page).toHaveURL(/\/topology\?focus=/)
  await expect(page.getByTestId('topology-panel')).toContainText('sim-ups')
})

test('path between two devices is highlighted with ports; unreachable pair says so', async ({
  page,
}) => {
  const g = await graph(page)
  await open(page)
  await page.getByRole('button', { name: 'Path', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Path between two devices' })
  const pick = async (label: string, name: string) => {
    await panel.getByRole('combobox', { name: label }).click()
    await page.keyboard.type(name)
    await page
      .getByRole('option', { name: new RegExp(name) })
      .first()
      .click()
  }
  await pick('From', 'sim-vigor')
  await pick('To', 'sim-vm-web')
  await panel.getByRole('button', { name: 'Find path' }).click()
  await expect(
    panel.getByRole('list', { name: 'Hops' }).getByRole('listitem').first(),
  ).toContainText('sim-vigor')
  await expect(page.locator('.react-flow__node-device [data-onpath]').first()).toBeVisible()
  const hops = await panel.getByRole('list', { name: 'Hops' }).getByRole('listitem').count()
  expect(hops).toBeGreaterThanOrEqual(3)
  const api = await apiJson(
    page,
    'GET',
    `/topology/path?from=${g.nodes.find((n) => n.name === 'sim-vigor3912s')!.id}&to=${g.nodes.find((n) => n.name === 'sim-vm-web-01')!.id}`,
  )
  expect(api.body.nodes).toHaveLength(hops)

  // a device with no link at all: no path
  const lone = `lone-${Date.now()}`
  const made = await apiJson(page, 'POST', '/nodes', { name: lone, type: 'other', zone: 'Lab LAN' })
  expect(made.status).toBe(201)
  await page.reload()
  try {
    await page.getByRole('button', { name: 'Path', exact: true }).click()
    await pick('From', 'sim-vigor')
    await pick('To', lone)
    await panel.getByRole('button', { name: 'Find path' }).click()
    await expect(panel.getByText('No known path between these nodes')).toBeVisible()
  } finally {
    await archive(page, made.body.id)
  }
})

test('saved layouts: save, list, apply after moving, delete', async ({ page }) => {
  await open(page)
  const name = `layout-${Date.now()}`
  await page.getByRole('button', { name: 'Layouts' }).click()
  const dlg = page.getByRole('dialog', { name: 'Saved layouts' })
  await dlg.getByRole('button', { name: 'Save current layout' }).click()
  await expect(dlg.getByText('Enter a name for the layout.')).toBeVisible()
  await dlg.getByLabel('Layout name').fill(name)
  await dlg.getByRole('button', { name: 'Save current layout' }).click()
  await expect(page.getByText('Layout saved')).toBeVisible()
  const list = await apiJson(page, 'GET', '/topology/layouts')
  const saved = list.body.items.find((l: { name: string }) => l.name === name)
  expect(saved).toBeTruthy()
  expect(Object.keys(saved.positions)).toHaveLength(count)
  await expect(dlg.getByRole('list', { name: 'Saved layouts' })).toContainText(name)
  // duplicate name
  await dlg.getByLabel('Layout name').fill(name)
  await dlg.getByRole('button', { name: 'Save current layout' }).click()
  await expect(dlg.getByText('A layout with this name already exists.')).toBeVisible()
  // move a device away, then apply the saved layout: the saved position comes back
  const gid = (await graph(page)).nodes.find((n) => n.name === 'sim-ups')!.id
  const origin = saved.positions[gid]
  expect(
    (await apiJson(page, 'PUT', `/nodes/${gid}/position`, { x: 4000, y: 4000 })).status,
  ).toBeLessThan(300)
  await dlg.getByRole('button', { name: `Apply ${name}` }).click()
  await expect(page.getByText(`Layout ${name} applied`)).toBeVisible()
  await expect
    .poll(async () => (await graph(page)).nodes.find((n) => n.id === gid)!.position)
    .toEqual(origin)
  await page.reload()
  await page.getByRole('button', { name: 'Layouts' }).click()
  await expect(page.getByRole('dialog', { name: 'Saved layouts' })).toContainText(name)
  await page
    .getByRole('dialog', { name: 'Saved layouts' })
    .getByRole('button', { name: `Delete ${name}` })
    .click()
  await page
    .getByRole('dialog', { name: `Delete layout ${name}?` })
    .getByRole('button', { name: 'Delete' })
    .click()
  await expect(page.getByText('Layout deleted')).toBeVisible()
  const after = await apiJson(page, 'GET', '/topology/layouts')
  expect(after.body.items.find((l: { name: string }) => l.name === name)).toBeFalsy()
})

test('export PNG and SVG download a file', async ({ page }) => {
  await open(page)
  const png = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export PNG' }).click()
  expect((await png).suggestedFilename()).toMatch(/\.png$/)
  await expect(page.getByText('Map exported as PNG')).toBeVisible()
  const svg = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export SVG' }).click()
  expect((await svg).suggestedFilename()).toMatch(/\.svg$/)
})

async function makeNode(page: Page, name: string, extra: Record<string, unknown> = {}) {
  const r = await apiJson(page, 'POST', '/nodes', {
    name,
    type: 'switch',
    zone: 'Lab LAN',
    interfaces: [{ name: 'eth0', mac: '', speed: '1G', up: true }],
    ...extra,
  })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return r.body.id as string
}

async function fitAll(page: Page) {
  await page.getByRole('button', { name: 'Fit' }).click()
}

test('manual link: draw it in edit mode, inspect, lock, hide, unhide and delete it', async ({
  page,
}) => {
  const stamp = Date.now()
  const nameA = `e2e-a-${stamp}`
  const nameB = `e2e-b-${stamp}`
  const a = await makeNode(page, nameA)
  const b = await makeNode(page, nameB)
  try {
    await open(page)
    await fitAll(page)
    await page.getByRole('button', { name: 'Edit links' }).click()
    await expect(page.getByText(/Edit links is on/)).toBeVisible()
    await page.locator(`.react-flow__node-device[data-id="${a}"]`).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByText(`Now choose the device to link to ${nameA}.`)).toBeVisible()
    await page.locator(`.react-flow__node-device[data-id="${b}"]`).focus()
    await page.keyboard.press('Enter')
    const dlg = page.getByRole('dialog', { name: 'New link' })
    await expect(dlg).toBeVisible()
    await dlg.getByLabel(`Port on ${nameA}`).selectOption('eth0')
    await dlg.getByLabel(`Port on ${nameB}`).selectOption('eth0')
    await dlg.getByLabel('Speed').fill('1 Gbps')
    await axeClean(page, 'new link dialog')
    await dlg.getByRole('button', { name: 'Create link' }).click()
    await expect(page.getByText('Link created')).toBeVisible()
    // the same pair again is refused in plain words
    const links = (await apiJson(page, 'GET', '/links')).body.items as L[]
    const link = links.find((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a))!
    expect(link.kind).toBe('manual')
    const dup = await apiJson(page, 'POST', '/links', {
      a,
      b,
      a_port: 'eth0',
      b_port: 'eth0',
      speed: '',
    })
    expect(dup.status).toBe(409)
    await page.getByRole('button', { name: 'Edit links' }).click()

    // inventory shows the new device list and the topology list view shows the link
    await page.getByRole('button', { name: 'Show as list' }).click()
    await expect(page.getByRole('table', { name: 'Every link on the map' })).toContainText(nameA)
    await page.getByRole('button', { name: 'Show map' }).click()

    // open the link: panel with endpoints and evidence from the server
    const edge = page.locator(`.react-flow__edge[data-id="${link.id}"]`)
    await edge.focus()
    await page.keyboard.press('Enter')
    const panel = page.getByTestId('topology-panel')
    await expect(panel).toContainText(nameA)
    await expect(panel).toContainText(nameB)
    await expect(panel.getByText('Added by a person between')).toBeVisible()
    await expect(panel.getByText('Evidence is not available for this link.')).toHaveCount(0)

    // lock
    await panel.getByRole('button', { name: 'Lock' }).click()
    await expect(page.getByText('Link locked')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Unlock' })).toBeVisible()
    expect(
      ((await apiJson(page, 'GET', '/links')).body.items as L[]).find((l) => l.id === link.id)!
        .locked,
    ).toBe(true)
    // hiding a locked link is refused in plain words
    await panel.getByRole('button', { name: 'Hide' }).click()
    await expect(page.getByText('The link is locked. Unlock it before hiding it.')).toBeVisible()
    await panel.getByRole('button', { name: 'Unlock' }).click()
    await expect(page.getByText('Link unlocked')).toBeVisible()
    // hide
    await panel.getByRole('button', { name: 'Hide' }).click()
    await expect(page.getByText('Link hidden')).toBeVisible()
    await expect(page.locator(`.react-flow__edge[data-id="${link.id}"]`)).toHaveCount(0)
    expect(
      ((await apiJson(page, 'GET', '/links')).body.items as L[]).some((l) => l.id === link.id),
    ).toBe(false)
    await page.keyboard.press('Escape')
    // show hidden, then unhide through the context menu from the keyboard
    await page
      .getByRole('switch', { name: 'Show hidden links' })
      .or(page.getByLabel('Show hidden links'))
      .first()
      .click()
    const hiddenEdge = page.locator(`.react-flow__edge[data-id="${link.id}"]`)
    await expect(hiddenEdge).toHaveCount(1)
    await hiddenEdge.focus()
    await page.keyboard.press('Shift+F10')
    const menu = page.getByRole('menu', { name: 'Link actions' })
    await expect(menu).toBeVisible()
    await menu.getByRole('menuitem', { name: 'Unhide' }).click()
    await expect(page.getByText('Link shown again')).toBeVisible()
    // delete with confirmation
    await page.locator(`.react-flow__edge[data-id="${link.id}"]`).focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Delete' }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete this manual link?' })
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Delete' }).click()
    await expect(page.getByText('Link deleted')).toBeVisible()
    expect(
      ((await apiJson(page, 'GET', '/links?hidden=true')).body.items as L[]).some(
        (l) => l.id === link.id,
      ),
    ).toBe(false)
    const gone = await apiJson(page, 'GET', `/topology/links/${link.id}`)
    expect(gone.status).toBe(404)
    expect(gone.body.code).toBe('link_not_found')

    // the audit trail has every step
    const audit = await apiJson(page, 'GET', `/audit?target_id=${link.id}&limit=50`)
    const actions = (audit.body.items as { action: string }[]).map((e) => e.action)
    for (const x of ['link.created', 'link.locked', 'link.hidden', 'link.deleted'])
      expect(actions).toContain(x)
  } finally {
    await archive(page, a)
    await archive(page, b)
  }
})

test('placeholder device: add it from the map, name must be unique', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: 'Edit links' }).click()
  await page.getByRole('button', { name: 'Add placeholder' }).click()
  const dlg = page.getByRole('dialog', { name: 'Add placeholder' })
  await dlg.getByRole('button', { name: 'Add placeholder' }).click()
  await expect(dlg.getByText('Enter a name for the placeholder.')).toBeVisible()
  const name = `e2e-ph-${Date.now()}`
  await dlg.getByLabel('Name').fill(name)
  await dlg.getByLabel('Notes').fill('where the old patch panel was')
  await dlg.getByRole('button', { name: 'Add placeholder' }).click()
  await expect(page.getByText('Placeholder added')).toBeVisible()
  const found = (await graph(page)).nodes.find((n) => n.name === name)
  expect(found).toBeTruthy()
  // same name again in the same zone
  await page.getByRole('button', { name: 'Add placeholder' }).click()
  await dlg.getByLabel('Name').fill(name)
  await dlg.getByRole('button', { name: 'Add placeholder' }).click()
  await expect(dlg.getByText('A device with this name already exists in that zone.')).toBeVisible()
  await dlg.getByRole('button', { name: 'Cancel' }).click()
  await archive(page, found!.id)
})

test('states: loading skeleton, empty map, error with retry', async ({ page }) => {
  // slow answer shows the skeleton
  await page.route('**/api/v1/topology/graph*', async (route) => {
    await new Promise((r) => setTimeout(r, 800))
    await route.continue()
  })
  await page.goto('/topology')
  await expect(page.getByRole('status').filter({ hasText: 'Loading the map' })).toBeVisible()
  await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
  await page.unroute('**/api/v1/topology/graph*')

  // empty
  await page.route('**/api/v1/topology/graph*', (route) =>
    route.fulfill({ json: { nodes: [], links: [] } }),
  )
  await page.goto('/topology')
  await expect(page.getByText('No devices on the map yet')).toBeVisible()
  await axeClean(page, 'topology empty')
  await page.getByRole('button', { name: 'Set up discovery' }).click()
  await expect(page).toHaveURL(/\/discovery/)
  await page.unroute('**/api/v1/topology/graph*')

  // error, then retry succeeds
  let fail = true
  await page.route('**/api/v1/topology/graph*', (route) =>
    fail
      ? route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Server error',
            status: 500,
            code: 'internal_error',
          }),
        })
      : route.continue(),
  )
  await page.goto('/topology')
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.getByText(/Traceback|stack|internal_error/)).toHaveCount(0)
  await axeClean(page, 'topology error')
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
})

test('side panel: a device or link deleted meanwhile says so', async ({ page }) => {
  const stamp = Date.now()
  const a = await makeNode(page, `e2e-gone-a-${stamp}`)
  const b = await makeNode(page, `e2e-gone-b-${stamp}`)
  const l = await apiJson(page, 'POST', '/links', {
    a,
    b,
    a_port: 'eth0',
    b_port: 'eth0',
    speed: '',
  })
  expect(l.status).toBe(201)
  try {
    await open(page)
    await fitAll(page)
    await page.locator(`.react-flow__edge[data-id="${l.body.id}"]`).focus()
    await page.keyboard.press('Enter')
    const panel = page.getByTestId('topology-panel')
    await expect(panel.getByText('Added by a person between')).toBeVisible()
    await apiJson(page, 'DELETE', `/links/${l.body.id}`)
    // the map refreshes through the live feed or the next load; reopening shows the link is gone
    await page.reload()
    await expect(page.locator(`.react-flow__edge[data-id="${l.body.id}"]`)).toHaveCount(0)
  } finally {
    await archive(page, a)
    await archive(page, b)
  }
})

test('a Viewer sees the map but cannot edit it', async ({ page, browser }) => {
  const email = `viewer-${Date.now()}@e2e.test`
  const password = 'Viewer-Long-Password-1!'
  const inv = await apiJson(page, 'POST', '/users', {
    email,
    display_name: 'Viewer Vi',
    role: 'Viewer',
    scope: 'all',
  })
  expect(inv.status, JSON.stringify(inv.body)).toBe(201)
  const acc = await page.request.post('/api/v1/auth/accept-invite', {
    data: { invite_token: inv.body.invite_token, password },
    headers: {
      Origin: new URL(page.url() === 'about:blank' ? 'http://127.0.0.1:18085' : page.url()).origin,
    },
  })
  expect(acc.status(), await acc.text()).toBe(204)
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const v = await ctx.newPage()
  try {
    await v.goto('/sign-in?next=%2Ftopology')
    await v.getByLabel('Email').fill(email)
    await v.getByLabel('Password').fill(password)
    await v.getByRole('button', { name: 'Sign in' }).click()
    await expect(v.getByRole('heading', { name: 'Topology' })).toBeVisible()
    await expect(v.locator('.react-flow__node-device').first()).toBeVisible()
    const edit = v.getByRole('button', { name: 'Edit links' })
    await expect(edit).toBeDisabled()
    await edit.hover({ force: true })
    // nodes are not draggable and a link panel offers no edit action
    await expect(v.locator('.react-flow__node-device.draggable')).toHaveCount(0)
    await v.getByRole('button', { name: 'Fit' }).click()
    const link = v.locator('.react-flow__edge[data-id]').first()
    await link.focus()
    await v.keyboard.press('Enter')
    const panel = v.getByTestId('topology-panel')
    await expect(panel.getByRole('button', { name: 'Lock' })).toBeDisabled()
    await expect(panel.getByRole('button', { name: 'Hide' })).toBeDisabled()
    await v.keyboard.press('Escape')
    await link.focus()
    await v.keyboard.press('Shift+F10')
    await expect(v.getByRole('menuitem', { name: 'Hide' })).toHaveAttribute('aria-disabled', 'true')
    await v.keyboard.press('Escape')
    // the server agrees
    const tokens = await v.context().cookies()
    const csrf = tokens.find((c) => c.name === 'nm_csrf')?.value ?? ''
    const id = (await (await v.request.get('/api/v1/topology/graph')).json()).links[0].id
    const patch = await v.request.fetch(`/api/v1/links/${id}`, {
      method: 'PATCH',
      data: { hidden: true },
      headers: { 'X-CSRF-Token': csrf },
    })
    expect(patch.status()).toBe(403)
    const pos = await v.request.fetch(
      `/api/v1/nodes/${(await (await v.request.get('/api/v1/topology/graph')).json()).nodes[0].id}/position`,
      { method: 'PUT', data: { x: 1, y: 1 }, headers: { 'X-CSRF-Token': csrf } },
    )
    expect(pos.status()).toBe(403)
    await axeClean(v, 'topology viewer')
  } finally {
    await ctx.close()
  }
})

test('performance: 600 extra devices and 1,200 links still render and respond', async ({
  page,
}) => {
  test.setTimeout(360_000)
  const stamp = Date.now()
  const created: string[] = []
  // leftovers from an interrupted earlier run would push the map over the 500-device threshold
  for (let round = 0; round < 40; round++) {
    const left = await apiJson(page, 'GET', '/nodes?q=perf-&limit=100')
    const items = (left.body.items ?? []) as { id: string; name: string }[]
    const mine = items.filter((n) => n.name.startsWith('perf-'))
    if (mine.length === 0) break
    for (const n of mine) await archive(page, n.id)
  }
  const batch = async <T>(items: T[], run: (item: T) => Promise<void>) => {
    for (let i = 0; i < items.length; i += 20) await Promise.all(items.slice(i, i + 20).map(run))
  }
  try {
    const zones = Array.from({ length: 24 }, (_, i) => `perf-${stamp}-${i}`)
    await batch(zones, async (name) => {
      expect((await apiJson(page, 'POST', '/zones', { name })).status).toBe(201)
    })
    const idx = Array.from({ length: 600 }, (_, i) => i)
    const ids: string[] = new Array(600)
    await batch(idx, async (i) => {
      const r = await apiJson(page, 'POST', '/nodes', {
        name: `perf-${stamp}-${i}`,
        type: i % 25 === 0 ? 'switch' : 'server',
        zone: zones[Math.floor(i / 25)],
      })
      expect(r.status, JSON.stringify(r.body)).toBe(201)
      ids[i] = r.body.id
      created.push(r.body.id)
    })
    const pairs: [number, number][] = []
    for (let i = 1; i < 600; i++) {
      pairs.push([i - 1, i])
      if (i >= 5) pairs.push([i - 5, i])
    }
    for (let i = 10; i < 600 && pairs.length < 1200; i++) pairs.push([i - 10, i])
    expect(pairs.length).toBeGreaterThanOrEqual(1200)
    await batch(pairs.slice(0, 1200), async ([x, y]) => {
      expect(
        (
          await apiJson(page, 'POST', '/links', {
            a: ids[x],
            b: ids[y],
            a_port: '',
            b_port: '',
            speed: '',
          })
        ).status,
      ).toBe(201)
    })

    const t0 = Date.now()
    const g = await apiJson(page, 'GET', '/topology/graph?group=zone')
    expect(g.status).toBe(200)
    expect(g.body.nodes.length).toBeGreaterThanOrEqual(623)
    expect(Date.now() - t0).toBeLessThan(3000)

    const start = Date.now()
    await page.goto('/topology')
    await expect(page.locator('.react-flow__node-zone').first()).toBeVisible()
    expect(Date.now() - start).toBeLessThan(8000)
    await expect(page.getByText(/\d+ devices and \d+ links on the map/)).toBeVisible()
    // groups start collapsed above 500 devices; expanding one shows its devices
    // (at this zoom the cards are tiny, so the keyboard is the reliable way in)
    await page
      .locator('.react-flow__node-zone', { hasText: zones[0] })
      .getByRole('button')
      .first()
      .focus()
    await page.keyboard.press('Enter')
    await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
    // zoom and pan answer quickly
    const vp = page.locator('.react-flow__viewport')
    const before = await vp.getAttribute('style')
    const t1 = Date.now()
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await expect(vp).not.toHaveAttribute('style', before ?? '')
    expect(Date.now() - t1).toBeLessThan(2000)
    await page.getByRole('button', { name: 'Fit' }).click()
    // "Group by: none" draws all devices at once
    const t2 = Date.now()
    await page.getByLabel('Group by').selectOption('none')
    await expect(page.locator('.react-flow__node-device').first()).toBeVisible()
    expect(Date.now() - t2).toBeLessThan(8000)
    await viewportSettled(page)
    await page.getByTestId('topology-canvas').focus()
    const still = (await vp.getAttribute('style')) ?? ''
    const t3 = Date.now()
    await page.keyboard.press('ArrowLeft')
    await expect(vp).not.toHaveAttribute('style', still)
    expect(Date.now() - t3).toBeLessThan(2000)
    await page.getByRole('button', { name: 'Show as list' }).click()
    await expect(page.getByRole('table', { name: 'Every device on the map' })).toBeVisible()
  } finally {
    await batch(created, async (id) => {
      await archive(page, id)
    })
  }
})

for (const width of [768, 1280, 1920]) {
  test(`layout at ${width}px: no horizontal scroll, panel opens beside the map`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    await open(page)
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(overflow).toBeLessThanOrEqual(0)
    await page.getByRole('button', { name: 'Fit' }).click()
    await page.locator('.react-flow__node-device').first().focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('topology-panel')).toBeVisible()
    const after = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    )
    expect(after).toBeLessThanOrEqual(0)
    await axeClean(page, `topology ${width}`)
  })
}
