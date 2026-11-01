import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import type { ReactElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { server } from '@/mocks/server'
import { ToastRegion } from '@/ui/errors/ToastRegion'
import { resetToasts } from '@/ui/errors/toast'
import { sampleLinks, sampleNodes } from '../mocks'
import { EdgeMenu } from './EdgeMenu'
import { NewLinkDialog } from './NewLinkDialog'
import { PlaceholderDialog } from './PlaceholderDialog'

const graph = { nodes: sampleNodes, links: sampleLinks }
const id = (name: string) => sampleNodes.find((node) => node.name === name)?.id ?? ''

function renderWith(element: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      {element}
      <ToastRegion />
    </QueryClientProvider>,
  )
}

function problem(status: number, code: string) {
  return HttpResponse.json(
    { type: 'about:blank', title: 'x', status, detail: 'hidden', code },
    { status, headers: { 'content-type': 'application/problem+json' } },
  )
}

beforeEach(() => {
  localStorage.clear()
  resetToasts()
})

it('shows a skeleton, then port pickers filled from the interfaces', async () => {
  renderWith(
    <NewLinkDialog a={id('pc-01')} b={id('pc-02')} graph={graph} onClose={() => undefined} />,
  )
  expect(screen.getByRole('status')).toBeInTheDocument()
  expect(await screen.findByLabelText(/Port on pc-01/)).toBeVisible()
  expect(screen.getByLabelText(/Port on pc-02/)).toBeVisible()
})

it('says so when a device has no known interfaces', async () => {
  renderWith(
    <NewLinkDialog a={id('pi-jump')} b={id('pc-02')} graph={graph} onClose={() => undefined} />,
  )
  expect(
    await screen.findByText(
      'pi-jump has no known interfaces; the link will be drawn without ports',
    ),
  ).toBeVisible()
})

it('shows an error with Retry when the interfaces cannot be loaded', async () => {
  server.use(http.get('/api/v1/nodes/:id', () => problem(500, 'internal_error')))
  renderWith(
    <NewLinkDialog a={id('pc-01')} b={id('pc-02')} graph={graph} onClose={() => undefined} />,
  )
  expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible()
})

it('maps a refused link to plain words and toasts a created one', async () => {
  const onClose = vi.fn()
  let refuse = true
  server.use(
    http.post('/api/v1/links', () =>
      refuse ? problem(409, 'link_exists') : HttpResponse.json({ id: 'new' }, { status: 201 }),
    ),
  )
  renderWith(<NewLinkDialog a={id('pc-01')} b={id('pc-02')} graph={graph} onClose={onClose} />)
  await screen.findByLabelText(/Port on pc-01/)
  await userEvent.click(screen.getByRole('button', { name: 'Create link' }))
  expect(await screen.findByText('These two ports are already linked.')).toBeVisible()
  refuse = false
  await userEvent.click(screen.getByRole('button', { name: 'Create link' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(await screen.findByText('Link created')).toBeVisible()
})

it('requires a placeholder name and reports a taken name in plain words', async () => {
  renderWith(
    <PlaceholderDialog zones={['Office']} onClose={() => undefined} onCreated={() => undefined} />,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Add placeholder' }))
  expect(screen.getByText('Enter a name for the placeholder.')).toBeVisible()
  await userEvent.type(screen.getByLabelText('Name'), 'pc-01')
  await userEvent.selectOptions(screen.getByLabelText('Zone'), 'Office')
  await userEvent.click(screen.getByRole('button', { name: 'Add placeholder' }))
  expect(
    await screen.findByText('A device with this name already exists in that zone.'),
  ).toBeVisible()
})

it('disables Delete for an inferred link with the hint, and for a viewer', async () => {
  const inferred = sampleLinks[2]!
  const onAction = vi.fn()
  const { unmount } = renderWith(
    <EdgeMenu
      link={inferred}
      x={10}
      y={10}
      canEdit
      onAction={onAction}
      onClose={() => undefined}
    />,
  )
  const remove = screen.getByRole('menuitem', { name: /Delete/ })
  expect(remove).toHaveAttribute('aria-disabled', 'true')
  expect(remove).toHaveTextContent('Inferred links cannot be deleted; hide the link instead')
  await userEvent.click(remove)
  expect(onAction).not.toHaveBeenCalled()
  unmount()

  renderWith(
    <EdgeMenu
      link={sampleLinks[6]!}
      x={10}
      y={10}
      canEdit={false}
      onAction={onAction}
      onClose={() => undefined}
    />,
  )
  expect(screen.getByRole('menuitem', { name: /Lock/ })).toHaveTextContent(
    'Requires permission link.write',
  )
})

it('runs a menu action from the keyboard and closes on Escape', async () => {
  const onAction = vi.fn()
  const onClose = vi.fn()
  renderWith(
    <EdgeMenu link={sampleLinks[6]!} x={10} y={10} canEdit onAction={onAction} onClose={onClose} />,
  )
  const items = screen.getAllByRole('menuitem')
  expect(items[0]).toHaveFocus()
  await userEvent.keyboard('{ArrowDown}{Enter}')
  expect(onAction).toHaveBeenCalledWith(sampleLinks[6], 'hide')
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalled()
})
