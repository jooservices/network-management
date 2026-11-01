import { useTranslation } from 'react-i18next'
import { UiIcon, type UiIconName } from '@/ui/icons'
import styles from './display.module.css'

export const statusNames = ['online', 'degraded', 'offline', 'unknown', 'maintenance'] as const
export type StatusName = (typeof statusNames)[number]
export type StatusFlag = 'flapping' | 'unreachable'

const tone: Record<StatusName, 'ok' | 'warn' | 'bad' | 'info' | 'muted'> = {
  online: 'ok',
  degraded: 'warn',
  offline: 'bad',
  unknown: 'muted',
  maintenance: 'info',
}

const icon: Record<StatusName, UiIconName> = {
  online: 'check',
  degraded: 'alert',
  offline: 'x',
  unknown: 'info',
  maintenance: 'settings',
}

const labelKey = {
  online: 'status.online',
  degraded: 'status.degraded',
  offline: 'status.offline',
  unknown: 'status.unknown',
  maintenance: 'status.maintenance',
} as const

const flagKey = {
  flapping: 'status.flapping',
  unreachable: 'status.unreachable',
} as const

export function StatusBadge({
  status,
  flags = [],
}: {
  status: StatusName
  flags?: readonly StatusFlag[]
}) {
  const { t } = useTranslation('ui')
  return (
    <span className={`${styles.badge} ${styles[tone[status]]}`} data-status={status}>
      <UiIcon name={icon[status]} size={13} />
      <span>{t(labelKey[status])}</span>
      {flags.map((flag) => (
        <span key={flag} className={styles.flag}>
          {t(flagKey[flag])}
        </span>
      ))}
    </span>
  )
}
