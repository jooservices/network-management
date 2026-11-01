import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useNavigate,
  useRouter,
  useRouterState,
  type RouterHistory,
} from '@tanstack/react-router'
import { useEffect, useLayoutEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { fetchSetupStatus } from '@/api/setup'
import { CatalogPage } from '@/features/catalog/CatalogPage'
import { FeaturePage } from '@/app/FeaturePage'
import { Shell } from '@/app/Shell'
import { AccountPage, ForcedTotpPage } from '@/features/account/AccountPage'
import { SignInPage } from '@/features/auth/SignInPage'
import { AboutPage } from '@/features/settings/AboutPage'
import { SettingsFormPage } from '@/features/settings/SettingsFormPage'
import { SettingsLayout } from '@/features/settings/SettingsLayout'
import { JobsPage } from '@/features/settings/jobs/JobsPage'
import { SystemPage } from '@/features/settings/system/SystemPage'
import { VaultPage as VaultStatusPage } from '@/features/settings/vault/VaultPage'
import { SetupPage } from '@/features/setup/SetupPage'
import { ComponentsGallery } from '@/ui/gallery/ComponentsGallery'
import { InventoryGallery } from '@/ui/gallery/InventoryGallery'
import { TopologyPage } from '@/features/topology/TopologyPage'
import { MetricsPage } from '@/features/metrics/MetricsPage'
import { AuditPage } from '@/features/audit/AuditPage'
import { NodeHistoryPage } from '@/features/audit/NodeHistoryPage'
import { AcceptInvitePage } from '@/features/users/AcceptInvitePage'
import { UsersPage } from '@/features/users/UsersPage'
import { DashboardPage } from '@/features/dashboard/DashboardPage'
import { VaultPage } from '@/features/vault/VaultPage'
import { NodeCredentialsPage } from '@/features/vault/NodeCredentials'
import { CredentialProfilesPage } from '@/features/vault/CredentialProfilesPage'
import { InventoryPage } from '@/features/inventory/InventoryPage'
import { NodeDetailPage } from '@/features/inventory/NodeDetailPage'
import { DiscoveryPage, validateDiscoverySearch } from '@/features/discovery/DiscoveryPage'
import { VmSyncPage } from '@/features/hypervisor/VmSyncPage'
import { registerErrorNavigator, safeNextPath } from '@/ui/errors/handle'
import { ForbiddenPage, NotFoundPage, RouteErrorPage } from '@/ui/errors/pages'
import { OfflineBanner } from '@/ui/errors/OfflineBanner'
import { ToastRegion } from '@/ui/errors/ToastRegion'
import { ThemeProvider } from '@/ui/theme/ThemeProvider'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'

function AppRoot() {
  const router = useRouter()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const setup = useQuery({ queryKey: ['setup-status'], queryFn: fetchSetupStatus })

  useLayoutEffect(() => {
    registerErrorNavigator(
      (target) => {
        if (target.to === '/sign-in') {
          void router.navigate({ to: '/sign-in', search: target.search })
          return
        }
        if (target.to === '/account/enrol-totp') {
          void router.navigate({ to: '/account/enrol-totp', search: target.search })
          return
        }
        void router.navigate({ to: '/forbidden' })
      },
      () => `${router.state.location.pathname}${router.state.location.searchStr}`,
    )
  }, [router])

  useEffect(() => {
    if (setup.data?.setup_required && pathname !== '/setup') {
      void navigate({ to: '/setup', replace: true })
    }
  }, [navigate, pathname, setup.data?.setup_required])

  if (setup.isPending) {
    return (
      <div className="panel-wrap">
        <LoadingSkeleton rows={4} />
      </div>
    )
  }
  if (setup.isError) {
    return (
      <div className="panel-wrap">
        <ErrorState error={setup.error} onRetry={() => void setup.refetch()} />
      </div>
    )
  }
  if (setup.data.setup_required && pathname !== '/setup') {
    return (
      <div className="panel-wrap">
        <LoadingSkeleton rows={4} />
      </div>
    )
  }
  if (!setup.data.setup_required && pathname === '/setup') {
    return (
      <ThemeProvider>
        <NotFoundPage />
      </ThemeProvider>
    )
  }

  return (
    <ThemeProvider>
      <OfflineBanner />
      <Outlet />
      <ToastRegion />
    </ThemeProvider>
  )
}

function safeSearch(search: Record<string, unknown>): { next?: string } {
  const next = typeof search.next === 'string' ? safeNextPath(search.next) : undefined
  return next && next !== '/account/enrol-totp' ? { next } : {}
}

const rootRoute = createRootRoute({
  component: AppRoot,
  errorComponent: RouteErrorPage,
  notFoundComponent: NotFoundPage,
})

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: safeSearch,
  component: SignInPage,
  errorComponent: RouteErrorPage,
})

const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: SetupPage,
  errorComponent: RouteErrorPage,
})

const forcedTotpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/account/enrol-totp',
  validateSearch: safeSearch,
  component: ForcedTotpPage,
  errorComponent: RouteErrorPage,
})

const acceptInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/accept-invite',
  validateSearch: (search: Record<string, unknown>): { token?: string } =>
    typeof search.token === 'string' && search.token ? { token: search.token } : {},
  component: AcceptInvitePage,
  errorComponent: RouteErrorPage,
})

const forbiddenRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/forbidden',
  component: ForbiddenPage,
  errorComponent: RouteErrorPage,
})

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: '_app',
  component: Shell,
  errorComponent: RouteErrorPage,
})

const indexRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  component: DashboardPage,
  errorComponent: RouteErrorPage,
})

const inventoryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/inventory',
  validateSearch: (search: Record<string, unknown>) => {
    const result: Record<string, string> = {}
    for (const key of [
      'q',
      'zone',
      'type',
      'status',
      'tag',
      'archived',
      'sort',
      'dir',
      'view',
      'cursor',
      'node',
    ]) {
      const value = search[key]
      if (typeof value === 'string' && value.length > 0) result[key] = value
    }
    return result
  },
  component: InventoryPage,
  errorComponent: RouteErrorPage,
})

const inventoryDetailRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/inventory/$nodeId',
  validateSearch: (search: Record<string, unknown>) => ({
    tab: typeof search.tab === 'string' ? search.tab : 'overview',
  }),
  component: NodeDetailPage,
  errorComponent: RouteErrorPage,
})

const topologyRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/topology',
  component: TopologyPage,
  errorComponent: RouteErrorPage,
})

const metricsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/metrics',
  component: MetricsPage,
  errorComponent: RouteErrorPage,
})

const discoveryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/discovery',
  validateSearch: validateDiscoverySearch,
  component: DiscoveryPage,
  errorComponent: RouteErrorPage,
})

const vmSyncRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vm-sync',
  component: () => <VmSyncPage />,
  errorComponent: RouteErrorPage,
})

// Opens the add wizard pre-filled (JOONETM-453 AC7): /vm-sync/connections/new?type=&endpoint=&hostNodeId=
const vmSyncNewRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vm-sync/connections/new',
  validateSearch: (search: Record<string, unknown>) => ({
    type: typeof search.type === 'string' ? search.type : undefined,
    endpoint: typeof search.endpoint === 'string' ? search.endpoint : undefined,
    hostNodeId: typeof search.hostNodeId === 'string' ? search.hostNodeId : undefined,
  }),
  component: function VmSyncNew() {
    const prefill = vmSyncNewRoute.useSearch()
    return <VmSyncPage openNew prefill={prefill} />
  },
  errorComponent: RouteErrorPage,
})

type VaultSearch = { kind?: string; zoneId?: string; nodeId?: string; health?: string }

function validateVaultSearch(search: Record<string, unknown>): VaultSearch {
  return {
    kind: typeof search.kind === 'string' ? search.kind : undefined,
    zoneId: typeof search.zoneId === 'string' ? search.zoneId : undefined,
    nodeId: typeof search.nodeId === 'string' ? search.nodeId : undefined,
    health: typeof search.health === 'string' ? search.health : undefined,
  }
}

const vaultRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vault',
  validateSearch: validateVaultSearch,
  component: VaultPage,
  errorComponent: RouteErrorPage,
})

const vaultNodeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vault/node/$nodeId',
  validateSearch: (search: Record<string, unknown>) => ({ add: search.add === true }),
  component: NodeCredentialsPage,
  errorComponent: RouteErrorPage,
})

const vaultProfilesRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vault/profiles',
  component: CredentialProfilesPage,
  errorComponent: RouteErrorPage,
})

const auditRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/audit',
  component: AuditPage,
  errorComponent: RouteErrorPage,
})

// Hosts <NodeHistory /> until the inventory detail page mounts it as its History tab.
const auditNodeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/audit/node/$nodeId',
  component: NodeHistoryPage,
  errorComponent: RouteErrorPage,
})

const usersRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/users',
  component: UsersPage,
  errorComponent: RouteErrorPage,
})

const catalogRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/catalog',
  component: CatalogPage,
  errorComponent: RouteErrorPage,
})

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: SettingsLayout,
  errorComponent: RouteErrorPage,
})

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: '/',
  component: SettingsFormPage,
  errorComponent: RouteErrorPage,
})

const settingsSystemRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'system',
  component: SystemPage,
  errorComponent: RouteErrorPage,
})

const settingsVaultRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'vault',
  component: VaultStatusPage,
  errorComponent: RouteErrorPage,
})

const settingsJobsRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'jobs',
  component: JobsPage,
  errorComponent: RouteErrorPage,
})

const settingsAboutRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: 'about',
  component: AboutPage,
  errorComponent: RouteErrorPage,
})

const accountRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/account',
  component: AccountPage,
  errorComponent: RouteErrorPage,
})

const gettingStartedRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/getting-started',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

// Component gallery: the surface the component tests and the axe check run against. Development builds only.
const galleryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/_ui',
  component: ComponentsGallery,
  errorComponent: RouteErrorPage,
})

const galleryInventoryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/_ui/inventory',
  component: InventoryGallery,
  errorComponent: RouteErrorPage,
})

const missingRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '$',
  component: NotFoundPage,
  errorComponent: RouteErrorPage,
})

const routeTree = rootRoute.addChildren([
  signInRoute,
  setupRoute,
  forcedTotpRoute,
  acceptInviteRoute,
  forbiddenRoute,
  shellRoute.addChildren([
    indexRoute,
    gettingStartedRoute,
    inventoryRoute,
    inventoryDetailRoute,
    topologyRoute,
    metricsRoute,
    discoveryRoute,
    vmSyncRoute,
    vmSyncNewRoute,
    vaultRoute,
    vaultNodeRoute,
    vaultProfilesRoute,
    auditRoute,
    auditNodeRoute,
    usersRoute,
    catalogRoute,
    settingsRoute.addChildren([
      settingsIndexRoute,
      settingsSystemRoute,
      settingsVaultRoute,
      settingsJobsRoute,
      settingsAboutRoute,
    ]),
    accountRoute,
    ...(import.meta.env.DEV ? [galleryRoute, galleryInventoryRoute] : []),
    missingRoute,
  ]),
])

export function createAppRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    defaultNotFoundComponent: NotFoundPage,
  })
}

export const router = createAppRouter()

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>
  }
}
