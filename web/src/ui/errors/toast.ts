export type ToastKind = 'ok' | 'bad' | 'info'

export type ToastRecord = {
  id: number
  kind: ToastKind
  text: string
}

type Listener = (items: readonly ToastRecord[]) => void

let sequence = 0
let items: ToastRecord[] = []
const listeners = new Set<Listener>()
const timers = new Map<number, number>()

function emit(): void {
  for (const listener of listeners) {
    listener(items)
  }
}

export function pushToast(kind: ToastKind, text: string): void {
  const id = sequence + 1
  sequence = id
  items = [...items, { id, kind, text }].slice(-4)
  emit()
  const timeout = window.setTimeout(() => dismissToast(id), kind === 'bad' ? 7000 : 4200)
  timers.set(id, timeout)
}

export function dismissToast(id: number): void {
  const timeout = timers.get(id)
  if (timeout !== undefined) {
    window.clearTimeout(timeout)
    timers.delete(id)
  }
  const next = items.filter((item) => item.id !== id)
  if (next.length === items.length) {
    return
  }
  items = next
  emit()
}

export function subscribeToasts(listener: Listener): () => void {
  listeners.add(listener)
  listener(items)
  return () => {
    listeners.delete(listener)
  }
}

export function resetToasts(): void {
  for (const timeout of timers.values()) {
    window.clearTimeout(timeout)
  }
  timers.clear()
  items = []
  emit()
}
