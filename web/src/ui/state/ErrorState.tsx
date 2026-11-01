import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import { messageForError } from '@/ui/errors/messages'
import styles from './state.module.css'

export function ErrorState({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  const { t } = useTranslation('ui')
  const mapped = messageForError(error) ?? t('state.errorText')
  const requestId = error instanceof ApiError ? error.requestId : undefined
  const showId = Boolean(requestId) && requestId !== undefined && !mapped.includes(requestId)

  return (
    <div className={styles.empty} role="alert" data-state="error">
      <span className={styles.badIcon}>
        <UiIcon name="alert" size={34} />
      </span>
      <h3>{t('state.errorTitle')}</h3>
      <p>{mapped}</p>
      {showId ? <p>{t('state.requestId', { id: requestId ?? '' })}</p> : null}
      {onRetry ? (
        <Button onClick={onRetry}>
          <UiIcon name="refresh" size={16} />
          {t('state.retry')}
        </Button>
      ) : null}
    </div>
  )
}
