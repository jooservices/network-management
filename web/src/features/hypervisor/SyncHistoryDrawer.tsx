import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import discovery from '@/features/discovery/discovery.module.css'
import { formatWhen } from '@/features/discovery/format'
import { useTimeZone } from '@/features/discovery/hooks'
import { Pill } from '@/features/discovery/shared'
import { Drawer } from '@/ui/overlay/Drawer'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchHistory, keys, type Connection } from './api'

export function SyncHistoryDrawer({
  connection,
  onClose,
}: {
  connection: Connection
  onClose: () => void
}) {
  const { t } = useTranslation('hypervisor')
  const timeZone = useTimeZone()
  const history = useQuery({
    queryKey: keys.history(connection.id),
    queryFn: () => fetchHistory(connection.id),
  })
  let body
  if (history.isPending) body = <LoadingSkeleton rows={4} />
  else if (history.isError)
    body = <ErrorState error={history.error} onRetry={() => void history.refetch()} />
  else if (history.data.length === 0)
    body = <EmptyState icon="refresh" title={t('history.empty')} />
  else {
    body = (
      <div className={discovery.tableWrap}>
        <table className={discovery.table}>
          <caption className="sr-only">{t('history.caption', { name: connection.name })}</caption>
          <thead>
            <tr>
              <th scope="col">{t('history.when')}</th>
              <th scope="col">{t('history.result')}</th>
              <th scope="col">{t('history.diff')}</th>
            </tr>
          </thead>
          <tbody>
            {history.data.map((run, index) => (
              <tr key={`${run.started_at}-${index}`}>
                <th scope="row">{formatWhen(run.started_at, timeZone)}</th>
                <td>
                  <Pill
                    tone={run.status === 'ok' ? 'ok' : 'bad'}
                    icon={run.status === 'ok' ? 'check' : 'alert'}
                  >
                    {run.status === 'ok' ? t('status.ok') : t('status.failed')}
                  </Pill>
                  {run.error ? (
                    <div className={`${discovery.muted} ${discovery.small}`}>{run.error}</div>
                  ) : null}
                </td>
                <td className={discovery.small}>
                  {t('history.counts', {
                    created: run.created,
                    updated: run.updated,
                    gone: run.missing,
                    unchanged: Math.max(0, run.vms_seen - run.created - run.updated),
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }
  return (
    <Drawer open title={t('history.title', { name: connection.name })} onClose={onClose}>
      {body}
    </Drawer>
  )
}
