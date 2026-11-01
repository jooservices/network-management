import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import { FakeWebSocket } from '@/mocks/fakeWebSocket'
import { RealtimeClient } from './RealtimeClient'
import type { ConnectionState, RealtimeHandler } from './protocol'

const defaultClient = new RealtimeClient(
  import.meta.env.DEV && import.meta.env.VITE_USE_MSW === 'true'
    ? { createSocket: () => new FakeWebSocket(), random: () => 0.5 }
    : {},
)
const RealtimeContext = createContext(defaultClient)
type QueryKeyReference = { queryKey: QueryKey; count: number }
const registeredKeys = new WeakMap<object, Map<string, Map<string, QueryKeyReference>>>()

export function registerQueryInvalidation(
  queryClient: object,
  topic: string,
  queryKey: QueryKey,
): () => void {
  let topics = registeredKeys.get(queryClient)
  if (!topics) {
    topics = new Map()
    registeredKeys.set(queryClient, topics)
  }
  const serialized = JSON.stringify(queryKey)
  const keys = topics.get(topic) ?? new Map<string, QueryKeyReference>()
  const existing = keys.get(serialized)
  if (existing) {
    existing.count += 1
  } else {
    keys.set(serialized, { queryKey, count: 1 })
  }
  topics.set(topic, keys)
  let active = true
  return () => {
    if (!active) {
      return
    }
    active = false
    const currentKeys = topics?.get(topic)
    const current = currentKeys?.get(serialized)
    if (current && current.count > 1) {
      current.count -= 1
    } else {
      currentKeys?.delete(serialized)
    }
    if (currentKeys && currentKeys.size > 0) {
      topics?.set(topic, currentKeys)
    } else {
      topics?.delete(topic)
    }
  }
}

export async function invalidateQueriesForTopic(
  queryClient: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<unknown> },
  topic: string,
): Promise<void> {
  await invalidateQueriesForTopics(queryClient, [topic])
}

export async function invalidateQueriesForTopics(
  queryClient: { invalidateQueries: (filters: { queryKey: QueryKey }) => Promise<unknown> },
  eventTopics: string[],
): Promise<void> {
  const topics = registeredKeys.get(queryClient as object)
  if (!topics) {
    return
  }
  const keys = new Map<string, QueryKey>()
  for (const topic of eventTopics) {
    for (const [pattern, registered] of topics) {
      if (pattern === topic || (pattern.endsWith('.*') && topic.startsWith(pattern.slice(0, -1)))) {
        for (const [serialized, entry] of registered) {
          keys.set(serialized, entry.queryKey)
        }
      }
    }
  }
  await Promise.all(
    [...keys.values()].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  )
}

export function RealtimeProvider({
  children,
  client = defaultClient,
}: {
  children: ReactNode
  client?: RealtimeClient
}) {
  const queryClient = useQueryClient()

  useEffect(() => {
    client.start()
    const offReconnect = client.onReconnect((topics) => {
      void invalidateQueriesForTopics(queryClient, topics)
    })
    const offGap = client.onSequenceGap((topic) => {
      void invalidateQueriesForTopic(queryClient, topic)
    })
    return () => {
      offReconnect()
      offGap()
      client.stop()
    }
  }, [client, queryClient])

  return <RealtimeContext.Provider value={client}>{children}</RealtimeContext.Provider>
}

export function useTopic<T = unknown>(topic: string, handler: RealtimeHandler<T>): void {
  const client = useContext(RealtimeContext)
  const handlerRef = useRef(handler)
  useEffect(() => {
    handlerRef.current = handler
  }, [handler])
  useEffect(() => client.subscribe<T>(topic, (event) => handlerRef.current(event)), [client, topic])
}

export function useRealtimeState(): ConnectionState {
  const client = useContext(RealtimeContext)
  return useSyncExternalStore(client.subscribeState, client.getState, client.getState)
}

export function useRealtimeClient(): RealtimeClient {
  return useContext(RealtimeContext)
}
