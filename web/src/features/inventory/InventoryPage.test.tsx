import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, it } from 'vitest'
import { viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { queryClient } from '@/queryClient'
import { createAppRouter } from '@/router'
import { inventoryHandlers, resetInventoryMocks } from './mocks'

function renderAt(path = '/inventory') {
  queryClient.clear()
  const router = createAppRouter(createMemoryHistory({ initialEntries: [path] }))
  return {
    router,
    ...render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  }
}

beforeEach(() => {
  localStorage.clear()
  server.use(...inventoryHandlers) // the generic inventory mocks must win in their own tests
  resetInventoryMocks()
  queryClient.clear()
})

it('filters, sorts and opens a device from the inventory table', async () => {
  const user = userEvent.setup()
  const { router } = renderAt('/inventory?status=online')

  expect(await screen.findByRole('heading', { name: 'Inventory' })).toBeVisible()
  const nameSort = screen.getByRole('button', { name: /^Name/ })
  await user.click(nameSort)
  expect(nameSort.closest('th')).toHaveAttribute('aria-sort', 'descending')

  const search = within(screen.getByTestId('inventory-page')).getByRole('searchbox', {
    name: 'Search devices',
  })
  await user.type(search, 'sim-ds925')
  await waitFor(() => expect(router.state.location.search.q).toBe('sim-ds925'))
  const device = await screen.findByRole('link', { name: 'sim-ds925' })
  await user.click(device)

  expect(await screen.findByRole('heading', { name: 'sim-ds925' })).toBeVisible()
  expect(router.state.location.pathname).toBe('/inventory/sample-3')
})

it('creates a node from the add dialog', async () => {
  const user = userEvent.setup()
  renderAt()

  await user.click(await screen.findByRole('button', { name: 'Add a device' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add a device' })
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'sim-test-router')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Device type' }), 'router')
  const catalogIdentity = screen.getByRole('combobox', { name: 'Catalog identity' })
  await user.type(catalogIdentity, 'DrayTek')
  await user.click(await screen.findByRole('option', { name: 'DrayTek · Vigor 3912S' }))
  expect(screen.getByRole('textbox', { name: 'Vendor' })).toHaveValue('DrayTek')
  await user.type(screen.getByRole('textbox', { name: 'IP addresses' }), '10.99.8.1')
  await user.click(screen.getByRole('button', { name: /^Add device$/ }))

  expect(await screen.findByText('Node created')).toBeVisible()
  expect(dialog).not.toBeInTheDocument()
})

it('links a duplicate name to the existing device', async () => {
  const user = userEvent.setup()
  renderAt()

  await user.click(await screen.findByRole('button', { name: 'Add a device' }))
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'sim-ds925')
  await user.click(screen.getByRole('button', { name: /^Add device$/ }))

  expect(
    await screen.findByText('A node named sim-ds925 already exists in zone Lab LAN.'),
  ).toBeVisible()
  expect(
    (await screen.findByRole('link', { name: 'Open sim-ds925' })).getAttribute('href'),
  ).toContain('/inventory/sample-3')
})

it('shows API validation errors on the field named by the server', async () => {
  server.use(
    http.post('/api/v1/nodes', () =>
      HttpResponse.json(
        {
          type: 'about:blank',
          title: 'Invalid device',
          status: 422,
          code: 'validation_failed',
          errors: [
            { field: 'type', code: 'field_invalid', message: 'Select a supported device type.' },
          ],
        },
        { status: 422, headers: { 'content-type': 'application/problem+json' } },
      ),
    ),
  )
  const user = userEvent.setup()
  renderAt()

  await user.click(await screen.findByRole('button', { name: 'Add a device' }))
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'sim-validation-test')
  await user.click(screen.getByRole('button', { name: /^Add device$/ }))

  expect(await screen.findByText('Select a supported device type.')).toBeVisible()
  expect(screen.getByRole('combobox', { name: 'Device type' })).toHaveAttribute(
    'aria-invalid',
    'true',
  )
})

it('shows the plain-language reload flow after an edit conflict', async () => {
  const user = userEvent.setup()
  renderAt('/inventory/sample-1')

  expect(await screen.findByRole('heading', { name: 'sim-vigor3912s' })).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Edit' }))
  const name = await screen.findByRole('textbox', { name: 'Name' })
  await user.clear(name)
  await user.type(name, 'sim-vigor3912s-renamed')
  localStorage.setItem('nm-mock-inventory-conflict', '412')
  await user.click(screen.getByRole('button', { name: 'Save changes' }))

  expect(
    await screen.findByText('Someone else changed this node. Reload to see their changes.'),
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Reload' }))
  expect(await screen.findByRole('heading', { name: 'sim-vigor3912s' })).toBeVisible()
})

it('disables editing for the viewer and explains the required permission', async () => {
  server.use(http.get('/api/v1/me', () => HttpResponse.json(viewerMe)))
  renderAt('/inventory/sample-1')

  const edit = await screen.findByRole('button', { name: 'Edit' })
  expect(edit).toBeDisabled()
  expect(screen.getAllByText('Requires permission inventory.write').length).toBeGreaterThan(0)
})
