import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'
import { operatorMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { problemResponse, renderAdmin } from '@/test/renderAdmin'
import { auditQuery, emptyFilters, summarize } from './api'
import { nodeId } from './mocks'
import { NodeHistory } from './NodeHistory'

describe('audit query', () => {
  it('turns the range and filters into request parameters', () => {
    const now = Date.parse('2026-11-01T10:00:00Z')
    expect(auditQuery(emptyFilters, undefined, now)).toBe('?from=2026-10-31T10%3A00%3A00.000Z')
    expect(
      auditQuery({ ...emptyFilters, range: 'all', action: 'vault.', actor: ' Sam ' }, 'abc', now),
    ).toBe('?actor=Sam&action=vault.&cursor=abc')
    expect(
      auditQuery({ ...emptyFilters, range: 'custom', from: '2026-10-01', to: '2026-10-02' }),
    ).toBe('?from=2026-10-01T00%3A00%3A00Z&to=2026-10-02T23%3A59%3A59Z')
  })

  it('summarises detail without before/after', () => {
    expect(summarize({ role: 'Viewer', before: {}, reason: 'why' })).toBe('why, role: Viewer')
    expect(summarize(null)).toBe('')
  })
})

describe('Audit log page', () => {
  it('lists entries newest first and pages with a cursor', async () => {
    renderAdmin('/audit')
    expect(await screen.findByText('user.invited')).toBeInTheDocument()
    expect(screen.queryByText('node.created')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('node.created')).toBeInTheDocument()
    expect(screen.getByText('That is every matching entry.')).toBeInTheDocument()
  })

  it('shows a loading skeleton, then rows', async () => {
    renderAdmin('/audit')
    expect(await screen.findAllByText('Loading')).not.toHaveLength(0)
    await screen.findByText('user.invited')
  })

  it('keeps filters in the URL and sends them to the server', async () => {
    const seen: string[] = []
    server.use(
      http.get('/api/v1/audit', ({ request }) => {
        seen.push(new URL(request.url).search)
        return HttpResponse.json({ items: [], next_cursor: '' })
      }),
    )
    renderAdmin('/audit')
    await userEvent.type(await screen.findByLabelText('Action starts with'), 'vault.')
    await waitFor(() => expect(window.location.search).toBe('?action=vault.'), { timeout: 2000 })
    await waitFor(() => expect(seen.some((query) => query.includes('action=vault.'))).toBe(true))
    await userEvent.selectOptions(screen.getByLabelText('Target type'), 'node')
    expect(window.location.search).toContain('target_type=node')
  })

  it('reads filters from the URL', async () => {
    renderAdmin('/audit?range=all&actor=Sam%20Okafor')
    expect(await screen.findByText('credential.reveal')).toBeInTheDocument()
    expect(screen.queryByText('user.invited')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Actor')).toHaveValue('Sam Okafor')
  })

  it('shows the empty state and clears filters', async () => {
    renderAdmin('/audit?q=nothing-matches')
    expect(await screen.findByText('No audit records match these filters')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(await screen.findByText('user.invited')).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('shows an error with Retry', async () => {
    server.use(http.get('/api/v1/audit', () => problemResponse(500, 'internal_error')))
    renderAdmin('/audit')
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server')
    server.resetHandlers()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('user.invited')).toBeInTheDocument()
  })

  it('opens a record with Enter, shows the diff with redacted values, closes with Escape', async () => {
    renderAdmin('/audit?range=all')
    const cell = await screen.findByText('node.updated')
    const row = cell.closest('tr')
    expect(row).not.toBeNull()
    row?.focus()
    await userEvent.keyboard('{Enter}')
    const drawer = await screen.findByRole('dialog', { name: 'Audit record #58' })
    expect(within(drawer).getAllByText('[redacted]').length).toBe(2)
    const changed = within(drawer).getByRole('rowheader', { name: /zone/ })
    expect(changed).toHaveTextContent('changed')
    expect(within(drawer).getByRole('rowheader', { name: /notes/ })).not.toHaveTextContent(
      'changed',
    )
    expect(within(drawer).getByText('req-61c0de')).toBeInTheDocument()
    expect(within(drawer).getByText('192.0.2.44')).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('shows the reason and JSON for records without a diff', async () => {
    renderAdmin('/audit?range=all')
    await userEvent.click(await screen.findByText('credential.reveal'))
    const drawer = await screen.findByRole('dialog', { name: 'Audit record #59' })
    expect(within(drawer).getByText('Firmware check on ticket NM-512')).toBeInTheDocument()
    expect(drawer).toHaveTextContent('"request_id": "req-7f2a91"')
  })

  it('links the CSV export with the current filters and confirms it started', async () => {
    renderAdmin('/audit?range=all&action=node.')
    const link = await screen.findByRole('link', { name: 'Export CSV' })
    expect(link).toHaveAttribute('href', '/api/v1/audit/export.csv?action=node.')
    link.addEventListener('click', (event) => event.preventDefault())
    await userEvent.click(link)
    expect(await screen.findByText('Export started')).toBeInTheDocument()
  })

  it('lets the Owner verify integrity', async () => {
    renderAdmin('/audit')
    await userEvent.click(await screen.findByRole('button', { name: 'Verify integrity' }))
    expect(await screen.findByRole('status', { name: '' })).toHaveTextContent(
      'The audit log is intact',
    )
  })

  it('reports a broken chain', async () => {
    server.use(
      http.get('/api/v1/audit/verify', () =>
        HttpResponse.json({ intact: false, first_bad_id: 55 }),
      ),
    )
    renderAdmin('/audit')
    await userEvent.click(await screen.findByRole('button', { name: 'Verify integrity' }))
    expect(await screen.findByText(/first entry that does not fit is #55/)).toBeInTheDocument()
  })

  it('disables verification with a hint for people without settings.write', async () => {
    renderAdmin('/audit', operatorMe)
    const button = await screen.findByRole('button', { name: 'Verify integrity' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', 'Requires permission settings.write')
  })
})

describe('NodeHistory', () => {
  function mount(id: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={client}>
        <NodeHistory nodeId={id} />
      </QueryClientProvider>,
    )
  }

  it('lists the audit records of one node', async () => {
    mount(nodeId)
    expect(await screen.findByText('node.updated')).toBeInTheDocument()
    expect(screen.getByText('node.created')).toBeInTheDocument()
    expect(screen.queryByText('user.invited')).not.toBeInTheDocument()
  })

  it('says when nothing was recorded', async () => {
    mount('none')
    expect(await screen.findByText('No changes recorded for this item yet.')).toBeInTheDocument()
  })

  it('shows an error with Retry', async () => {
    server.use(http.get('/api/v1/nodes/:id/history', () => problemResponse(500, 'internal_error')))
    mount(nodeId)
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  it('is mounted on /audit/node/:id', async () => {
    renderAdmin(`/audit/node/${nodeId}`)
    expect(await screen.findByRole('heading', { name: 'History' })).toBeInTheDocument()
    expect(await screen.findByText('node.updated')).toBeInTheDocument()
  })
})
