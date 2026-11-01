import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useRealtimeState } from '@/realtime/RealtimeProvider'
import { UiIcon, type UiIconName } from '@/ui/icons'
import badge from '@/ui/display/display.module.css'
import styles from './discovery.module.css'

export type Tone = 'ok' | 'warn' | 'bad' | 'info' | 'muted'

export function Pill({
  tone,
  icon,
  children,
}: {
  tone: Tone
  icon?: UiIconName
  children: ReactNode
}) {
  return (
    <span className={`${badge.badge} ${badge[tone]}`}>
      {icon ? <UiIcon name={icon} size={13} /> : null}
      <span>{children}</span>
    </span>
  )
}

const calloutClass: Record<'bad' | 'ok' | 'warn' | 'info', string> = {
  bad: styles.calloutBad,
  ok: styles.calloutOk,
  warn: styles.calloutWarn,
  info: styles.calloutInfo,
}

export function Callout({
  tone = 'info',
  icon = 'info',
  role,
  children,
}: {
  tone?: 'bad' | 'ok' | 'warn' | 'info'
  icon?: UiIconName
  role?: 'alert' | 'status'
  children: ReactNode
}) {
  return (
    <div className={`${styles.callout} ${calloutClass[tone]}`} role={role}>
      <UiIcon name={icon} size={18} />
      <div>{children}</div>
    </div>
  )
}

// The banner of AC5: shown whenever the WebSocket is not live. Polling keeps the data fresh meanwhile.
export function LiveBanner() {
  const { t } = useTranslation('discovery')
  const state = useRealtimeState()
  if (state.status === 'live') {
    return null
  }
  return (
    <Callout tone="warn" icon="alert" role="status">
      {t('live.paused')}
    </Callout>
  )
}

export function Confidence({ value }: { value: number }) {
  const { t } = useTranslation('discovery')
  const tone = value >= 85 ? '' : value >= 50 ? styles.confWarn : styles.confBad
  return (
    <span className={styles.conf}>
      <span className={`${styles.confBar} ${tone}`} aria-hidden="true">
        <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      </span>
      <span>{t('percent', { value })}</span>
    </span>
  )
}
