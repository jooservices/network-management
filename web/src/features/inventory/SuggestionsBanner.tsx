import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import type { InventorySuggestion } from './api'
import styles from './inventory.module.css'

export function SuggestionsBanner({
  suggestions,
  canEdit,
  pending,
  onDecision,
}: {
  suggestions: InventorySuggestion[]
  canEdit: boolean
  pending: boolean
  onDecision: (id: string, decision: 'accept' | 'dismiss') => void
}) {
  const { t } = useTranslation(['inventory', 'ui'])
  return (
    <section className={styles.suggestions} aria-label={t('suggestions.title')}>
      <h2>{t('suggestions.title')}</h2>
      {suggestions.map((suggestion) => (
        <div className={styles.suggestionRow} key={suggestion.id}>
          <p>
            {t('suggestions.found', {
              field: suggestion.field,
              value: suggestion.suggestedValue,
              current: suggestion.currentValue,
            })}
          </p>
          <div className={styles.actions}>
            <Button
              size="sm"
              variant="primary"
              disabled={pending}
              disabledReason={canEdit ? undefined : 'inventory.write'}
              onClick={() => onDecision(suggestion.id, 'accept')}
            >
              {t('suggestions.accept')}
            </Button>
            <Button
              size="sm"
              disabled={pending}
              disabledReason={canEdit ? undefined : 'inventory.write'}
              onClick={() => onDecision(suggestion.id, 'dismiss')}
            >
              {t('suggestions.dismiss')}
            </Button>
          </div>
        </div>
      ))}
    </section>
  )
}
