import type { NavId } from './navigation'

export function shellNavKey(id: NavId): `nav.${NavId}` {
  switch (id) {
    case 'dashboard':
      return 'nav.dashboard'
    case 'inventory':
      return 'nav.inventory'
    case 'topology':
      return 'nav.topology'
    case 'metrics':
      return 'nav.metrics'
    case 'discovery':
      return 'nav.discovery'
    case 'vmsync':
      return 'nav.vmsync'
    case 'vault':
      return 'nav.vault'
    case 'audit':
      return 'nav.audit'
    case 'users':
      return 'nav.users'
    case 'catalog':
      return 'nav.catalog'
    case 'settings':
      return 'nav.settings'
  }
}

export function pageKey(id: NavId): `pages:${NavId}` {
  switch (id) {
    case 'dashboard':
      return 'pages:dashboard'
    case 'inventory':
      return 'pages:inventory'
    case 'topology':
      return 'pages:topology'
    case 'metrics':
      return 'pages:metrics'
    case 'discovery':
      return 'pages:discovery'
    case 'vmsync':
      return 'pages:vmsync'
    case 'vault':
      return 'pages:vault'
    case 'audit':
      return 'pages:audit'
    case 'users':
      return 'pages:users'
    case 'catalog':
      return 'pages:catalog'
    case 'settings':
      return 'pages:settings'
  }
}
