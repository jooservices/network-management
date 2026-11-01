import { Link, Outlet } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import styles from './settings.module.css'

export function SettingsLayout() {
  const { t } = useTranslation('settings')
  return (
    <article className={styles.page}>
      <h1>{t('title')}</h1>
      <p className={styles.intro}>{t('intro')}</p>
      <nav className={styles.nav} aria-label={t('nav.label')}>
        <Link
          to="/settings"
          activeOptions={{ exact: true }}
          className={styles.navLink}
          data-testid="settings-nav-settings"
        >
          {t('nav.settings')}
        </Link>
        <Link to="/settings/system" className={styles.navLink}>
          {t('nav.system')}
        </Link>
        <Link to="/settings/vault" className={styles.navLink}>
          {t('nav.vault')}
        </Link>
        <Link to="/settings/jobs" className={styles.navLink}>
          {t('nav.jobs')}
        </Link>
        <Link to="/settings/about" className={styles.navLink}>
          {t('nav.about')}
        </Link>
      </nav>
      <Outlet />
    </article>
  )
}
