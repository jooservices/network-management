import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useRouter,
  type RouterHistory,
} from '@tanstack/react-router'
import { useLayoutEffect } from 'react'
import { AccountPage, FeaturePage } from '@/app/FeaturePage'
import { Shell } from '@/app/Shell'
import { ComponentsGallery } from '@/ui/gallery/ComponentsGallery'
import { InventoryGallery } from '@/ui/gallery/InventoryGallery'
import { registerErrorNavigator } from '@/ui/errors/handle'
import { ForbiddenPage, NotFoundPage, RouteErrorPage, SignInPage } from '@/ui/errors/pages'
import { OfflineBanner } from '@/ui/errors/OfflineBanner'
import { ToastRegion } from '@/ui/errors/ToastRegion'
import { ThemeProvider } from '@/ui/theme/ThemeProvider'

function AppRoot() {
  const router = useRouter()

  useLayoutEffect(() => {
    registerErrorNavigator(
      (target) => {
        if (target.to === '/sign-in') {
          void router.navigate({ to: '/sign-in', search: target.search })
          return
        }
        void router.navigate({ to: '/forbidden' })
      },
      () => `${router.state.location.pathname}${router.state.location.searchStr}`,
    )
  }, [router])

  return (
    <ThemeProvider>
      <OfflineBanner />
      <Outlet />
      <ToastRegion />
    </ThemeProvider>
  )
}

const rootRoute = createRootRoute({
  component: AppRoot,
  errorComponent: RouteErrorPage,
  notFoundComponent: NotFoundPage,
})

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sign-in',
  validateSearch: (search: Record<string, unknown>): { next?: string } => {
    const next = search.next
    if (typeof next === 'string' && next.startsWith('/') && !next.startsWith('//')) {
      return { next }
    }
    return {}
  },
  component: SignInPage,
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
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const inventoryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/inventory',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const topologyRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/topology',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const metricsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/metrics',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const discoveryRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/discovery',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const vmSyncRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vm-sync',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const vaultRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/vault',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const auditRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/audit',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const usersRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/users',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const catalogRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/catalog',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/settings',
  component: FeaturePage,
  errorComponent: RouteErrorPage,
})

const accountRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/account',
  component: AccountPage,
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
  forbiddenRoute,
  shellRoute.addChildren([
    indexRoute,
    inventoryRoute,
    topologyRoute,
    metricsRoute,
    discoveryRoute,
    vmSyncRoute,
    vaultRoute,
    auditRoute,
    usersRoute,
    catalogRoute,
    settingsRoute,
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
