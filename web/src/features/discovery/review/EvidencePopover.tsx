import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import type { Candidate } from '../api'
import styles from '../discovery.module.css'

export function EvidencePopover({ candidate }: { candidate: Candidate }) {
  const { t } = useTranslation('discovery')
  const [open, setOpen] = useState(false)
  const id = useId()
  const evidence = candidate.evidence ?? []
  return (
    <span
      className={styles.pop}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false)
      }}
    >
      <Button
        size="sm"
        variant="ghost"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={t('review.evidenceFor', { ip: candidate.ip })}
        onClick={() => setOpen((v) => !v)}
      >
        {t('review.evidence')}
      </Button>
      {open ? (
        <div id={id} className={styles.popBody} role="group" aria-label={t('review.evidenceTitle')}>
          {evidence.length === 0 ? (
            <p className={styles.muted}>{t('review.noEvidence')}</p>
          ) : (
            <ul className={styles.list}>
              {evidence.map((e, index) => (
                <li key={`${e.source}-${index}`}>
                  {e.model
                    ? t('review.evidenceLine', {
                        source: e.source,
                        weight: e.weight,
                        model: e.model,
                      })
                    : t('review.evidenceLineNoModel', { source: e.source, weight: e.weight })}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </span>
  )
}
