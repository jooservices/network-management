import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import styles from './state.module.css'

export function NoPermission({ permission }: { permission: string }) {
  const { t } = useTranslation('ui')
  return (
    <div className={styles.empty} role="status" data-state="noperm">
      <UiIcon name="lock" size={34} />
      <h3>{t('state.noPermissionTitle')}</h3>
      <p>{t('requiresPermission', { name: permission })}</p>
    </div>
  )
}
