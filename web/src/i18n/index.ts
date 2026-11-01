import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import common from './locales/en/common.json'
import home from './locales/en/home.json'

export const resources = {
  en: {
    common,
    home,
  },
} as const

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'common'
    resources: {
      common: typeof common
      home: typeof home
    }
  }
}

let initializing: Promise<void> | undefined

export function initI18n(): Promise<void> {
  initializing ??= i18n
    .use(initReactI18next)
    .init({
      lng: 'en',
      fallbackLng: 'en',
      supportedLngs: ['en'],
      ns: ['common', 'home'],
      defaultNS: 'common',
      resources,
      interpolation: { escapeValue: false },
      react: { useSuspense: false },
    })
    .then(() => undefined)

  return initializing
}
