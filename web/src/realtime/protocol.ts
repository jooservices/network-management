export type RealtimeClientMessage = {
  type: 'subscribe' | 'unsubscribe' | 'ping'
  id: string
  topics: string[]
}

export type RealtimeEvent<T = unknown> = {
  type: 'event'
  topic: string
  seq: number
  at: string
  data: T
}

export type RealtimeServerMessage =
  | { type: 'ack'; id?: string }
  | { type: 'error'; id?: string; topic?: string; topics?: string[]; code?: string; error?: string }
  | RealtimeEvent
  | { type: 'pong'; id?: string }

export type ConnectionState = {
  status: 'live' | 'reconnecting' | 'offline'
  retryInSeconds: number | null
}

export type RealtimeHandler<T = unknown> = (event: RealtimeEvent<T>) => void
