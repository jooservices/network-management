import { useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { IconButton } from '@/ui/form/IconButton'
import { UiIcon } from '@/ui/icons'
import { cn } from '@/ui/cn'
import styles from './overlay.module.css'
import { useFocusTrap } from './useFocusTrap'

export function Drawer({
  open,
  title,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size?: 'md' | 'lg'
}) {
  if (!open) {
    return null
  }
  return (
    <DrawerOpen title={title} onClose={onClose} footer={footer} size={size}>
      {children}
    </DrawerOpen>
  )
}

function DrawerOpen({
  title,
  onClose,
  children,
  footer,
  size,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size: 'md' | 'lg'
}) {
  const { t } = useTranslation('ui')
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref, onClose)

  return createPortal(
    <div // NOSONAR
      // The backdrop click is a convenience; Escape and the close button are the keyboard ways out. NOSONAR
      className={styles.drawerBack}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        ref={ref}
        className={cn(styles.drawer, size === 'lg' && styles.drawerLg)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className={styles.head}>
          <h2 id={titleId}>{title}</h2>
          <IconButton label={t('close')} variant="ghost" onClick={onClose}>
            <UiIcon name="x" />
          </IconButton>
        </div>
        <div className={styles.body}>{children}</div>
        {footer ? <div className={styles.foot}>{footer}</div> : null}
      </div>
    </div>,
    document.body,
  )
}
