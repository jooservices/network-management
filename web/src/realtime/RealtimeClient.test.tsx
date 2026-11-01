import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RealtimeClient } from './RealtimeClient'
import { ConnectionIndicator } from './ConnectionIndicator'
import {
  invalidateQueriesForTopic,
  invalidateQueriesForTopics,
  RealtimeProvider,
  registerQueryInvalidation,
  useRealtimeState,
  useTopic,
} from './RealtimeProvider'
import type { RealtimeEvent } from './protocol'

class FakeWebSocket {
  readyState: 0 | 1 | 2 | 3 = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  readonly sent: string[] = []

  send(message: string) {
    this.sent.push(message)
  }

  open() {
    this.readyState = 1
    this.onopen?.(new Event('open'))
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<unknown>)
  }

  close() {
    this.readyState = 3
    this.onclose?.({ code: 1000 } as CloseEvent)
  }
}

function messages(socket: FakeWebSocket) {
  return socket.sent.map((message) => {
    const parsed = JSON.parse(message) as { type: string; topics: string[] }
    return { type: parsed.type, topics: parsed.topics }
  })
}

function Status({ onEvent }: { onEvent: (event: RealtimeEvent) => void }) {
  const state = useRealtimeState()
  useTopic('status.summary', onEvent)
  return (
    <>
      <span>{state.status}</span>
      <ConnectionIndicator />
    </>
  )
}

function makeHarness(onEvent: (event: RealtimeEvent) => void) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const sockets: FakeWebSocket[] = []
  const client = new RealtimeClient({
    url: 'ws://localhost/api/v1/ws',
    random: () => 0.5,
    createSocket: () => {
      const socket = new FakeWebSocket()
      sockets.push(socket)
      return socket
    },
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider client={client}>
        <Status onEvent={onEvent} />
      </RealtimeProvider>
    </QueryClientProvider>,
  )
  return { client, queryClient, sockets, ...view }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('shares one subscription between hooks and unsubscribes after the final consumer leaves', () => {
  const onEvent = vi.fn()
  const queryClient = new QueryClient()
  const sockets: FakeWebSocket[] = []
  const client = new RealtimeClient({
    url: 'ws://localhost/api/v1/ws',
    createSocket: () => {
      const socket = new FakeWebSocket()
      sockets.push(socket)
      return socket
    },
  })
  function Twin() {
    useTopic('status.summary', onEvent)
    useTopic('status.summary', onEvent)
    return null
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider client={client}>
        <Twin />
      </RealtimeProvider>
    </QueryClientProvider>,
  )
  act(() => sockets[0]?.open())
  expect(messages(sockets[0]!)).toEqual([{ type: 'subscribe', topics: ['status.summary'] }])

  view.rerender(
    <QueryClientProvider client={queryClient}>
      <RealtimeProvider client={client}>{null}</RealtimeProvider>
    </QueryClientProvider>,
  )
  expect(messages(sockets[0]!).map((message) => message.type)).toEqual(['subscribe', 'unsubscribe'])
})

it('reconnects with exponential delay, re-subscribes and delivers events after a sequence gap', async () => {
  const onEvent = vi.fn()
  const { client, queryClient, sockets, getByText } = makeHarness(onEvent)
  registerQueryInvalidation(queryClient, 'status.summary', ['dashboard', 'summary'])
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const gaps: string[] = []
  client.onSequenceGap((topic) => gaps.push(topic))

  act(() => sockets[0]?.open())
  expect(getByText('live')).toBeInTheDocument()
  const indicator = screen.getByRole('status', { name: 'Live' })
  act(() => indicator.focus())
  expect(screen.getByRole('tooltip')).toHaveTextContent('Live updates are connected.')
  act(() =>
    sockets[0]?.receive({ type: 'event', topic: 'status.summary', seq: 4, at: 'now', data: {} }),
  )
  act(() =>
    sockets[0]?.receive({ type: 'event', topic: 'status.summary', seq: 6, at: 'now', data: {} }),
  )
  expect(onEvent).toHaveBeenCalledTimes(2)
  expect(gaps).toEqual(['status.summary'])
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard', 'summary'] })

  act(() => sockets[0]?.close())
  expect(getByText('reconnecting')).toBeInTheDocument()
  expect(screen.getByRole('status', { name: /Reconnecting/ })).toBeInTheDocument()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  expect(sockets).toHaveLength(2)
  act(() => sockets[1]?.open())
  expect(messages(sockets[1]!)).toEqual([{ type: 'subscribe', topics: ['status.summary'] }])
  expect(getByText('live')).toBeInTheDocument()
  expect(invalidate).toHaveBeenCalledTimes(2)
})

it('uses exponential reconnect delays with jitter and caps retries at thirty seconds', async () => {
  const sockets: FakeWebSocket[] = []
  const client = new RealtimeClient({
    url: 'ws://localhost/api/v1/ws',
    random: () => 1,
    createSocket: () => {
      const socket = new FakeWebSocket()
      sockets.push(socket)
      return socket
    },
  })
  const retryDelays = [1200, 2400, 4800, 9600, 19_200, 30_000, 30_000]
  client.start()

  for (const delay of retryDelays) {
    const previousCount = sockets.length
    sockets.at(-1)?.close()
    await vi.advanceTimersByTimeAsync(delay - 1)
    expect(sockets).toHaveLength(previousCount)
    await vi.advanceTimersByTimeAsync(1)
    expect(sockets).toHaveLength(previousCount + 1)
  }

  client.stop()
})

it('marks the socket offline after sixty seconds without a connection', async () => {
  const { client, sockets, getByText } = makeHarness(vi.fn())
  act(() => sockets[0]?.open())
  act(() => sockets[0]?.close())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000)
  })
  expect(client.getState().status).toBe('offline')
  expect(getByText('offline')).toBeInTheDocument()
  expect(
    screen.getByRole('status', { name: 'Offline - data may be out of date' }),
  ).toBeInTheDocument()
})

it('does not resubscribe a topic after the server forbids it', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { sockets } = makeHarness(vi.fn())
  act(() => sockets[0]?.open())
  const subscription = messages(sockets[0]!).find((message) => message.type === 'subscribe')
  act(() =>
    sockets[0]?.receive({
      type: 'error',
      id: '1',
      code: 'forbidden',
    }),
  )
  act(() => sockets[0]?.close())
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  act(() => sockets[1]?.open())

  expect(subscription?.topics).toEqual(['status.summary'])
  expect(messages(sockets[1]!).some((message) => message.type === 'subscribe')).toBe(false)
  expect(warning).toHaveBeenCalledTimes(1)
  warning.mockRestore()
})

it('invalidates query keys registered for the event topic and its wildcard', async () => {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  const unregister = registerQueryInvalidation(queryClient, 'status.node.*', [
    'dashboard',
    'summary',
  ])

  await invalidateQueriesForTopic(queryClient, 'status.node.node-1')
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ['dashboard', 'summary'] })
  unregister()
  invalidate.mockClear()
  await invalidateQueriesForTopic(queryClient, 'status.node.node-1')
  expect(invalidate).not.toHaveBeenCalled()
})

it('keeps shared invalidation registrations until the final owner releases them', async () => {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  const first = registerQueryInvalidation(queryClient, 'status.summary', ['dashboard', 'summary'])
  const second = registerQueryInvalidation(queryClient, 'status.summary', ['dashboard', 'summary'])

  first()
  first()
  await invalidateQueriesForTopic(queryClient, 'status.summary')
  expect(invalidate).toHaveBeenCalledTimes(1)

  second()
  invalidate.mockClear()
  await invalidateQueriesForTopics(queryClient, ['status.summary', 'status.node.node-1'])
  expect(invalidate).not.toHaveBeenCalled()
})

it('deduplicates query keys registered for multiple topics', async () => {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  registerQueryInvalidation(queryClient, 'status.summary', ['dashboard', 'summary'])
  registerQueryInvalidation(queryClient, 'status.node.*', ['dashboard', 'summary'])

  await invalidateQueriesForTopics(queryClient, ['status.summary', 'status.node.node-1'])
  expect(invalidate).toHaveBeenCalledTimes(1)
})

it('works with the real browser timers (they must not be called detached from window)', () => {
  vi.useFakeTimers()
  try {
    const socket = new FakeWebSocket()
    const client = new RealtimeClient({ createSocket: () => socket as never })
    client.start()
    expect(() => socket.open()).not.toThrow() // opening starts the ping interval with the default timers
    vi.advanceTimersByTime(31_000)
    expect(messages(socket).some((m) => m.type === 'ping')).toBe(true)
    client.stop()
  } finally {
    vi.useRealTimers()
  }
})
