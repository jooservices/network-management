import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import common from './locales/en/common.json'
import errors from './locales/en/errors.json'
import pages from './locales/en/pages.json'
import shell from './locales/en/shell.json'
import ui from './locales/en/ui.json'

export const resources = {
  en: {
    common,
    errors,
    pages,
    shell,
    ui,
  },
} as const

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: {
      common: typeof common
      errors: typeof errors
      pages: typeof pages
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
      ns: ['common', 'errors', 'pages', 'shell', 'ui'],
      defaultNS: 'common',
      resources,
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
    .then(() => undefined)

  return initializing
}
