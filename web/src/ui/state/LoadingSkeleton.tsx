import { useTranslation } from 'react-i18next'
import styles from './state.module.css'

export function LoadingSkeleton({ rows = 5 }: { rows?: number }) {
  const { t } = useTranslation('ui')
  return (
    <div className={styles.skeletonWrap} role="status">
      <span className="sr-only">{t('state.loading')}</span>
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="skeleton" style={{ width: `${100 - (index % 3) * 14}%` }} />
      ))}
    </div>
  )
}
