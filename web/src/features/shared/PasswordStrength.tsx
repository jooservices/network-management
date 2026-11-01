import { useTranslation } from 'react-i18next'
import styles from './security.module.css'

export function PasswordStrength({
  value,
  labels,
  title,
}: {
  value: string
  labels: string[]
  title: string
}) {
  const score =
    value.length === 0
      ? 0
      : value.length < 12
        ? 1
        : value.length >= 20 && /[A-Z]/.test(value) && /[^A-Za-z0-9]/.test(value)
          ? 4
          : value.length >= 16
            ? 3
            : 2
  const { t } = useTranslation('common')
  const label = labels[score] ?? labels[0] ?? ''

  return (
    <div className={styles.meter} aria-live="polite">
      <span className={styles.meterTrack} aria-hidden="true">
        <span className={styles.meterFill} data-strength={score} />
      </span>
      <span>{value ? `${t('passwordStrength')}: ${label}` : title}</span>
    </div>
  )
}
