import type { ReactNode } from 'react'
import { UiIcon, type UiIconName } from '@/ui/icons'
import styles from './admin.module.css'

export type BadgeTone = 'ok' | 'warn' | 'bad' | 'info' | 'muted'

// Meaning never rests on colour alone: every badge carries text, and an optional icon.
export function Badge({
  tone = 'muted',
  icon,
  children,
}: {
  tone?: BadgeTone
  icon?: UiIconName
  children: ReactNode
}) {
  return (
    <span className={`${styles.badge} ${styles[tone]}`}>
      {icon ? <UiIcon name={icon} size={13} /> : null}
      {children}
    </span>
  )
}
