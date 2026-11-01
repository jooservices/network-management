import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { inventorySamples } from './fixtures'
import { NodeEditorDialog } from './NodeEditorDialog'
import { resetInventoryMocks } from './mocks'

function renderEditor(onEditedFields = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const node = inventorySamples[0]
  if (!node) throw new Error('Sample node is missing')
  render(
    <QueryClientProvider client={client}>
      <NodeEditorDialog
        open
        node={node}
        etag={'"sample-1-v1"'}
        proposal={{ name: 'sim-proposed-router', customFields: { firmware: '4.4.3' } }}
        onClose={() => {}}
        onEditedFields={onEditedFields}
      />
    </QueryClientProvider>,
  )
  return onEditedFields
}

beforeEach(() => resetInventoryMocks())

it('prefills and marks proposal fields and reports user edits', async () => {
  const user = userEvent.setup()
  const onEditedFields = renderEditor()

  const name = screen.getByRole('textbox', { name: /Name/ })
  expect(name).toHaveValue('sim-proposed-router')
  expect(await screen.findByRole('textbox', { name: /Firmware/ })).toHaveValue('4.4.3')
  expect(screen.getAllByText('Suggested by discovery')).toHaveLength(2)

  await user.clear(name)
  await user.type(name, 'sim-router-edited')
  expect(onEditedFields).toHaveBeenLastCalledWith(expect.arrayContaining(['name']))
})

it('shows per-field lock controls and field provenance while editing', async () => {
  renderEditor()

  const firmwareLock = await screen.findByRole('switch', { name: 'Lock Firmware' })
  expect(firmwareLock).toBeChecked()
  expect(screen.getAllByText('Found by discovery').length).toBeGreaterThan(0)
  await userEvent.setup().click(firmwareLock)
  expect(firmwareLock).not.toBeChecked()
})
