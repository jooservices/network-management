import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { fetchMe, type Me } from '@/api/me'
import { environmentBadge, fetchBackendVersion } from '@/api/version'
import { NoPermission } from '@/ui/errors/pages'
import { pushToast } from '@/ui/errors/toast'
import { ServerThemeSource } from '@/ui/theme/ThemeProvider'
import { ThemeSwitch } from '@/ui/theme/ThemeSwitch'
import { ConnectionIndicator } from '@/realtime/ConnectionIndicator'
import { RealtimeProvider } from '@/realtime/RealtimeProvider'
import { CommandPalette } from '@/components/command-palette/CommandPalette'
import { useInventoryCommands } from '@/features/inventory/commands'
import { useDashboardSummary } from '@/features/dashboard/useDashboardSummary'
import { Icon } from './icons'
import { shellNavKey } from './labels'
import { navigationItemForPath, visibleNavigation } from './navigation'
import { SessionProvider, useSession, type SessionState } from './session'
import styles from './Shell.module.css'

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean)
  const letters = parts.slice(0, 2).map((part) => part[0] ?? '')
  return letters.join('').toUpperCase() || '?'
}

function statusOf(error: unknown): number {
  return error instanceof ApiError ? error.status : 0
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

/** The theme switch, remembering the choice on the account so it survives a reload and follows the person to other browsers. */
function PersistedThemeSwitch() {
  const { t } = useTranslation('shell')
  const queryClient = useQueryClient()
  return (
    <ThemeSwitch
      onChanged={(next) => {
        api
          .request('/api/v1/me/preferences', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ theme: next }),
          })
          .then(() => queryClient.invalidateQueries({ queryKey: ['me'] }))
          .then(() => pushToast('ok', t('themeSaved')))
          .catch(() => pushToast('error', t('themeSaveFailed')))
      }}
    />
  )
}

export function Shell() {
  useInventoryCommands()
  const me = useQuery({
    queryKey: ['me'],
    queryFn: fetchMe,
  })
  const session: SessionState = {
    me: me.data,
    isPending: me.isPending,
    isError: me.isError,
    error: me.error,
    refetch: () => {
      void me.refetch()
    },
  }
  const status = statusOf(me.error)
  const redirecting = status === 401 || status === 403

  let body
  if (me.isPending || redirecting) {
    body = <ShellChrome mode="loading" />
  } else if (me.isError || me.data === undefined) {
    body = <ShellChrome mode="error" onRetry={() => void me.refetch()} />
  } else {
    body = (
      <ServerThemeSource theme={me.data.preferences.theme}>
        <RealtimeProvider>
          <ShellChrome mode="ready" me={me.data} />
        </RealtimeProvider>
      </ServerThemeSource>
    )
  }

  return <SessionProvider value={session}>{body}</SessionProvider>
}

function ShellChrome({
  mode,
  me,
  onRetry,
}: {
  mode: 'loading' | 'error' | 'ready'
  me?: Me
  onRetry?: () => void
}) {
  const { t } = useTranslation(['shell', 'common', 'errors'])
  const searchRef = useRef<HTMLInputElement>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const command = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
      if (command || (event.key === '/' && !isTypingTarget(event.target))) {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <a
        href="#main"
        className={styles.skip}
        onClick={(event) => {
          event.preventDefault()
          document.getElementById('main')?.focus()
        }}
      >
        {t('shell:skip')}
      </a>
      <div className={styles.shell} data-testid="shell">
        <aside className={styles.side} aria-label={t('shell:sidebar')} data-testid="sidebar">
          <div className={styles.brand}>
            <span className={styles.brandIcon}>
              <Icon name="map" size={24} />
            </span>
            <span className={styles.brandText}>{t('shell:brand')}</span>
          </div>
          {mode === 'ready' && me ? <SideNav me={me} /> : <NavSkeleton />}
          {mode === 'ready' && me ? (
            <p className={styles.foot}>
              <span className={styles.footName}>{me.display_name}</span>
              <span className={styles.footRole}>{t('shell:signedInAs', { role: me.role })}</span>
            </p>
          ) : null}
        </aside>
        <div className={styles.column}>
          <header className={styles.top}>
            <form
              className={styles.search}
              role="search"
              aria-label={t('shell:searchLabel')}
              onSubmit={(event) => event.preventDefault()}
            >
              <span className={styles.searchIcon}>
                <Icon name="search" size={16} />
              </span>
              <input
                ref={searchRef}
                className={`input ${styles.searchInput}`}
                type="search"
                aria-label={t('shell:searchLabel')}
                placeholder={t('shell:searchPlaceholder')}
                data-testid="global-search"
                autoComplete="off"
                readOnly
                onClick={() => setPaletteOpen(true)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    setPaletteOpen(true)
                  }
                }}
              />
            </form>
            <span className={styles.grow} />
            {mode === 'ready' ? <ConnectionIndicator /> : null}
            <EnvironmentBadge />
            <PersistedThemeSwitch />
            {mode === 'ready' && me ? (
              <AccountMenu me={me} />
            ) : (
              <span className={styles.avatarSlot} />
            )}
          </header>
          <main className={styles.main} id="main" tabIndex={-1}>
            {mode === 'loading' ? <MainSkeleton /> : null}
            {mode === 'error' ? (
              <div className="panel" role="alert">
                <h1>{t('errors:meFailedTitle')}</h1>
                <p className={styles.errorCopy}>{t('errors:meFailed')}</p>
                <button type="button" className="btn primary" onClick={onRetry}>
                  {t('common:retry')}
                </button>
              </div>
            ) : null}
            {mode === 'ready' ? <GuardedOutlet /> : null}
          </main>
        </div>
      </div>
      {paletteOpen ? <CommandPalette open onClose={() => setPaletteOpen(false)} /> : null}
    </>
  )
}

function NavSkeleton() {
  const { t } = useTranslation('shell')
  return (
    <div className={styles.nav} role="status" aria-busy="true" aria-label={t('loading')}>
      {Array.from({ length: 11 }, (_, index) => (
        <span key={index} className={styles.navSkeleton} />
      ))}
    </div>
  )
}

function MainSkeleton() {
  return (
    <div className={styles.mainSkeleton} aria-hidden="true">
      <span className={`skeleton ${styles.wide}`} />
      <span className="skeleton" />
      <span className={`skeleton ${styles.short}`} />
    </div>
  )
}

function SideNav({ me }: { me: Me }) {
  const { t } = useTranslation('shell')
  const items = visibleNavigation(me.permissions).filter(
    (item) =>
      item.id !== 'vault' || (me.role !== 'Viewer' && me.permissions.includes('credential.read')),
  )
  const dashboard = useDashboardSummary(me.permissions.includes('node.read'))
  const reviewCount = dashboard.data?.review_queue.total ?? 0
  return (
    <nav className={styles.nav} aria-label={t('navLabel')}>
      {items.map((item) => (
        <Link
          key={item.id}
          to={item.to}
          className={styles.navLink}
          data-testid={`nav-${item.id}`}
          activeOptions={{ exact: item.to === '/' }}
          activeProps={{ 'aria-current': 'page' }}
        >
          <Icon name={item.icon} />
          <span className={styles.navLabel}>{t(shellNavKey(item.id))}</span>
          {item.id === 'discovery' && reviewCount > 0 ? (
            <span
              className={styles.navBadge}
              role="img"
              aria-label={t('reviewCount', { count: reviewCount })}
            >
              {reviewCount.toLocaleString()}
            </span>
          ) : null}
        </Link>
      ))}
    </nav>
  )
}

function EnvironmentBadge() {
  const { t } = useTranslation('shell')
  const version = useQuery({
    queryKey: ['backend-version'],
    queryFn: fetchBackendVersion,
  })

  return (
    <span className={styles.envSlot}>
      {version.data ? (
        <span className="envb" title={t('environment')} data-testid="env-badge">
          {environmentBadge(version.data)}
        </span>
      ) : version.isError ? (
        <span className="envb">{t('versionUnavailable')}</span>
      ) : (
        <span className={`skeleton ${styles.envSkeleton}`} />
      )}
    </span>
  )
}

function GuardedOutlet() {
  const session = useSession()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState({ select: (state) => state.location.searchStr })
  const navigate = useNavigate()
  const item = navigationItemForPath(pathname)
  useEffect(() => {
    if (session.me?.totp_enrolment_required && pathname !== '/account/enrol-totp') {
      void navigate({ to: '/account/enrol-totp', search: { next: `${pathname}${search}` } })
    }
  }, [navigate, pathname, search, session.me?.totp_enrolment_required])
  if (session.me?.totp_enrolment_required && pathname !== '/account/enrol-totp') {
    return <MainSkeleton />
  }
  if (item && session.me) {
    const vaultBlocked =
      item.id === 'vault' &&
      (session.me.role === 'Viewer' ||
        (!session.me.permissions.includes('credential.read') &&
          !session.me.permissions.includes('vault.read_meta')))
    if (vaultBlocked) {
      return <NoPermission permission="vault.read_meta" />
    }
    if (!session.me.permissions.includes(item.permission)) {
      return <NoPermission permission={item.permission} />
    }
  }
  return <Outlet />
}

function AccountMenu({ me }: { me: Me }) {
  const { t } = useTranslation('shell')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const logout = useMutation({
    mutationFn: () => api.request<void>('/api/v1/auth/logout', { method: 'POST' }),
    onSuccess: async () => {
      setOpen(false)
      await navigate({ to: '/sign-in' })
      queryClient.removeQueries({ queryKey: ['me'] })
    },
  })

  useEffect(() => {
    if (!open) {
      return
    }
    const onPointer = (event: MouseEvent) => {
      const target = event.target
      if (!(target instanceof Node)) {
        return
      }
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) {
        return
      }
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false)
        buttonRef.current?.focus()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
        return
      }
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not([disabled])',
      )
      if (!items || items.length === 0) {
        return
      }
      event.preventDefault()
      const list = Array.from(items)
      const index = list.indexOf(document.activeElement as HTMLButtonElement)
      const next =
        event.key === 'ArrowDown'
          ? (index + 1) % list.length
          : (index - 1 + list.length) % list.length
      list[next]?.focus()
    }
    document.addEventListener('mousedown', onPointer)
    document.addEventListener('keydown', onKey)
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    return () => {
      document.removeEventListener('mousedown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const label = me.display_name || me.email
  const letters = initials(label)

  return (
    <div className={styles.account}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.avatar}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('accountMenu', { initials: letters, name: label })}
        data-testid="account-menu"
        onClick={() => setOpen((value) => !value)}
      >
        {letters}
      </button>
      {open ? (
        <div ref={menuRef} className={styles.menu} role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              void navigate({ to: '/account' })
            }}
          >
            {t('myAccount')}
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={logout.isPending}
            onClick={() => logout.mutate()}
          >
            {t('signOut')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
