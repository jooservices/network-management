import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import common from './locales/en/common.json'
import dashboard from './locales/en/dashboard.json'
import discovery from './locales/en/discovery.json'
import hypervisor from './locales/en/hypervisor.json'
import account from './locales/en/account.json'
import audit from './locales/en/audit.json'
import metrics from './locales/en/metrics.json'
import auth from './locales/en/auth.json'
import errors from './locales/en/errors.json'
import pages from './locales/en/pages.json'
import settings from './locales/en/settings.json'
import setup from './locales/en/setup.json'
import status from './locales/en/status.json'
import shell from './locales/en/shell.json'
import topology from './locales/en/topology.json'
import tokens from './locales/en/tokens.json'
import ui from './locales/en/ui.json'
import vault from './locales/en/vault.json'
import inventory from './locales/en/inventory.json'
import users from './locales/en/users.json'
import catalog from './locales/en/catalog.json'

export const resources = {
  en: {
    account,
    audit,
    metrics,
    auth,
    common,
    dashboard,
    discovery,
    errors,
    hypervisor,
    pages,
    settings,
    setup,
    shell,
    status,
    topology,
    tokens,
    ui,
    vault,
    inventory,
    users,
    catalog,
  },
} as const

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: {
      common: typeof common
      dashboard: typeof dashboard
      discovery: typeof discovery
      hypervisor: typeof hypervisor
      audit: typeof audit
      metrics: typeof metrics
      auth: typeof auth
      account: typeof account
      errors: typeof errors
      pages: typeof pages
      settings: typeof settings
      setup: typeof setup
      status: typeof status
      shell: typeof shell
      topology: typeof topology
      tokens: typeof tokens
      ui: typeof ui
      vault: typeof vault
      inventory: typeof inventory
      users: typeof users
      catalog: typeof catalog
    }
  }
}

export default i18n

let initializing: Promise<void> | undefined

export function initI18n(): Promise<void> {
  initializing ??= i18n
    .use(initReactI18next)
    .init({
      lng: 'en',
      fallbackLng: 'en',
      supportedLngs: ['en'],
      ns: [
        'metrics',
        'account',
        'auth',
        'common',
        'dashboard',
        'errors',
        'inventory',
        'pages',
        'setup',
        'shell',
        'ui',
        'vault',
        'topology',
        'discovery',
        'hypervisor',
        'settings',
        'tokens',
        'users',
        'catalog',
      ],
      defaultNS: 'common',
      resources,
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
    .then(() => undefined)

  return initializing
}
