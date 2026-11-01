import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Switch } from '@/ui/form/Switch'
import { UiIcon } from '@/ui/icons'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import {
  failedJobsKey,
  fetchFailedJobs,
  fetchJob,
  fetchSchedules,
  retryJob,
  runSchedule,
  schedulesKey,
  toggleSchedule,
  type Job,
  type Schedule,
} from '../api'
import { OwnerOnly, Time, useErrorText } from '../shared'
import styles from '../settings.module.css'

const POLL_MS = 2000

export function JobsPage() {
  return (
    <OwnerOnly>
      <div className={styles.sections}>
        <SchedulesCard />
        <FailedJobsCard />
      </div>
    </OwnerOnly>
  )
}

export function formatEvery(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400} d`
  if (seconds % 3600 === 0) return `${seconds / 3600} h`
  if (seconds % 60 === 0) return `${seconds / 60} min`
  return `${seconds} s`
}

function formatDuration(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`
}

function SchedulesCard() {
  const { t } = useTranslation('settings')
  const query = useQuery({ queryKey: schedulesKey, queryFn: fetchSchedules })
  const [confirming, setConfirming] = useState<Schedule | null>(null)
  const [running, setRunning] = useState<Record<string, string>>({})
  const queryClient = useQueryClient()
  const errorText = useErrorText()

  const run = useMutation({
    mutationFn: (schedule: Schedule) => runSchedule(schedule.name),
    onSuccess: (data, schedule) => {
      setRunning((current) => ({ ...current, [schedule.name]: data.jobId }))
      pushToast('info', t('jobs.started'))
    },
    onError: (error) => pushToast('error', errorText(error)),
  })

  function finished(name: string, job: Job) {
    setRunning((current) => {
      const next = { ...current }
      delete next[name]
      return next
    })
    pushToast(
      job.state === 'succeeded' ? 'success' : 'error',
      job.state === 'succeeded' ? t('jobs.finished') : t('jobs.finishedFailed'),
    )
    void queryClient.invalidateQueries({ queryKey: schedulesKey })
    void queryClient.invalidateQueries({ queryKey: failedJobsKey })
  }

  let body
  if (query.isPending) {
    body = <LoadingSkeleton rows={4} />
  } else if (query.isError) {
    body = <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  } else if (query.data.items.length === 0) {
    body = <EmptyState title={t('jobs.emptySchedules')} text={t('jobs.emptySchedulesText')} />
  } else {
    body = (
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">{t('jobs.schedulesTitle')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('jobs.name')}</th>
              <th scope="col">{t('jobs.kind')}</th>
              <th scope="col">{t('jobs.schedule')}</th>
              <th scope="col">{t('jobs.nextRun')}</th>
              <th scope="col">{t('jobs.lastResult')}</th>
              <th scope="col">{t('jobs.enabled')}</th>
              <th scope="col">{t('jobs.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {query.data.items.map((schedule) => (
              <ScheduleRow
                key={schedule.name}
                schedule={schedule}
                jobId={running[schedule.name]}
                onRun={() => setConfirming(schedule)}
                onFinished={(job) => finished(schedule.name, job)}
              />
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <section className={styles.card} aria-labelledby="schedules-title">
      <h2 id="schedules-title">{t('jobs.schedulesTitle')}</h2>
      <p className={styles.muted}>{t('jobs.intro')}</p>
      {body}
      <ConfirmDialog
        open={confirming !== null}
        title={t('jobs.confirmTitle', { name: confirming?.name ?? '' })}
        text={t('jobs.confirmText')}
        confirmLabel={t('jobs.runNow')}
        onConfirm={() => {
          if (confirming) run.mutate(confirming)
          setConfirming(null)
        }}
        onClose={() => setConfirming(null)}
      />
    </section>
  )
}

function ScheduleRow({
  schedule,
  jobId,
  onRun,
  onFinished,
}: {
  schedule: Schedule
  jobId: string | undefined
  onRun: () => void
  onFinished: (job: Job) => void
}) {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const errorText = useErrorText()
  // The switch moves at once and falls back to the server's answer when the change is refused.
  const [wanted, setWanted] = useState<boolean | null>(null)
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => toggleSchedule(schedule.name, enabled),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: schedulesKey }),
    onError: (error) => pushToast('error', errorText(error)),
    onSettled: () => setWanted(null),
  })

  useQuery({
    queryKey: ['jobs', 'one', jobId],
    enabled: jobId !== undefined,
    queryFn: async () => {
      const job = await fetchJob(jobId ?? '')
      if (job.state !== 'queued' && job.state !== 'running') onFinished(job)
      return job
    },
    refetchInterval: (state) =>
      state.state.data &&
      state.state.data.state !== 'queued' &&
      state.state.data.state !== 'running'
        ? false
        : POLL_MS,
    gcTime: 0,
  })
  const isRunning = jobId !== undefined
  const resultKey = schedule.last_result as keyof typeof resultLabels
  const resultLabels = {
    succeeded: 'jobs.result.succeeded',
    failed: 'jobs.result.failed',
    dead: 'jobs.result.dead',
    running: 'jobs.result.running',
    queued: 'jobs.result.queued',
    cancelled: 'jobs.result.cancelled',
  } as const

  return (
    <tr data-testid={`schedule-${schedule.name}`}>
      <th scope="row">
        <div>{schedule.name}</div>
        <div className={styles.muted}>{schedule.description}</div>
      </th>
      <td>{schedule.kind}</td>
      <td>{t('jobs.everySeconds', { value: formatEvery(schedule.every_seconds) })}</td>
      <td>
        <Time value={schedule.next_run_at} />
      </td>
      <td>
        {isRunning ? (
          <span className={styles.badge} role="status">
            {t('jobs.running')}
          </span>
        ) : schedule.last_run_at ? (
          <>
            <span
              className={`${styles.badge} ${schedule.last_result === 'succeeded' ? styles.badgeOk : styles.badgeBad}`}
            >
              <UiIcon name={schedule.last_result === 'succeeded' ? 'check' : 'alert'} size={13} />
              {resultLabels[resultKey] ? t(resultLabels[resultKey]) : schedule.last_result}
            </span>
            {schedule.last_duration_ms !== null ? (
              <div className={styles.muted}>
                {t('jobs.duration', { value: formatDuration(schedule.last_duration_ms) })}
              </div>
            ) : null}
          </>
        ) : (
          <span className={styles.muted}>{t('jobs.never')}</span>
        )}
      </td>
      <td>
        <Switch
          label={<span className="sr-only">{t('jobs.toggle', { name: schedule.name })}</span>}
          checked={wanted ?? schedule.enabled}
          onChange={(enabled) => {
            setWanted(enabled)
            toggle.mutate(enabled)
          }}
        />
      </td>
      <td>
        <Button
          size="sm"
          loading={isRunning}
          onClick={onRun}
          aria-label={t('jobs.runNowLabel', { name: schedule.name })}
        >
          {isRunning ? t('jobs.running') : t('jobs.runNow')}
        </Button>
      </td>
    </tr>
  )
}

function FailedJobsCard() {
  const { t } = useTranslation('settings')
  const queryClient = useQueryClient()
  const errorText = useErrorText()
  const query = useQuery({ queryKey: failedJobsKey, queryFn: fetchFailedJobs })
  const retry = useMutation({
    mutationFn: retryJob,
    onSuccess: () => {
      pushToast('success', t('jobs.retryQueued'))
      void queryClient.invalidateQueries({ queryKey: failedJobsKey })
      void queryClient.invalidateQueries({ queryKey: schedulesKey })
    },
    onError: (error) => pushToast('error', errorText(error)),
  })

  let body
  if (query.isPending) {
    body = <LoadingSkeleton rows={3} />
  } else if (query.isError) {
    body = <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  } else if (query.data.items.length === 0) {
    body = (
      <EmptyState icon="check" title={t('jobs.emptyFailed')} text={t('jobs.emptyFailedText')} />
    )
  } else {
    body = (
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">{t('jobs.failedTitle')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('jobs.failedKind')}</th>
              <th scope="col">{t('jobs.failedTime')}</th>
              <th scope="col">{t('jobs.attempts')}</th>
              <th scope="col">{t('jobs.error')}</th>
              <th scope="col">{t('jobs.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {query.data.items.map((job) => (
              <tr key={job.id} data-testid={`failed-${job.id}`}>
                <th scope="row">{job.kind}</th>
                <td>
                  <Time value={job.finished_at ?? job.created_at} />
                </td>
                <td>{t('jobs.attemptsValue', { count: job.attempts, max: job.max_attempts })}</td>
                <td>
                  <details className={styles.details}>
                    <summary>{t('jobs.details')}</summary>
                    <pre className={styles.mono}>{job.last_error || t('jobs.noDetails')}</pre>
                  </details>
                </td>
                <td>
                  <Button
                    size="sm"
                    loading={retry.isPending && retry.variables === job.id}
                    onClick={() => retry.mutate(job.id)}
                    aria-label={t('jobs.retryLabel', { kind: job.kind })}
                  >
                    {t('jobs.retry')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <section className={styles.card} aria-labelledby="failed-title">
      <h2 id="failed-title">{t('jobs.failedTitle')}</h2>
      {body}
    </section>
  )
}
