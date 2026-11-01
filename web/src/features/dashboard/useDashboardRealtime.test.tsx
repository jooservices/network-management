import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ownerDashboardSummary } from '@/mocks/dashboard'
import { dashboardSummaryKey } from './api'
import { useDashboardRealtime } from './useDashboardRealtime'
import { RealtimeClient } from '@/realtime/RealtimeClient'
import { RealtimeProvider } from '@/realtime/RealtimeProvider'

class TestSocket {
  readyState: 0 | 1 | 2 | 3 = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  readonly sent: string[] = []

  send(message: string): void {
    this.sent.push(message)
  }

  open(): void {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<unknown>)
  }

  close(): void {
    this.readyState = 3
    this.onclose?.({ code: 1000 } as CloseEvent)
  }
}

function DashboardSummaryObserver() {
  useDashboardRealtime()
  const { data } = useQuery({
    queryKey: dashboardSummaryKey,
    queryFn: async () => ownerDashboardSummary,
    initialData: ownerDashboardSummary,
    enabled: false,
  })
  return (
    <>
      <span>{data.counts.offline}</span>
      <span>{data.tab_title}</span>
    </>
  )
}

it('patches the observed dashboard query when a status.summary event arrives', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const sockets: TestSocket[] = []
  const client = new RealtimeClient({
    url: 'ws://localhost/api/v1/ws',
    createSocket: () => {
      const socket = new TestSocket()
      sockets.push(socket)
      return socket
    },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider client={client}>
        <DashboardSummaryObserver />
      </RealtimeProvider>
    </QueryClientProvider>,
  )

  await waitFor(() => expect(sockets).toHaveLength(1))
  act(() => sockets[0]?.open())
  expect(sockets[0]?.sent.map((message) => JSON.parse(message).type)).toEqual(
    expect.arrayContaining(['subscribe']),
  )
  act(() =>
    sockets[0]?.receive({
      type: 'event',
      topic: 'status.summary',
      seq: 1,
      at: '2026-11-02T00:00:00Z',
      data: { counts: { online: 16, offline: 2, powered_off: 1 } },
    }),
  )

  await waitFor(() => expect(screen.getByText('2')).toBeVisible())
  expect(screen.getByText('(1) Dashboard')).toBeVisible()
})
