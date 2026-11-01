import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { beforeEach, describe, expect, it } from 'vitest'
import { viewerMe } from '@/mocks/personas'
import { server } from '@/mocks/server'
import { problemResponse, renderAdmin } from '@/test/renderAdmin'
import { resetCatalogMock } from './mocks'

beforeEach(() => {
  resetCatalogMock()
})

describe('Catalog page', () => {
  it('lists models with source badges and filters by search text kept in the URL', async () => {
    renderAdmin('/catalog')
    expect(await screen.findByRole('button', { name: 'Vigor 3912S' })).toBeInTheDocument()
    expect(screen.getAllByText('Needs review').length).toBeGreaterThan(0)
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search the catalog' }), 'zzz')
    expect(await screen.findByText('No catalog entries match "zzz"')).toBeInTheDocument()
    expect(window.location.search).toBe('?q=zzz')
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(await screen.findByRole('button', { name: 'Vigor 3912S' })).toBeInTheDocument()
  })

  it('shows "Nothing to review." when the review filter is empty', async () => {
    server.use(
      http.get('/api/v1/catalog/models', () =>
        HttpResponse.json({ items: [], total: 0, next_cursor: '' }),
      ),
    )
    renderAdmin('/catalog?review=1')
    expect(await screen.findByText('Nothing to review.')).toBeInTheDocument()
  })

  it('opens the model detail panel with specs, identifiers and the Used-by link', async () => {
    renderAdmin('/catalog')
    await userEvent.click(await screen.findByRole('button', { name: 'Vigor 3912S' }))
    const panel = await screen.findByRole('complementary', { name: 'Details of Vigor 3912S' })
    expect(within(panel).getByText('Pack entry, read-only')).toBeInTheDocument()
    expect(within(panel).getByText('1.3.6.1.4.1.7367')).toBeInTheDocument()
    expect(within(panel).getByText('4 × 1G RJ45')).toBeInTheDocument()
    expect(within(panel).getByRole('link', { name: 'Show these devices' })).toHaveAttribute(
      'href',
      '/inventory?q=Vigor%203912S',
    )
  })

  it('shows counts on the Vendors tab', async () => {
    renderAdmin('/catalog?tab=vendors')
    expect(await screen.findByText('1 series · 1 models')).toBeInTheDocument()
  })

  it('pack rows are read-only; local rows can be retired after confirmation', async () => {
    renderAdmin('/catalog')
    await screen.findByRole('button', { name: 'Acme X1' })
    expect(screen.queryByRole('button', { name: 'Retire Vigor 3912S' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retire Acme X1' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Retire' }),
    )
    expect(await screen.findByText('Retired Acme X1.')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Acme X1' })).not.toBeInTheDocument(),
    )
  })

  it('adds a local entry: validates, previews the slug, maps a duplicate to plain words', async () => {
    renderAdmin('/catalog?tab=vendors')
    await userEvent.click(await screen.findByRole('button', { name: 'Add local entry' }))
    const dialog = await screen.findByRole('dialog', { name: 'Add local vendor' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add entry' }))
    expect(within(dialog).getByText('Enter a name of up to 120 characters.')).toBeInTheDocument()
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Acme')
    expect(within(dialog).getByTestId('slug-preview')).toHaveTextContent('local/acme')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add entry' }))
    expect(
      await within(dialog).findByText('An entry with this name already exists here.'),
    ).toBeInTheDocument()
    await userEvent.clear(within(dialog).getByLabelText('Name'))
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Globex')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add entry' }))
    expect(await screen.findByText('Added local vendor Globex.')).toBeInTheDocument()
  })

  it('disables adding and retiring for a Viewer with the permission hint', async () => {
    renderAdmin('/catalog', viewerMe)
    await screen.findByRole('button', { name: 'Acme X1' })
    expect(screen.getByRole('button', { name: 'Add local entry' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Retire Acme X1' })).toBeDisabled()
    expect(screen.getAllByText('Requires permission catalog.write').length).toBeGreaterThan(0)
  })

  it('shows a plain error with Retry', async () => {
    server.use(http.get('/api/v1/catalog/models', () => problemResponse(500, 'internal_error')))
    renderAdmin('/catalog')
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on the server')
    server.resetHandlers()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('button', { name: 'Vigor 3912S' })).toBeInTheDocument()
  })

  it('Pack tab shows the loaded pack version and counts', async () => {
    renderAdmin('/catalog?tab=pack')
    expect(await screen.findByTestId('pack-version')).toHaveTextContent('2026.11.1')
    expect(screen.getByTestId('pack-count-models')).toHaveTextContent('12')
    expect(screen.getByTestId('local-count-vendors')).toHaveTextContent('1')
  })
})
