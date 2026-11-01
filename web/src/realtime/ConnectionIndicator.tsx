import { useTranslation } from 'react-i18next'
import { Tooltip } from '@/ui/overlay/Tooltip'
import { useRealtimeState } from './RealtimeProvider'
import styles from './ConnectionIndicator.module.css'

export function ConnectionIndicator() {
  const { t } = useTranslation('shell')
  const connection = useRealtimeState()
  const label =
    connection.status === 'live'
      ? t('realtime.live')
      : connection.status === 'offline'
        ? t('realtime.offline')
        : t('realtime.reconnecting', { count: connection.retryInSeconds ?? 1 })
  const hint =
    connection.status === 'live'
      ? t('realtime.liveHint')
      : connection.status === 'offline'
        ? t('realtime.offlineHint')
        : t('realtime.reconnectingHint')

  return (
    <div className={styles.slot} data-testid="realtime-indicator-slot">
      <Tooltip content={hint}>
        <span
          className={`${styles.indicator} ${styles[connection.status]}`}
          role="status"
          aria-live="polite"
          aria-label={label}
          tabIndex={0} // NOSONAR the tooltip with the connection hint must be reachable by keyboard
          data-testid="realtime-indicator"
        >
          <span className={styles.dot} aria-hidden="true" />
          <span className={styles.label}>{label}</span>
        </span>
      </Tooltip>
    </div>
  )
}
