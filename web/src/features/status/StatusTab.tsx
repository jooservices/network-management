import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { StatusBadge, type StatusFlag, type StatusName } from '@/ui/display/StatusBadge'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchNodeStatusDetail, fetchUptime, statusKey, type UptimeRange } from './api'
import { ChecksPanel } from './ChecksPanel'
import { HistorySection } from './HistorySection'
import { MaintenancePanel } from './MaintenancePanel'
import { RANGES } from './ranges'
import { StatusTime } from './StatusTime'
import styles from './status.module.css'

const STATES = ['online', 'degraded', 'offline', 'unknown', 'maintenance']

export function StatusTab({ node }: { node: { id: string; zone: string; tags: string[] } }) {
  const { t } = useTranslation('status')
  const query = useQuery({
    queryKey: statusKey(node.id),
    queryFn: () => fetchNodeStatusDetail(node.id),
    refetchInterval: 15_000,
  })
  const uptime = useQuery({
    queryKey: ['status', 'uptime', node.id],
    queryFn: () => fetchUptime([node.id]),
    refetchInterval: 60_000,
  })
  if (query.isPending) return <LoadingSkeleton rows={4} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const s = query.data
  const state = (STATES.includes(s.state) ? s.state : 'unknown') as StatusName
  const flags = s.flags.filter((f): f is StatusFlag => f === 'flapping' || f === 'unreachable')
  const values = uptime.data?.items[node.id]
  return (
    <div className={styles.tab}>
      <section className={styles.card} aria-labelledby="state-title">
        <div className={styles.cardHead}>
          <h2 id="state-title">{t('summary.title')}</h2>
        </div>
        <div className={styles.summary}>
          <StatusBadge status={state} flags={flags} />
          <span data-testid="status-reason">{s.reason_text || t('summary.noReason')}</span>
          <span className={styles.muted}>
            {t('summary.since')} <StatusTime value={s.since} />
          </span>
          <span className={styles.muted}>
            {t('summary.lastCheckLine')}{' '}
            {s.last_check_at ? (
              <StatusTime value={s.last_check_at} mode="relative" />
            ) : (
              t('summary.never')
            )}
          </span>
        </div>
      </section>
      <section className={styles.card} aria-labelledby="uptime-title">
        <div className={styles.cardHead}>
          <h2 id="uptime-title">{t('uptime.title')}</h2>
        </div>
        {uptime.isError ? (
          <ErrorState error={uptime.error} onRetry={() => void uptime.refetch()} />
        ) : (
          <div className={styles.uptimeRow}>
            {RANGES.map((r: UptimeRange) => {
              const v = values?.[r]
              return (
                <div key={r} className={styles.uptimeCell} data-testid={`uptime-${r}`}>
                  <span className={styles.muted}>{t(`uptime.${r}`)}</span>
                  <strong>
                    {uptime.isPending
                      ? '…'
                      : v === null || v === undefined
                        ? t('uptime.none')
                        : `${v.toFixed(2)}%`}
                  </strong>
                </div>
              )
            })}
          </div>
        )}
      </section>
      <ChecksPanel nodeId={node.id} checks={s.checks} />
      <HistorySection nodeId={node.id} />
      <MaintenancePanel node={node} />
    </div>
  )
}
