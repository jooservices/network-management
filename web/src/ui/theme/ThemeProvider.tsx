import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import {
  applyResolvedTheme,
  isThemePreference,
  prefersDarkScheme,
  readStoredTheme,
  resolveTheme,
  storeTheme,
  type ThemePreference,
} from './theme'

type ThemeContextValue = {
  theme: ThemePreference
  choose: (theme: ThemePreference) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

let serverTheme: ThemePreference | undefined
const serverListeners = new Set<() => void>()

function subscribeServerTheme(listener: () => void): () => void {
  serverListeners.add(listener)
  return () => {
    serverListeners.delete(listener)
  }
}

function readServerTheme(): ThemePreference | undefined {
  return serverTheme
}

function publishServerTheme(next: ThemePreference | undefined): void {
  if (serverTheme === next) {
    return
  }
  serverTheme = next
  for (const listener of serverListeners) {
    listener()
  }
}

export function resetServerTheme(): void {
  publishServerTheme(undefined)
}

export function ServerThemeSource({
  theme,
  children,
}: {
  theme: string | null | undefined
  children: ReactNode
}) {
  const value = isThemePreference(theme) ? theme : undefined
  useEffect(() => {
    publishServerTheme(value)
    return () => {
      if (serverTheme === value) {
        publishServerTheme(undefined)
      }
    }
  }, [value])
  return children
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const accountTheme = useSyncExternalStore(subscribeServerTheme, readServerTheme, () => undefined)
  const [stored, setStored] = useState<ThemePreference>(() => readStoredTheme())
  const [pinned, setPinned] = useState<ThemePreference | null>(null)
  const theme = pinned ?? accountTheme ?? stored

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)')
    const apply = () => {
      applyResolvedTheme(resolveTheme(theme, query?.matches ?? prefersDarkScheme()))
    }
    apply()
    query?.addEventListener?.('change', apply)
    return () => query?.removeEventListener?.('change', apply)
  }, [theme])

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      choose(next) {
        storeTheme(next)
        setStored(next)
        setPinned(next)
      },
    }),
    [theme],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext)
  if (!value) {
    throw new Error('Theme is not available')
  }
  return value
}
