import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { Button } from '@/ui/form/Button'
import { CopyButton } from '@/ui/form/CopyButton'
import { UiIcon } from '@/ui/icons'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'

// The token value exists only in this component's props. Closing by Escape or the X asks first; "I have copied it" is the person saying so.
export function TokenResultDialog({ value, onClose }: { value: string; onClose: () => void }) {
  const { t } = useTranslation('tokens')
  const [asking, setAsking] = useState(false)
  const example = `curl -H "Authorization: Bearer ${value}" ${window.location.origin}/api/v1/me`

  if (asking) {
    return (
      <ConfirmDialog
        open
        danger
        title={t('result.confirmTitle')}
        text={t('result.confirmText')}
        confirmLabel={t('result.confirmClose')}
        onConfirm={onClose}
        onClose={() => setAsking(false)}
      />
    )
  }
  return (
    <Dialog
      open
      size="lg"
      closeOnBackdrop={false}
      title={t('result.title')}
      onClose={() => setAsking(true)}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('result.done')}
        </Button>
      }
    >
      <div className={styles.stack}>
        <p className={`${styles.callout} ${styles.warnBox}`} role="alert">
          <UiIcon name="alert" />
          <span>{t('result.warning')}</span>
        </p>
        <div className={styles.copyBox}>
          <code aria-label={t('result.label')} data-testid="token-value">
            {value}
          </code>
          <CopyButton value={value} label={t('result.copy')} />
        </div>
        <div>
          <strong>{t('result.example')}</strong>
          <pre className={`${styles.mono} ${styles.callout}`} style={{ overflowX: 'auto' }}>
            {example}
          </pre>
        </div>
      </div>
    </Dialog>
  )
}
