import type { ChangeEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { isThemePreference } from './theme'
import { useTheme } from './ThemeProvider'

export function ThemeSwitch({ onChanged }: { onChanged?: (theme: string) => void }) {
  const { t } = useTranslation('shell')
  const { theme, choose } = useTheme()

  function onChange(event: ChangeEvent<HTMLSelectElement>) {
    const next = event.target.value
    if (!isThemePreference(next) || next === theme) {
      return
    }
    choose(next)
    onChanged?.(next)
  }

  return (
    <label>
      <span className="sr-only">{t('theme')}</span>
      <select
        className="select sm"
        aria-label={t('theme')}
        data-testid="theme-switch"
        value={theme}
        onChange={onChange}
      >
        <option value="system">{t('themeSystem')}</option>
        <option value="light">{t('themeLight')}</option>
        <option value="dark">{t('themeDark')}</option>
      </select>
    </label>
  )
}
