type FakeMessage = { type?: string; id?: string }

declare global {
  interface Window {
    __NM_FAKE_WS_MODE__?: 'live' | 'disconnected'
  }
}

export class FakeWebSocket {
  readyState: 0 | 1 | 2 | 3 = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent<unknown>) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null

  constructor() {
    const disconnected =
      typeof window !== 'undefined' && window.__NM_FAKE_WS_MODE__ === 'disconnected'
    queueMicrotask(() => {
      if (this.readyState !== 0) {
        return
      }
      if (disconnected) {
        this.readyState = 3
        this.onclose?.({ code: 1006 } as CloseEvent)
        return
      }
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }

  send(raw: string): void {
    let message: FakeMessage
    try {
      message = JSON.parse(raw) as FakeMessage
    } catch {
      return
    }
    const type = message.type === 'ping' ? 'pong' : 'ack'
    queueMicrotask(() => {
      if (this.readyState === 1) {
        this.onmessage?.({
          data: JSON.stringify({ type, id: message.id }),
        } as MessageEvent<unknown>)
      }
    })
  }

  close(): void {
    if (this.readyState >= 2) {
      return
    }
    this.readyState = 3
    queueMicrotask(() => this.onclose?.({ code: 1000 } as CloseEvent))
  }
}
