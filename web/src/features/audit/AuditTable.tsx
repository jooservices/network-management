import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { summarize, type AuditEntry } from './api'
import local from './audit.module.css'

export function actorLabel(entry: AuditEntry, system: string): string {
  return entry.actor_type === 'system' ? system : entry.actor_name || entry.actor_id
}

export function AuditTable({
  entries,
  onOpen,
}: {
  entries: readonly AuditEntry[]
  onOpen: (entry: AuditEntry) => void
}) {
  const { t } = useTranslation('audit')
  return (
    <div className={styles.scroll}>
      <table className={styles.table}>
        <caption className="sr-only">{t('title')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('columns.time')}</th>
            <th scope="col">{t('columns.actor')}</th>
            <th scope="col">{t('columns.action')}</th>
            <th scope="col">{t('columns.target')}</th>
            <th scope="col" className={styles.hideNarrow}>
              {t('columns.summary')}
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr
              key={entry.id}
              className={styles.rowOpen}
              data-audit-id={entry.id}
              tabIndex={0}
              onClick={() => onOpen(entry)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onOpen(entry)
                }
              }}
            >
              <td className={styles.nowrap}>
                <TimeDisplay value={entry.at} mode="absolute" />
              </td>
              <td>{actorLabel(entry, t('system'))}</td>
              <td className={`${styles.mono} ${local.rowAction}`}>{entry.action}</td>
              <td>{entry.target_name || entry.target_id}</td>
              <td className={`${local.summary} ${styles.hideNarrow}`}>{summarize(entry.detail)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
