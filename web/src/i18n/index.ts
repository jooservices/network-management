import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import common from './locales/en/common.json'
import dashboard from './locales/en/dashboard.json'
import account from './locales/en/account.json'
import auth from './locales/en/auth.json'
import errors from './locales/en/errors.json'
import pages from './locales/en/pages.json'
import setup from './locales/en/setup.json'
import shell from './locales/en/shell.json'
import ui from './locales/en/ui.json'

export const resources = {
  en: {
    account,
    auth,
    common,
    dashboard,
    errors,
    pages,
    setup,
    shell,
    ui,
  },
} as const

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: {
      common: typeof common
      dashboard: typeof dashboard
      auth: typeof auth
      account: typeof account
      errors: typeof errors
      pages: typeof pages
      setup: typeof setup
      shell: typeof shell
      ui: typeof ui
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
      ns: ['account', 'auth', 'common', 'dashboard', 'errors', 'pages', 'setup', 'shell', 'ui'],
      defaultNS: 'common',
      resources,
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
    .then(() => undefined)

  return initializing
}
