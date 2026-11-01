import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'
import { inventoryHandlers, resetInventoryMocks } from './mocks'

function renderAt(path: string) {
  queryClient.clear()
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  server.use(...inventoryHandlers) // the generic inventory mocks must win in their own tests
  resetInventoryMocks()
  queryClient.clear()
})

it('shows the status checks for a device', async () => {
  renderAt('/inventory/sample-3?tab=status')

  expect(await screen.findByRole('heading', { name: 'sim-ds925' })).toBeVisible()
  expect(await screen.findByText('Ping (ICMP)')).toBeVisible()
  expect(screen.getByText('TCP port 443')).toBeVisible()
})

it('lists the devices linked to this one on the Neighbours tab, port on each side', async () => {
  server.use(
    http.get('/api/v1/links', () =>
      HttpResponse.json({
        items: [
          {
            id: 'l1',
            a: 'sample-3',
            b: 'sample-1',
            a_port: 'port2',
            b_port: 'ge1',
            speed: '1G',
            hidden: false,
            down: false,
          },
          {
            id: 'l2',
            a: 'sample-2',
            b: 'sample-1',
            a_port: 'x',
            b_port: 'y',
            speed: '',
            hidden: false,
            down: false,
          },
        ],
      }),
    ),
    http.get('/api/v1/nodes', () =>
      HttpResponse.json({ items: [{ id: 'sample-1', name: 'sim-neighbour' }], total: 1 }),
    ),
  )
  renderAt('/inventory/sample-3?tab=neighbours')

  const link = await screen.findByRole('link', { name: 'sim-neighbour' })
  const row = link.closest('tr')!
  expect(within(row).getByText('port2')).toBeVisible()
  expect(within(row).getByText('ge1')).toBeVisible()
  expect(screen.getAllByRole('row')).toHaveLength(2)
})

it('lets an editor accept a discovery suggestion', async () => {
  const user = userEvent.setup()
  renderAt('/inventory/sample-1')

  expect(await screen.findByText('Discovery found firmware 4.4.3 (locked 4.4.2)')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Accept' }))

  expect(await screen.findByText('Suggestion accepted')).toBeVisible()
  expect(
    screen.queryByText('Discovery found firmware 4.4.3 (locked 4.4.2)'),
  ).not.toBeInTheDocument()
})

it('shows history when audit access is granted', async () => {
  renderAt('/inventory/sample-3?tab=history')

  expect(await screen.findByRole('heading', { name: 'sim-ds925' })).toBeVisible()
  expect(await screen.findByText('Added to the sample lab inventory')).toBeVisible()
})

it('purges an archived virtual machine with the delete endpoint after name confirmation (the server has no separate purge route)', async () => {
  const user = userEvent.setup()
  let purgeUrl = ''
  server.use(
    http.delete('/api/v1/nodes/:id', ({ request }) => {
      purgeUrl = new URL(request.url).pathname + new URL(request.url).search
      return new HttpResponse(null, { status: 204 })
    }),
  )
  renderAt('/inventory/sample-17')

  expect(await screen.findByRole('heading', { name: 'sim-vm-grafana' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Purge permanently' }))

  const dialog = screen.getByRole('dialog')
  const purgeButton = within(dialog).getByRole('button', { name: 'Purge permanently' })
  expect(purgeButton).toBeDisabled()
  await user.type(
    within(dialog).getByRole('textbox', { name: 'Type sim-vm-grafana to confirm' }),
    'sim-vm-grafana',
  )
  await user.click(purgeButton)

  expect(await screen.findByText('Node deleted')).toBeVisible()
  expect(purgeUrl).toBe('/api/v1/nodes/sample-17?confirm_name=sim-vm-grafana')
})

it('shows a not-found state with a return link', async () => {
  renderAt('/inventory/missing-device')

  expect(await screen.findByRole('heading', { name: 'Node not found' })).toBeVisible()
  expect(within(screen.getByRole('main')).getByRole('link', { name: 'Inventory' })).toHaveAttribute(
    'href',
    '/inventory',
  )
})

it('keeps the history tab unavailable to a viewer without audit permission', async () => {
  server.use(
    http.get('/api/v1/me', () =>
      HttpResponse.json({
        ...viewerMe,
        permissions: viewerMe.permissions.filter((permission) => permission !== 'audit.read'),
      }),
    ),
  )
  renderAt('/inventory/sample-3?tab=history')

  expect(await screen.findByRole('heading', { name: 'sim-ds925' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: 'History' })).not.toBeInTheDocument()
  expect(await screen.findByText('You do not have access')).toBeVisible()
})
