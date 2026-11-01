import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { useTopic } from '@/realtime/RealtimeProvider'
import type { RealtimeEvent } from '@/realtime/protocol'
import { cancelRun, fetchRun, fetchTargets, keys, type Run, type RunState } from '../../api'
import { problemText } from '../../errors'
import { durationText, formatWhen } from '../../format'
import { useReason, useTimeZone } from '../../hooks'
import { Callout, LiveBanner } from '../../shared'
import { RunHosts } from '../history/RunHosts'
import { RunStatePill } from '../RunStatePill'
import styles from '../../discovery.module.css'

const phases = ['sweep', 'snmp', 'identify', 'fingerprint', 'merge'] as const
const finalStates: readonly RunState[] = ['succeeded', 'failed', 'cancelled', 'interrupted']
const bannerTone: Record<string, 'ok' | 'bad' | 'warn' | 'info'> = {
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'info',
  interrupted: 'warn',
}

type ProgressEvent = Partial<Run> & { run_id?: string; done?: boolean }

export function isFinal(state: RunState): boolean {
  return finalStates.includes(state)
}

export function RunPage({ runId }: { runId: string }) {
  const { t } = useTranslation('discovery')
  const queryClient = useQueryClient()
  const reason = useReason()
  const timeZone = useTimeZone()
  const [confirming, setConfirming] = useState(false)

  const run = useQuery({
    queryKey: keys.run(runId),
    queryFn: () => fetchRun(runId),
    // Polling is the fallback for the socket; the topic below makes updates arrive sooner.
    refetchInterval: (query) => {
      const state = query.state.data?.state
      return state && isFinal(state) ? false : 2000
    },
  })
  const targets = useQuery({ queryKey: keys.targets, queryFn: fetchTargets })

  useTopic<ProgressEvent>(
    `discovery.run.${runId}`,
    useCallback(
      (event: RealtimeEvent<ProgressEvent>) => {
        const data = event.data
        queryClient.setQueryData<Run>(keys.run(runId), (current) => {
          if (!current) return current
          const patch: Partial<Run> = { ...data }
          delete (patch as { run_id?: string }).run_id
          delete (patch as { done?: boolean }).done
          return { ...current, ...patch }
        })
        if (data.done) {
          void queryClient.invalidateQueries({ queryKey: keys.run(runId) })
          void queryClient.invalidateQueries({ queryKey: keys.hosts(runId) })
        }
      },
      [queryClient, runId],
    ),
  )

  const cancel = useMutation({
    mutationFn: () => cancelRun(runId),
    onSuccess: (updated) => {
      setConfirming(false)
      queryClient.setQueryData(keys.run(runId), updated)
      pushToast('info', t('runs.live.cancelled'))
      void queryClient.invalidateQueries({ queryKey: keys.hosts(runId) })
    },
    onError: (error) => {
      setConfirming(false)
      pushToast('error', problemText(error))
      void queryClient.invalidateQueries({ queryKey: keys.run(runId) })
    },
  })

  if (run.isPending) return <LoadingSkeleton rows={6} />
  if (run.isError) return <ErrorState error={run.error} onRetry={() => void run.refetch()} />

  const data = run.data
  const live = !isFinal(data.state)
  const target = targets.data?.find((x) => x.id === data.target_id)
  const found = data.hosts_alive
  const percent = live ? data.progress : 100
  const phaseIndex = data.phase ? phases.indexOf(data.phase as (typeof phases)[number]) : -1
  const stats: Array<[string, number]> = [
    [t('runs.live.found'), found],
    [t('runs.live.new'), data.hosts_new],
    [t('runs.live.updated'), data.hosts_updated],
    [t('runs.live.queued'), data.hosts_queued],
    [t('runs.live.errors'), data.hosts_errors],
  ]

  return (
    <div className={styles.page}>
      <LiveBanner />
      <div className={styles.head}>
        <div>
          <p>
            <Link to="/discovery" search={{ tab: 'runs' }} className={styles.link}>
              {t('runs.live.back')}
            </Link>
          </p>
          <h2>{t('runs.live.title', { name: target?.name ?? t('runs.live.unknownTarget') })}</h2>
          <p className={styles.sub}>
            {t('runs.live.startedBy', {
              when: formatWhen(data.started_at, timeZone),
              trigger: data.trigger.startsWith('token:')
                ? t('runs.trigger.token')
                : data.trigger === 'schedule'
                  ? t('runs.trigger.schedule')
                  : t('runs.trigger.user'),
            })}
          </p>
        </div>
        <div className={styles.row}>
          <RunStatePill state={data.state} />
          {live ? (
            <Button
              variant="danger"
              disabledReason={reason('discovery.run')}
              loading={cancel.isPending}
              onClick={() => setConfirming(true)}
            >
              {t('runs.live.cancel')}
            </Button>
          ) : null}
        </div>
      </div>

      {live ? null : (
        <Callout
          tone={bannerTone[data.state] ?? 'info'}
          icon={data.state === 'succeeded' ? 'check' : 'alert'}
          role="status"
        >
          <strong>{t(`runs.banner.${data.state}`)}</strong>{' '}
          {t('runs.banner.summary', {
            count: found,
            duration: durationText(data.duration_seconds),
          })}
        </Callout>
      )}

      <section className={styles.card} aria-label={t('runs.live.progressLabel')}>
        <div
          className={`${styles.progress} ${percent === undefined ? styles.progressBusy : ''}`}
          role="progressbar"
          aria-label={t('runs.live.progressLabel')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={percent === undefined ? t('runs.live.working') : undefined}
        >
          <i style={percent === undefined ? undefined : { width: `${percent}%` }} />
        </div>
        <ol className={styles.phases} aria-label={t('runs.live.phases')}>
          {phases.map((phase, index) => (
            <li key={phase} aria-current={live && index === phaseIndex ? 'step' : undefined}>
              {t(`runs.phase.${phase}`)}
            </li>
          ))}
        </ol>
        <p className="sr-only" aria-live="polite">
          {t('runs.live.announce', { count: found })}
        </p>
        <dl className={styles.stats}>
          {stats.map(([label, value]) => (
            <div key={label} className={styles.stat}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {data.warnings.length > 0 ? (
        <Callout tone="warn" icon="alert">
          <strong>{t('runs.warnings')}</strong>
          <ul className={styles.list}>
            {data.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Callout>
      ) : null}

      <RunHosts runId={runId} live={live} />

      <ConfirmDialog
        open={confirming}
        title={t('runs.live.cancelTitle')}
        text={t('runs.live.cancelText')}
        confirmLabel={t('runs.live.cancelConfirm')}
        danger
        onConfirm={() => cancel.mutate()}
        onClose={() => setConfirming(false)}
      />
    </div>
  )
}
