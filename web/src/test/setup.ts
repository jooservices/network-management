import { cleanup, configure } from '@testing-library/react'
import { afterAll, afterEach, beforeAll } from 'vitest'
import '@testing-library/jest-dom/vitest'
import { initI18n } from '@/i18n'
import { server } from '@/mocks/server'
import { resetVaultMockState } from '@/mocks/vault'
import { FakeWebSocket } from '@/mocks/fakeWebSocket'
import { resetToasts } from '@/ui/errors/toast'

// findBy* and waitFor wait up to 5 s instead of the default 1 s: jsdom renders slowly when many test workers share a busy machine,
// and a passing test still returns as soon as its element appears (JOONETM-568).
configure({ asyncUtilTimeout: 5000 })

beforeAll(() => {
  server.listen()
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    writable: true,
    value: FakeWebSocket as unknown as typeof WebSocket,
  })
})

afterAll(() => {
  server.close()
})

afterEach(() => {
  cleanup()
  resetToasts()
  server.resetHandlers()
  resetVaultMockState()
})

window.scrollTo = () => undefined

if (typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList
}

await initI18n()
