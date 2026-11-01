import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it } from 'vitest'
import { RealtimeProvider } from '@/realtime/RealtimeProvider'
import { RealtimeClient } from '@/realtime/RealtimeClient'
import { FakeWebSocket } from '@/mocks/fakeWebSocket'
import { graphKey, type TopoGraph } from './api'
import { FLUSH_MS, useLiveStatus } from './live'
import { makeFixtureGraph } from './model'

function Probe(): ReactNode {
  useLiveStatus()
  return null
}

it('turns status.node events into one patch of the cached graph', async () => {
  const sockets: FakeWebSocket[] = []
  const client = new RealtimeClient({
    createSocket: () => {
      const socket = new FakeWebSocket()
      sockets.push(socket)
      return socket
    },
    random: () => 0.5,
  })
  const queryClient = new QueryClient()
  const graph = makeFixtureGraph(5)
  queryClient.setQueryData<TopoGraph>(graphKey('zone', false), graph)
  render(
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider client={client}>
        <Probe />
      </RealtimeProvider>
    </QueryClientProvider>,
  )
  await act(async () => {
    await Promise.resolve()
  })
  const target = graph.nodes[2]?.id ?? ''
  const socket = sockets[0]
  expect(socket).toBeDefined()
  await act(async () => {
    socket?.onmessage?.({
      data: JSON.stringify({
        type: 'event',
        topic: `status.node.${target}`,
        seq: 1,
        at: '2026-11-01T10:00:00Z',
        data: { node_id: target, status: 'offline' },
      }),
    } as MessageEvent<unknown>)
    await new Promise((resolve) => setTimeout(resolve, FLUSH_MS + 80))
  })
  const next = queryClient.getQueryData<TopoGraph>(graphKey('zone', false))
  expect(next?.nodes[2]?.status).toBe('offline')
  expect(next?.nodes[1]).toBe(graph.nodes[1])
})
