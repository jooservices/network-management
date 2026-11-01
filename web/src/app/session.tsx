import { createContext, useContext, type ReactNode } from 'react'
import type { Me } from '@/api/me'

export type SessionState = {
  me: Me | undefined
  isPending: boolean
  isError: boolean
  error: unknown
  refetch: () => void
}

const SessionContext = createContext<SessionState | null>(null)

export function SessionProvider({ value, children }: { value: SessionState; children: ReactNode }) {
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession(): SessionState {
  const value = useContext(SessionContext)
  if (!value) {
    throw new Error('Session is not available')
  }
  return value
}
