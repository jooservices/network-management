import { useQueries, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Field } from '@/ui/form/field'
import { Select } from '@/ui/form/Select'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchTargetRuns, fetchTargets, keys, type Run } from '../../api'
import { durationText, formatWhen } from '../../format'
import { useTimeZone } from '../../hooks'
import { LiveBanner } from '../../shared'
import { RunStatePill } from '../RunStatePill'
import styles from '../../discovery.module.css'

const states = ['running', 'succeeded', 'failed', 'cancelled', 'interrupted'] as const

export function RunsTab({ onAddNetwork }: { onAddNetwork: () => void }) {
  const { t } = useTranslation('discovery')
  const timeZone = useTimeZone()
  const [targetFilter, setTargetFilter] = useState('')
  const [stateFilter, setStateFilter] = useState('')
  const targets = useQuery({ queryKey: keys.targets, queryFn: fetchTargets })
  // The server lists runs per target; the history merges them, newest first.
  const perTarget = useQueries({
    queries: (targets.data ?? []).map((target) => ({
      queryKey: keys.runsOf(target.id),
      queryFn: () => fetchTargetRuns(target.id),
    })),
  })

  const rows = useMemo(() => {
    const all: Run[] = perTarget.flatMap((q) => q.data ?? [])
    return all
      .filter((r) => !targetFilter || r.target_id === targetFilter)
      .filter((r) => !stateFilter || r.state === stateFilter)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
  }, [perTarget, targetFilter, stateFilter])

  if (targets.isPending) return <LoadingSkeleton rows={5} />
  if (targets.isError)
    return <ErrorState error={targets.error} onRetry={() => void targets.refetch()} />
  const failed = perTarget.find((q) => q.isError)
  if (failed) return <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
  if (perTarget.some((q) => q.isPending)) return <LoadingSkeleton rows={5} />

  const nameOf = (id?: string) =>
    targets.data.find((x) => x.id === id)?.name ?? t('runs.live.unknownTarget')
  const none = perTarget.every((q) => (q.data ?? []).length === 0)

  return (
    <div className={styles.page}>
      <LiveBanner />
      <div className={styles.filters}>
        <Field label={t('runs.history.filterTarget')}>
          <Select
            value={targetFilter}
            onChange={(e) => setTargetFilter(e.target.value)}
            options={[
              { value: '', label: t('runs.history.allTargets') },
              ...targets.data.map((x) => ({ value: x.id, label: x.name })),
            ]}
          />
        </Field>
        <Field label={t('runs.history.filterState')}>
          <Select
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
            options={[
              { value: '', label: t('runs.history.allStates') },
              ...states.map((s) => ({ value: s, label: t(`runs.state.${s}`) })),
            ]}
          />
        </Field>
      </div>
      {none ? (
        <EmptyState
          icon="scan"
          title={t('runs.history.emptyTitle')}
          text={
            targets.data.length === 0
              ? t('runs.history.emptyNoTargets')
              : t('runs.history.emptyText')
          }
          action={
            targets.data.length === 0 ? (
              <button type="button" className={styles.link} onClick={onAddNetwork}>
                {t('targets.add')}
              </button>
            ) : (
              <Link to="/discovery" search={{ tab: 'targets' }} className={styles.link}>
                {t('runs.history.goTargets')}
              </Link>
            )
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          icon="scan"
          title={t('runs.history.noMatchTitle')}
          text={t('runs.history.noMatchText')}
        />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{t('runs.history.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('runs.history.target')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('runs.history.trigger')}
                </th>
                <th scope="col">{t('runs.history.state')}</th>
                <th scope="col">{t('runs.history.started')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('runs.history.duration')}
                </th>
                <th scope="col">{t('runs.history.counts')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <th scope="row">
                    <Link to="/discovery" search={{ run: r.id }} className={styles.link}>
                      {nameOf(r.target_id)}
                    </Link>
                  </th>
                  <td className={styles.hideNarrow}>
                    {r.trigger.startsWith('token:')
                      ? t('runs.trigger.token')
                      : r.trigger === 'schedule'
                        ? t('runs.trigger.schedule')
                        : t('runs.trigger.user')}
                  </td>
                  <td>
                    <RunStatePill state={r.state} />
                  </td>
                  <td>{formatWhen(r.started_at, timeZone)}</td>
                  <td className={styles.hideNarrow}>{durationText(r.duration_seconds)}</td>
                  <td className={styles.small}>
                    {t('runs.history.countsLine', {
                      alive: r.hosts_alive,
                      created: r.hosts_new,
                      updated: r.hosts_updated,
                      queued: r.hosts_queued,
                      unrecognised: r.hosts_unrecognised,
                      ignored: r.hosts_ignored,
                      errors: r.hosts_errors,
                    })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
