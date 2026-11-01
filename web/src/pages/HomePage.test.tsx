import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import type { BackendVersion } from '@/api/version'
import { HomePage } from './HomePage'

vi.mock('@/api/version', () => ({
  fetchBackendVersion: vi.fn(),
}))

const { fetchBackendVersion } = await import('@/api/version')
const fetchVersion = vi.mocked(fetchBackendVersion)

const sample: BackendVersion = {
  version: '1.4.0',
  commit: 'abc123',
  built: '2026-01-01T00:00:00Z',
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
    },
  })

  return render(
    <QueryClientProvider client={client}>
      <HomePage />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  fetchVersion.mockReset()
})

it('shows a loading skeleton, the backend version, and a retryable error', async () => {
  const user = userEvent.setup()

  fetchVersion.mockReturnValue(new Promise(() => {}))
  const pending = renderPage()
  expect(screen.getByRole('status', { name: 'Loading version' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(screen.queryByText('Could not reach the server.')).not.toBeInTheDocument()
  pending.unmount()

  fetchVersion.mockResolvedValue(sample)
  const success = renderPage()
  expect(await screen.findByText('1.4.0')).toBeInTheDocument()
  expect(screen.getByText('abc123')).toBeInTheDocument()
  expect(screen.getByText('2026-01-01T00:00:00Z')).toBeInTheDocument()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByText('Could not reach the server.')).not.toBeInTheDocument()
  success.unmount()

  fetchVersion.mockRejectedValue(new Error('offline'))
  renderPage()
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server.')
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()

  fetchVersion.mockResolvedValue(sample)
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('1.4.0')).toBeInTheDocument()
  expect(screen.queryByText('Could not reach the server.')).not.toBeInTheDocument()
})
