import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import styles from './state.module.css'

export function VaultLockedBanner() {
  const { t } = useTranslation('ui')
  return (
    <div className={styles.callout} role="status">
      <UiIcon name="lock" size={18} />
      <p>{t('state.vault')}</p>
    </div>
  )
}
