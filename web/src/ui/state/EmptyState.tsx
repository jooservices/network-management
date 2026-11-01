import type { ReactNode } from 'react'
import { UiIcon, type UiIconName } from '@/ui/icons'
import styles from './state.module.css'

export function EmptyState({
  title,
  text,
  action,
  icon = 'box',
}: {
  title: string
  text?: string
  action?: ReactNode
  icon?: UiIconName
}) {
  return (
    <div className={styles.empty} data-state="empty">
      <UiIcon name={icon} size={34} />
      <h3>{title}</h3>
      {text ? <p>{text}</p> : null}
      {action}
    </div>
  )
}
