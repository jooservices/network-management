import { ApiError } from '@/api/client'
import { messageForError } from './messages'
import { pushToast } from './toast'

export type AppErrorTarget =
  | { to: '/sign-in'; search: { next?: string } }
  | { to: '/account/enrol-totp'; search: { next?: string } }
  | { to: '/forbidden' }

type ErrorNavigator = (target: AppErrorTarget) => void

let navigate: ErrorNavigator | null = null
let readPath = (): string => `${window.location.pathname}${window.location.search}`

export function registerErrorNavigator(next: ErrorNavigator, pathReader?: () => string): void {
  navigate = next
  readPath = pathReader ?? (() => `${window.location.pathname}${window.location.search}`)
}

export function safeNextPath(path: string): string | undefined {
  if (
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.startsWith('/\\') ||
    path.startsWith('/sign-in')
  ) {
    return undefined
  }
  return path
}

export function handleApiError(error: unknown, source: 'query' | 'mutation' = 'query'): void {
  if (!(error instanceof ApiError)) {
    return
  }
  if (error.status === 401) {
    // A 401 that is about the form being filled in (wrong setup token, wrong password) stays on the page; only a lost
    // session sends the person to sign in.
    if (error.code && !['unauthenticated', 'session_revoked'].includes(error.code)) {
      return
    }
    const path = readPath()
    if (path.startsWith('/sign-in')) {
      return
    }
    navigate?.({ to: '/sign-in', search: { next: safeNextPath(path) } })
    return
  }
  if (error.status === 403) {
    if (error.code === 'totp_enrolment_required') {
      const path = readPath()
      if (!path.startsWith('/account/enrol-totp')) {
        navigate?.({ to: '/account/enrol-totp', search: { next: safeNextPath(path) } })
      }
      return
    }
    // A save that is refused ("not allowed in this zone") stays where the person is; the form explains it.
    if (source === 'mutation' && error.code === 'forbidden') {
      return
    }
    if (readPath().startsWith('/forbidden')) {
      return
    }
    navigate?.({ to: '/forbidden' })
    return
  }
  if (error.status >= 500) {
    const text = messageForError(error)
    if (text) {
      pushToast('bad', text)
    }
  }
}
