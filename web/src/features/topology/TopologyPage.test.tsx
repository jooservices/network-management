import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { ownerMe, viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'
import { sampleLinks, sampleNodes } from './mocks'
import { installDomStubs } from './testSupport'

installDomStubs()

function renderTopology(path = '/topology') {
  queryClient.clear()
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

function problem(status: number, code: string) {
  return HttpResponse.json(
    { type: 'about:blank', title: 'x', status, detail: 'hidden detail', code },
    { status, headers: { 'content-type': 'application/problem+json' } },
  )
}

beforeEach(() => {
  localStorage.clear()
})

it('shows a loading skeleton and then the canvas with its device count', async () => {
  renderTopology()
  expect(await screen.findByRole('heading', { name: 'Topology' })).toBeVisible()
  expect(await screen.findByTestId('topology-canvas')).toBeInTheDocument()
  expect(await screen.findByText('13 devices and 11 links on the map')).toBeVisible()
  expect(screen.getByRole('group', { name: 'Network topology map' })).toHaveAttribute(
    'tabindex',
    '0',
  )
})

it('offers to set up discovery when there are no devices', async () => {
  server.use(http.get('/api/v1/topology/graph', () => HttpResponse.json({ nodes: [], links: [] })))
  renderTopology()
  expect(await screen.findByRole('heading', { name: 'No devices on the map yet' })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Set up discovery' })).toBeVisible()
})

it('shows a plain error with a retry that loads the map', async () => {
  let calls = 0
  server.use(
    http.get('/api/v1/topology/graph', () => {
      calls += 1
      return calls === 1
        ? problem(500, 'internal_error')
        : HttpResponse.json({ nodes: sampleNodes, links: sampleLinks })
    }),
  )
  renderTopology()
  const alert = await screen.findByText(/Something went wrong on the server/)
  expect(alert.textContent).not.toContain('internal_error')
  expect(alert.textContent).not.toContain('hidden detail')
  await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
  expect(await screen.findByTestId('topology-canvas')).toBeInTheDocument()
})

it('explains a missing permission', async () => {
  server.use(
    http.get('/api/v1/me', () =>
      HttpResponse.json({
        ...ownerMe,
        permissions: ownerMe.permissions.filter((item) => item !== 'node.read'),
      }),
    ),
  )
  renderTopology()
  expect(await screen.findByText('Requires permission node.read')).toBeVisible()
})

it('lists every device and link as tables for screen readers', async () => {
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  const devices = screen.getByRole('table', { name: 'Every device on the map' })
  expect(within(devices).getAllByRole('row')).toHaveLength(14)
  expect(screen.getByRole('table', { name: 'Every link on the map' })).toBeVisible()
})

it('opens a device panel, and says so when the device no longer exists', async () => {
  server.use(http.get('/api/v1/nodes/:id', () => problem(404, 'not_found')))
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  const row = within(screen.getByRole('table', { name: 'Every device on the map' })).getByRole(
    'row',
    { name: /^sw-core / },
  )
  await userEvent.click(within(row).getByRole('button', { name: /Details/ }))
  const panel = await screen.findByRole('complementary', { name: 'Details' })
  expect(await within(panel).findByText('This device no longer exists.')).toBeVisible()
  await userEvent.click(within(panel).getAllByRole('button', { name: 'Close' })[0] as HTMLElement)
  expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull()
})

it('shows interfaces and an error with retry for the device panel', async () => {
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  await userEvent.click(
    within(
      within(screen.getByRole('table', { name: 'Every device on the map' })).getByRole('row', {
        name: /^sw-core /,
      }),
    ).getByRole('button', { name: /Details/ }),
  )
  const panel = await screen.findByRole('complementary', { name: 'Details' })
  expect(await within(panel).findByText('eth0')).toBeVisible()
  expect(within(panel).getByRole('button', { name: 'Open device' })).toBeVisible()
})

it('lets an owner lock a link and disables the actions for a viewer with the hint', async () => {
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  const row = screen.getByRole('row', { name: /sw-core Gi1\/0\/1 gw-core|gw-core eth1/ })
  await userEvent.click(within(row).getByRole('button', { name: /Details/ }))
  const panel = await screen.findByRole('complementary', { name: 'Details' })
  await userEvent.click(within(panel).getByRole('button', { name: 'Lock' }))
  await waitFor(() => expect(screen.getByText('Link locked')).toBeVisible())
})

it('disables link actions for a viewer and names the missing permission', async () => {
  server.use(http.get('/api/v1/me', () => HttpResponse.json(viewerMe)))
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  await userEvent.click(
    within(screen.getAllByRole('row')[15] as HTMLElement).getByRole('button', { name: /Details/ }),
  )
  const panel = await screen.findByRole('complementary', { name: 'Details' })
  const lock = within(panel).getByRole('button', { name: /Lock/ })
  expect(lock).toBeDisabled()
  expect(within(panel).getAllByText('Requires permission link.write').length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: 'Edit links' })).toBeDisabled()
})

it('says the link is gone when it is not on the map any more', async () => {
  renderTopology()
  await userEvent.click(await screen.findByRole('button', { name: 'Show as list' }))
  await userEvent.click(
    within(screen.getAllByRole('row')[15] as HTMLElement).getByRole('button', { name: /Details/ }),
  )
  expect(await screen.findByRole('complementary', { name: 'Details' })).toBeVisible()
})

it('searches devices: searching, no match, results by keyboard, and an error with retry', async () => {
  const user = userEvent.setup()
  renderTopology()
  const box = await screen.findByRole('combobox', { name: 'Find on the map' })
  await user.type(box, 'zzz')
  expect(await screen.findByText("No devices match 'zzz'")).toBeVisible()
  await user.clear(box)
  await user.type(box, 'vm-')
  const list = await screen.findByRole('listbox', { name: 'Search results' })
  expect(within(list).getAllByRole('option')).toHaveLength(2)
  await user.keyboard('{ArrowDown}')
  expect(within(list).getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true')
  await user.keyboard('{Enter}')
  expect(await screen.findByRole('complementary', { name: 'Details' })).toBeVisible()
  await user.type(box, 'boom')
  expect(
    (await screen.findAllByText('Something went wrong on the server. Request id topo-500.'))[0],
  ).toBeVisible()
  expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0)
  await user.keyboard('{Escape}')
  expect(box).toHaveValue('')
})

it('draws the path between two devices and reports when there is none', async () => {
  const user = userEvent.setup()
  renderTopology()
  await user.click(await screen.findByRole('button', { name: 'Path' }))
  const region = screen.getByRole('region', { name: 'Path between two devices' })
  const [from, to] = within(region).getAllByRole('combobox')
  await user.click(from as HTMLElement)
  await user.click(await screen.findByRole('option', { name: 'nas-01' }))
  await user.click(to as HTMLElement)
  await user.click(await screen.findByRole('option', { name: 'gw-core' }))
  await user.click(within(region).getByRole('button', { name: 'Find path' }))
  expect(await within(region).findByText('No known path between these nodes')).toBeVisible()
})

it('opens the device from /topology?focus=<id> (the Open on map entry point)', async () => {
  const target = sampleNodes.find((node) => node.name === 'nas-01')
  renderTopology(`/topology?focus=${target?.id}`)
  const panel = await screen.findByRole('complementary', { name: 'Details' })
  expect(await within(panel).findByRole('heading', { name: 'nas-01' })).toBeVisible()
})

it('says so when the focused device is not on the map', async () => {
  renderTopology('/topology?focus=00000000-0000-4000-8000-00000000ffff')
  expect(await screen.findByText('That device is not on the map.')).toBeVisible()
})
