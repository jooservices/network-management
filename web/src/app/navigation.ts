import type { IconName } from './icons'

export type NavId =
  | 'dashboard'
  | 'inventory'
  | 'topology'
  | 'metrics'
  | 'discovery'
  | 'vmsync'
  | 'vault'
  | 'audit'
  | 'users'
  | 'catalog'
  | 'settings'

export type NavPath =
  | '/'
  | '/inventory'
  | '/topology'
  | '/metrics'
  | '/discovery'
  | '/vm-sync'
  | '/vault'
  | '/audit'
  | '/users'
  | '/catalog'
  | '/settings'

export type NavItem = {
  id: NavId
  to: NavPath
  icon: IconName
  permission: string
}

// Labels and order follow the Console prototype navigation (JOONETM-517 AC1).
// A page is hidden unless the signed-in person holds its read permission.
export const navigation: readonly NavItem[] = [
  { id: 'dashboard', to: '/', icon: 'dashboard', permission: 'node.read' },
  { id: 'inventory', to: '/inventory', icon: 'list', permission: 'node.read' },
  { id: 'topology', to: '/topology', icon: 'map', permission: 'node.read' },
  { id: 'metrics', to: '/metrics', icon: 'pulse', permission: 'metrics.read' },
  { id: 'discovery', to: '/discovery', icon: 'scan', permission: 'discovery.review' },
  { id: 'vmsync', to: '/vm-sync', icon: 'hypervisor', permission: 'hypervisor.sync' },
  { id: 'vault', to: '/vault', icon: 'key', permission: 'credential.read' },
  { id: 'audit', to: '/audit', icon: 'history', permission: 'audit.read' },
  { id: 'users', to: '/users', icon: 'users', permission: 'users.read' },
  { id: 'catalog', to: '/catalog', icon: 'book', permission: 'node.read' },
  { id: 'settings', to: '/settings', icon: 'settings', permission: 'settings.read' },
]

export function visibleNavigation(permissions: readonly string[]): NavItem[] {
  const allowed = new Set(permissions)
  return navigation.filter((item) => allowed.has(item.permission))
}

export function navigationItemForPath(pathname: string): NavItem | undefined {
  return navigation.find(
    (item) =>
      item.to === pathname || (item.id === 'inventory' && pathname.startsWith('/inventory/')),
  )
}
