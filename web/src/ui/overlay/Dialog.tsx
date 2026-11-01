import { useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { IconButton } from '@/ui/form/IconButton'
import { Input } from '@/ui/form/Input'
import { UiIcon } from '@/ui/icons'
import { cn } from '@/ui/cn'
import styles from './overlay.module.css'
import { useFocusTrap } from './useFocusTrap'

type Size = 'sm' | 'md' | 'lg'

export function Dialog({
  open,
  title,
  onClose,
  children,
  footer,
  size = 'md',
  closeOnBackdrop = true,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size?: Size
  closeOnBackdrop?: boolean
}) {
  if (!open) {
    return null
  }
  return (
    <DialogOpen
      title={title}
      onClose={onClose}
      footer={footer}
      size={size}
      closeOnBackdrop={closeOnBackdrop}
    >
      {children}
    </DialogOpen>
  )
}

function DialogOpen({
  title,
  onClose,
  children,
  footer,
  size,
  closeOnBackdrop,
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  size: Size
  closeOnBackdrop: boolean
}) {
  const { t } = useTranslation('ui')
  const titleId = useId()
  const ref = useRef<HTMLDivElement>(null)
  useFocusTrap(ref, onClose)

  return createPortal(
    <div // NOSONAR
      // The backdrop click is a convenience; Escape and the close button are the keyboard ways out. NOSONAR
      className={styles.back}
      onMouseDown={(event) => {
        if (closeOnBackdrop && event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div
        ref={ref}
        className={cn(styles.dialog, size === 'sm' && styles.sm, size === 'lg' && styles.lg)}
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

export function ConfirmDialog({
  open,
  title,
  text,
  detail,
  confirmLabel,
  danger = false,
  typedConfirmation,
  onConfirm,
  onClose,
}: {
  open: boolean
  title: string
  text: string
  detail?: string
  confirmLabel?: string
  danger?: boolean
  typedConfirmation?: string
  onConfirm: () => void
  onClose: () => void
}) {
  if (!open) {
    return null
  }
  return (
    <ConfirmDialogOpen
      title={title}
      text={text}
      detail={detail}
      confirmLabel={confirmLabel}
      danger={danger}
      typedConfirmation={typedConfirmation}
      onConfirm={onConfirm}
      onClose={onClose}
    />
  )
}

function ConfirmDialogOpen({
  title,
  text,
  detail,
  confirmLabel,
  danger,
  typedConfirmation,
  onConfirm,
  onClose,
}: {
  title: string
  text: string
  detail?: string
  confirmLabel?: string
  danger: boolean
  typedConfirmation?: string
  onConfirm: () => void
  onClose: () => void
}) {
  const { t } = useTranslation('ui')
  const [typed, setTyped] = useState('')
  const ready = !typedConfirmation || typed === typedConfirmation
  const action = confirmLabel ?? t('confirmButton')

  return (
    <Dialog
      open
      size="sm"
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={!ready}
            onClick={() => {
              if (ready) {
                onConfirm()
              }
            }}
          >
            {action}
          </Button>
        </>
      }
    >
      <p>{text}</p>
      {detail ? <p className={styles.detail}>{detail}</p> : null}
      {typedConfirmation ? (
        <Field label={t('confirm.typeName', { name: typedConfirmation })}>
          <Input
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
      ) : null}
    </Dialog>
  )
}
