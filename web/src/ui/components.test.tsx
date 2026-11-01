import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import { StatusBadge, statusNames } from '@/ui/display/StatusBadge'
import { Dialog } from '@/ui/overlay/Dialog'
import { Tabs } from '@/ui/overlay/Tabs'
import { ErrorState } from '@/ui/state/ErrorState'
import { EmptyState } from '@/ui/state/EmptyState'
import { DataTable, type Column } from '@/ui/table/DataTable'

type Row = { id: string; name: string; ports: number }
const rows: Row[] = [
  { id: 'a', name: 'sim-ds925', ports: 4 },
  { id: 'b', name: 'sim-esxi-01', ports: 2 },
  { id: 'c', name: 'sim-ups', ports: 1 },
]
const columns: Column<Row>[] = [
  { id: 'name', header: 'Name', cell: (r) => r.name, sortValue: (r) => r.name },
  { id: 'ports', header: 'Ports', cell: (r) => r.ports, sortValue: (r) => r.ports },
]

function Table(props: Partial<Parameters<typeof DataTable<Row>>[0]>) {
  const [client] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  )
  return (
    <QueryClientProvider client={client}>
      <DataTable<Row>
        tableId="test"
        caption="Devices"
        columns={columns}
        rows={rows}
        getRowId={(r) => r.id}
        rowLabel={(r) => r.name}
        persistColumns={false}
        virtualize={false}
        {...props}
      />
    </QueryClientProvider>
  )
}

it('never shows a status by colour alone: every state has text', () => {
  const { container } = render(
    <div>
      {statusNames.map((s) => (
        <StatusBadge key={s} status={s} />
      ))}
      <StatusBadge status="offline" flags={['flapping', 'unreachable']} />
    </div>,
  )
  const badges = container.querySelectorAll('[data-status]')
  expect(badges).toHaveLength(statusNames.length + 1)
  badges.forEach((b) => expect((b.textContent ?? '').trim().length).toBeGreaterThan(2))
  expect(badges[statusNames.length]?.textContent?.toLowerCase()).toContain('flapping')
})

it('sorts by a column and selects rows with named checkboxes', async () => {
  const user = userEvent.setup()
  const onSelected = vi.fn()
  render(<Table onSelectedChange={onSelected} />)
  const body = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent ?? '')
  expect(body()[0]).toContain('sim-ds925')
  await user.click(screen.getByRole('button', { name: /ports/i }))
  expect(body()[0]).toContain('sim-ups') // ascending by ports
  await user.click(screen.getByRole('checkbox', { name: 'Select sim-esxi-01' }))
  expect(onSelected).toHaveBeenLastCalledWith(new Set(['b']))
})

it('shows the empty, loading and error states with a working retry', async () => {
  const user = userEvent.setup()
  const retry = vi.fn()
  const { rerender } = render(<Table rows={[]} state="empty" />)
  expect(screen.getByText('No devices yet')).toBeVisible()
  rerender(<Table rows={[]} state="error" error={new Error('boom')} onRetry={retry} />)
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(retry).toHaveBeenCalledTimes(1)
  rerender(<Table rows={[]} state="loading" />)
  expect(screen.getByRole('status')).toBeInTheDocument()
})

it('the dialog traps focus, names itself and closes on Escape', async () => {
  const user = userEvent.setup()
  function Harness() {
    const [open, setOpen] = useState(false)
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open
        </button>
        <Dialog
          open={open}
          title="Rename device"
          onClose={() => setOpen(false)}
          footer={<button type="button">Save</button>}
        >
          <input aria-label="Name" data-dialog-autofocus />
        </Dialog>
      </>
    )
  }
  render(<Harness />)
  await user.click(screen.getByRole('button', { name: 'Open' }))
  const dialog = screen.getByRole('dialog', { name: 'Rename device' })
  expect(dialog).toBeVisible()
  expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus()
  for (let i = 0; i < 6; i++) {
    await user.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)
  }
  await user.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus()
})

it('tabs follow the arrow keys and expose tab panels', async () => {
  const user = userEvent.setup()
  function Harness() {
    const [v, setV] = useState('one')
    return (
      <Tabs
        label="Sections"
        tabs={[
          { id: 'one', label: 'One' },
          { id: 'two', label: 'Two' },
        ]}
        value={v}
        onChange={setV}
      >
        <p>panel {v}</p>
      </Tabs>
    )
  }
  render(<Harness />)
  const list = screen.getByRole('tablist', { name: 'Sections' })
  await user.click(within(list).getByRole('tab', { name: 'One' }))
  await user.keyboard('{ArrowRight}')
  expect(within(list).getByRole('tab', { name: 'Two' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tabpanel')).toHaveTextContent('panel two')
})

it('error and empty states show their text and actions', async () => {
  const user = userEvent.setup()
  const retry = vi.fn()
  render(
    <>
      <ErrorState error={new Error('x')} onRetry={retry} />
      <EmptyState title="Nothing" text="Add one" action={<button type="button">Add</button>} />
    </>,
  )
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(retry).toHaveBeenCalled()
  expect(screen.getByText('Nothing')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Add' })).toBeVisible()
})
