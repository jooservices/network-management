import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Dialog } from '@/ui/overlay/Dialog'
import type { Candidate } from '../api'
import { problemText } from '../errors'
import styles from '../discovery.module.css'

export type BulkOutcome = {
  done: Candidate[]
  failed: Array<{ candidate: Candidate; message: string }>
}

// Up to 200 rows; each call is its own request so one failure never hides the others.
export async function runBulk(
  rows: readonly Candidate[],
  action: (candidate: Candidate) => Promise<void>,
): Promise<BulkOutcome> {
  const outcome: BulkOutcome = { done: [], failed: [] }
  for (const candidate of rows.slice(0, 200)) {
    try {
      await action(candidate)
      outcome.done.push(candidate)
    } catch (error) {
      outcome.failed.push({ candidate, message: problemText(error) })
    }
  }
  return outcome
}

export function BulkResult({ outcome, onClose }: { outcome: BulkOutcome; onClose: () => void }) {
  const { t } = useTranslation('discovery')
  return (
    <Dialog
      open
      title={t('review.bulk.title')}
      onClose={onClose}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('common.done')}
        </Button>
      }
    >
      <p role="status">
        {t('review.bulk.summary', { done: outcome.done.length, failed: outcome.failed.length })}
      </p>
      {outcome.failed.length > 0 ? (
        <ul className={styles.list}>
          {outcome.failed.map((f) => (
            <li key={f.candidate.id}>
              {t('review.bulk.failedRow', { ip: f.candidate.ip, message: f.message })}
            </li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  )
}
