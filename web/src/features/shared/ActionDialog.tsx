import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Dialog } from '@/ui/overlay/Dialog'
import styles from './admin.module.css'

// A confirmation that stays open and shows the server's plain-language refusal inside the dialog.
export function ActionDialog({
  title,
  text,
  confirmLabel,
  danger = false,
  typedConfirmation,
  pending = false,
  error,
  onConfirm,
  onClose,
}: {
  title: string
  text: string
  confirmLabel: string
  danger?: boolean
  typedConfirmation?: string
  pending?: boolean
  error?: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const { t } = useTranslation('ui')
  const [typed, setTyped] = useState('')
  const ready = !typedConfirmation || typed === typedConfirmation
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
            loading={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <p>{text}</p>
        {typedConfirmation ? (
          <Field label={t('confirm.typeName', { name: typedConfirmation })}>
            <Input value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
          </Field>
        ) : null}
        {error ? (
          <p role="alert" className={`${styles.callout} ${styles.badBox}`}>
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
