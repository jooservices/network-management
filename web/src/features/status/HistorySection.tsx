import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { StatusBadge, type StatusFlag, type StatusName } from '@/ui/display/StatusBadge'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchStatusHistory, type StatusEvent, type UptimeRange } from './api'
import { LatencyChart } from './LatencyChart'
import { RANGE_MS, RANGES } from './ranges'
import { ARROW, formatSeconds, StatusTime } from './StatusTime'
import styles from './status.module.css'

const STATES = ['online', 'degraded', 'offline', 'unknown', 'maintenance']
const knownState = (s: string): StatusName => (STATES.includes(s) ? (s as StatusName) : 'unknown')
const knownFlags = (flags: string[]): StatusFlag[] =>
  flags.filter((f): f is StatusFlag => f === 'flapping' || f === 'unreachable')

export function HistorySection({ nodeId }: { nodeId: string }) {
  const { t } = useTranslation('status')
  const [range, setRange] = useState<UptimeRange>('24h')
  return (
    <>
      <section className={styles.card} aria-labelledby="timeline-title">
        <div className={styles.cardHead}>
          <h2 id="timeline-title">{t('history.title')}</h2>
          <div className={styles.range} role="group" aria-label={t('history.range')}>
            {RANGES.map((r) => (
              <button
                key={r}
                type="button"
                className={styles.rangeBtn}
                aria-pressed={range === r}
                onClick={() => setRange(r)}
              >
                {t(`history.${r}`)}
              </button>
            ))}
          </div>
        </div>
        <Timeline nodeId={nodeId} range={range} />
      </section>
      <LatencyChart nodeId={nodeId} range={range} />
    </>
  )
}

function Timeline({ nodeId, range }: { nodeId: string; range: UptimeRange }) {
  const { t } = useTranslation('status')
  const [active, setActive] = useState<number | null>(null)
  // The query key holds the range, not the moving "now", so the request is stable between renders.
  const query = useQuery({
    queryKey: ['status', 'node', nodeId, 'history', range],
    queryFn: () => fetchStatusHistory(nodeId, new Date(Date.now() - RANGE_MS[range]), new Date()),
    refetchInterval: 30_000,
  })
  const events = useMemo(() => query.data?.items ?? [], [query.data])
  const clipped = useMemo(() => {
    const to = query.dataUpdatedAt
    const from = to - RANGE_MS[range]
    return events
      .map((e) => {
        const s = Math.max(new Date(e.started_at).getTime(), from)
        const en = Math.min(e.ended_at ? new Date(e.ended_at).getTime() : to, to)
        return { event: e, start: s, end: en }
      })
      .filter((x) => x.end > x.start)
  }, [events, range, query.dataUpdatedAt])

  if (query.isPending) return <LoadingSkeleton rows={2} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />

  const total = clipped.reduce((sum, x) => sum + (x.end - x.start), 0)
  const shown = active === null ? null : clipped[active]
  const incidents = events.filter((e) => ['offline', 'degraded'].includes(e.state))
  return (
    <>
      {clipped.length === 0 ? (
        <p className={styles.muted}>{t('history.noData')}</p>
      ) : (
        <div
          className={styles.timeline}
          role="group"
          aria-label={t('history.timelineLabel', { range: t(`history.${range}`) })}
        >
          {clipped.map((x, i) => (
            <button
              key={`${x.event.started_at}-${i}`}
              type="button"
              className={styles.segment}
              data-state={knownState(x.event.state)}
              style={{
                flexGrow: x.end - x.start,
                flexBasis: `${((x.end - x.start) / total) * 100}%`,
              }}
              aria-label={t('history.segment', {
                state: x.event.state,
                start: new Date(x.start).toISOString(),
                end: x.event.ended_at ? new Date(x.end).toISOString() : t('history.ongoing'),
                duration: formatSeconds(Math.round((x.end - x.start) / 1000)),
              })}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onBlur={() => setActive(null)}
            />
          ))}
        </div>
      )}
      <div className={styles.detail} aria-live="polite" data-testid="timeline-detail">
        {shown ? (
          <>
            <StatusBadge
              status={knownState(shown.event.state)}
              flags={knownFlags(shown.event.flags)}
            />{' '}
            <StatusTime value={new Date(shown.start).toISOString()} /> {ARROW}{' '}
            {shown.event.ended_at ? (
              <StatusTime value={new Date(shown.end).toISOString()} />
            ) : (
              t('history.ongoing')
            )}{' '}
            {t('history.detailLine', {
              duration: formatSeconds(Math.round((shown.end - shown.start) / 1000)),
              reason: shown.event.reason_text ? `, ${shown.event.reason_text}` : '',
            })}
          </>
        ) : (
          t('history.hoverHint')
        )}
      </div>
      <h3>{t('history.incidents')}</h3>
      {incidents.length === 0 ? (
        <EmptyState title={t('history.noIncidents')} icon="check" />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{t('history.state')}</th>
                <th scope="col">{t('history.start')}</th>
                <th scope="col">{t('history.duration')}</th>
                <th scope="col">{t('history.reason')}</th>
              </tr>
            </thead>
            <tbody>
              {incidents.map((e: StatusEvent) => (
                <tr key={e.started_at}>
                  <td>
                    <StatusBadge status={knownState(e.state)} flags={knownFlags(e.flags)} />
                  </td>
                  <td>
                    <StatusTime value={e.started_at} />
                  </td>
                  <td>{e.ended_at ? formatSeconds(e.duration_seconds) : t('history.ongoing')}</td>
                  <td>{e.reason_text || e.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
