import type {
  ConnectionState,
  RealtimeClientMessage,
  RealtimeEvent,
  RealtimeHandler,
} from './protocol'

type SocketLike = Pick<WebSocket, 'readyState' | 'send' | 'close'> & {
  onopen: ((event: Event) => void) | null
  onmessage: ((event: MessageEvent<unknown>) => void) | null
  onclose: ((event: CloseEvent) => void) | null
  onerror: ((event: Event) => void) | null
}

export type RealtimeClientOptions = {
  url?: string
  createSocket?: (url: string) => SocketLike
  random?: () => number
  now?: () => number
  setTimeoutFn?: typeof setTimeout
  clearTimeoutFn?: typeof clearTimeout
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
}

const OPEN = 1
const CLOSING = 2

export function realtimeUrl(): string {
  const url = new URL('/api/v1/ws', window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isTopicMatch(subscription: string, eventTopic: string): boolean {
  if (subscription === eventTopic) {
    return true
  }
  if (subscription.endsWith('.*')) {
    return eventTopic.startsWith(subscription.slice(0, -1))
  }
  return false
}

export class RealtimeClient {
  private readonly url: string
  private readonly createSocket: (url: string) => SocketLike
  private readonly random: () => number
  private readonly now: () => number
  private readonly scheduleTimeout: typeof setTimeout
  private readonly cancelTimeout: typeof clearTimeout
  private readonly scheduleInterval: typeof setInterval
  private readonly cancelInterval: typeof clearInterval
  private readonly handlers = new Map<string, Set<RealtimeHandler>>()
  private readonly blockedTopics = new Set<string>()
  private readonly requestTopics = new Map<string, string[]>()
  private readonly lastSequences = new Map<string, number>()
  private readonly stateListeners = new Set<() => void>()
  private readonly reconnectListeners = new Set<(topics: string[]) => void>()
  private readonly gapListeners = new Set<(topic: string) => void>()
  private connectionState: ConnectionState = { status: 'reconnecting', retryInSeconds: 1 }
  private socket: SocketLike | null = null
  private started = false
  private stopped = false
  private hasConnected = false
  private reconnectAttempt = 0
  private messageId = 0
  private disconnectedAt: number | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private countdownTimer: ReturnType<typeof setInterval> | null = null
  private offlineTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private retryAt = 0

  constructor(options: RealtimeClientOptions = {}) {
    this.url = options.url ?? realtimeUrl()
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url))
    this.random = options.random ?? Math.random
    this.now = options.now ?? Date.now
    this.scheduleTimeout =
      options.setTimeoutFn ??
      ((...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args))
    this.cancelTimeout =
      options.clearTimeoutFn ??
      ((...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args))
    this.scheduleInterval =
      options.setIntervalFn ??
      ((...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args))
    this.cancelInterval =
      options.clearIntervalFn ??
      ((...args: Parameters<typeof clearInterval>) => globalThis.clearInterval(...args))
  }

  getState = (): ConnectionState => this.connectionState

  subscribeState = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener)
    return () => this.stateListeners.delete(listener)
  }

  onReconnect(listener: (topics: string[]) => void): () => void {
    this.reconnectListeners.add(listener)
    return () => this.reconnectListeners.delete(listener)
  }

  onSequenceGap(listener: (topic: string) => void): () => void {
    this.gapListeners.add(listener)
    return () => this.gapListeners.delete(listener)
  }

  getActiveTopics(): string[] {
    return [...this.handlers.entries()]
      .filter(([topic, handlers]) => handlers.size > 0 && !this.blockedTopics.has(topic))
      .map(([topic]) => topic)
  }

  start(): void {
    this.started = true
    this.stopped = false
    this.connect()
  }

  stop(): void {
    this.started = false
    this.stopped = true
    this.clearTimers()
    this.socket?.close()
    this.socket = null
    this.setState({ status: 'offline', retryInSeconds: null })
  }

  subscribe<T>(topic: string, handler: RealtimeHandler<T>): () => void {
    let topicHandlers = this.handlers.get(topic)
    if (!topicHandlers) {
      topicHandlers = new Set()
      this.handlers.set(topic, topicHandlers)
    }
    const wasEmpty = topicHandlers.size === 0
    topicHandlers.add(handler as RealtimeHandler)

    if (wasEmpty && !this.blockedTopics.has(topic)) {
      if (this.socket?.readyState === OPEN) {
        this.sendTopics('subscribe', [topic])
      } else {
        this.connect()
      }
    }

    return () => {
      const current = this.handlers.get(topic)
      if (!current) {
        return
      }
      current.delete(handler as RealtimeHandler)
      if (current.size === 0) {
        this.handlers.delete(topic)
        this.blockedTopics.delete(topic)
        if (this.socket?.readyState === OPEN) {
          this.sendTopics('unsubscribe', [topic])
        }
      }
    }
  }

  private setState(next: ConnectionState): void {
    if (
      this.connectionState.status === next.status &&
      this.connectionState.retryInSeconds === next.retryInSeconds
    ) {
      return
    }
    this.connectionState = next
    this.stateListeners.forEach((listener) => listener())
  }

  private shouldConnect(): boolean {
    return !this.stopped && (this.started || this.getActiveTopics().length > 0)
  }

  private connect(): void {
    if (!this.shouldConnect() || (this.socket && this.socket.readyState < CLOSING)) {
      return
    }
    this.clearRetryTimers()
    this.setState({ status: 'reconnecting', retryInSeconds: 1 })
    try {
      this.socket = this.createSocket(this.url)
    } catch {
      this.disconnectedAt ??= this.now()
      this.scheduleReconnect()
      return
    }

    const socket = this.socket
    socket.onopen = () => {
      if (this.socket !== socket) {
        return
      }
      const reconnected = this.hasConnected
      this.hasConnected = true
      this.reconnectAttempt = 0
      this.disconnectedAt = null
      if (this.offlineTimer) {
        this.cancelTimeout(this.offlineTimer)
        this.offlineTimer = null
      }
      this.setState({ status: 'live', retryInSeconds: null })
      this.startPing()
      const topics = this.getActiveTopics()
      if (topics.length > 0) {
        this.sendTopics('subscribe', topics)
      }
      if (reconnected) {
        this.reconnectListeners.forEach((listener) => listener(topics))
      }
    }
    socket.onmessage = (event) => {
      if (this.socket === socket) {
        this.handleMessage(event.data)
      }
    }
    socket.onerror = () => {
      // The close event owns reconnection, which keeps the socket lifecycle single-threaded.
    }
    socket.onclose = () => {
      if (this.socket !== socket) {
        return
      }
      this.socket = null
      this.stopPing()
      if (!this.shouldConnect()) {
        return
      }
      this.disconnectedAt ??= this.now()
      this.scheduleReconnect()
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldConnect() || this.retryTimer) {
      return
    }
    const base = Math.min(1000 * 2 ** this.reconnectAttempt, 30_000)
    this.reconnectAttempt += 1
    const jittered = Math.round(base * (0.8 + this.random() * 0.4))
    const wait = Math.min(30_000, jittered)
    this.retryAt = this.now() + wait
    this.refreshRetryState()
    this.countdownTimer = this.scheduleInterval(() => this.refreshRetryState(), 250)
    if (this.disconnectedAt !== null && !this.offlineTimer) {
      const remainingUntilOffline = Math.max(0, 60_000 - (this.now() - this.disconnectedAt))
      this.offlineTimer = this.scheduleTimeout(
        () => this.refreshRetryState(),
        remainingUntilOffline,
      )
    }
    this.retryTimer = this.scheduleTimeout(() => {
      this.retryTimer = null
      this.cancelInterval(this.countdownTimer!)
      this.countdownTimer = null
      this.connect()
    }, wait)
  }

  private refreshRetryState(): void {
    if (this.disconnectedAt !== null && this.now() - this.disconnectedAt >= 60_000) {
      this.setState({ status: 'offline', retryInSeconds: null })
      return
    }
    this.setState({
      status: 'reconnecting',
      retryInSeconds: Math.max(1, Math.ceil((this.retryAt - this.now()) / 1000)),
    })
  }

  private sendTopics(type: 'subscribe' | 'unsubscribe', topics: string[]): void {
    const id = String(++this.messageId)
    this.requestTopics.set(id, topics)
    this.send({ type, id, topics })
  }

  private send(message: RealtimeClientMessage): void {
    if (this.socket?.readyState === OPEN) {
      this.socket.send(JSON.stringify(message))
    }
  }

  private handleMessage(raw: unknown): void {
    let message: unknown
    try {
      message = typeof raw === 'string' ? JSON.parse(raw) : raw
    } catch {
      return
    }
    if (!isRecord(message) || typeof message.type !== 'string') {
      return
    }
    if (message.type === 'ack' && typeof message.id === 'string') {
      this.requestTopics.delete(message.id)
      return
    }
    if (message.type === 'error') {
      this.handleServerError(message)
      return
    }
    if (message.type !== 'event' || typeof message.topic !== 'string') {
      return
    }

    const event = message as unknown as RealtimeEvent
    if (typeof event.seq === 'number') {
      const previous = this.lastSequences.get(event.topic)
      if (previous !== undefined && event.seq > previous + 1) {
        this.gapListeners.forEach((listener) => listener(event.topic))
      }
      if (previous !== undefined && event.seq <= previous) {
        return
      }
      this.lastSequences.set(event.topic, event.seq)
    }

    for (const [subscription, handlers] of this.handlers) {
      if (isTopicMatch(subscription, event.topic)) {
        handlers.forEach((handler) => handler(event))
      }
    }
  }

  private handleServerError(message: Record<string, unknown>): void {
    const code = message.code ?? message.error
    if (code !== 'forbidden') {
      return
    }
    const topics = new Set<string>()
    if (typeof message.topic === 'string') {
      topics.add(message.topic)
    }
    if (Array.isArray(message.topics)) {
      message.topics.forEach((topic) => {
        if (typeof topic === 'string') {
          topics.add(topic)
        }
      })
    }
    if (typeof message.id === 'string') {
      this.requestTopics.get(message.id)?.forEach((topic) => topics.add(topic))
      this.requestTopics.delete(message.id)
    }
    topics.forEach((topic) => this.blockedTopics.add(topic))
    if (import.meta.env.DEV) {
      console.warn('Realtime subscription was forbidden.')
    }
  }

  private startPing(): void {
    this.stopPing()
    this.pingTimer = this.scheduleInterval(() => {
      this.send({ type: 'ping', id: String(++this.messageId), topics: [] })
    }, 30_000)
  }

  private stopPing(): void {
    if (this.pingTimer) {
      this.cancelInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private clearRetryTimers(): void {
    if (this.retryTimer) {
      this.cancelTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.countdownTimer) {
      this.cancelInterval(this.countdownTimer)
      this.countdownTimer = null
    }
  }

  private clearTimers(): void {
    this.clearRetryTimers()
    if (this.offlineTimer) {
      this.cancelTimeout(this.offlineTimer)
      this.offlineTimer = null
    }
    this.stopPing()
  }
}
