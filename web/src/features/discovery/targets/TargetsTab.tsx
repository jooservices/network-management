import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Switch } from '@/ui/form/Switch'
import { UiIcon } from '@/ui/icons'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import {
  deleteTarget,
  fetchSuggestions,
  fetchTargetRuns,
  fetchTargets,
  keys,
  runTarget,
  saveTarget,
  type Run,
  type Target,
} from '../api'
import { problemText } from '../errors'
import { formatWhen, scheduleWords } from '../format'
import { useReason, useTimeZone } from '../hooks'
import { Callout, LiveBanner, Pill } from '../shared'
import { RunStatePill } from '../runs/RunStatePill'
import { TargetForm } from './TargetForm'
import styles from '../discovery.module.css'

type FormState = { target?: Target; cidr?: string } | null

export function TargetsTab({ onOpenRun }: { onOpenRun: (id: string) => void }) {
  const { t } = useTranslation('discovery')
  const queryClient = useQueryClient()
  const reason = useReason()
  const timeZone = useTimeZone()
  const [form, setForm] = useState<FormState>(null)
  const [removing, setRemoving] = useState<Target | null>(null)
  const [busyRun, setBusyRun] = useState<{ targetId: string; runId?: string } | null>(null)

  const targets = useQuery({ queryKey: keys.targets, queryFn: fetchTargets })
  const suggestions = useQuery({ queryKey: keys.suggestions, queryFn: fetchSuggestions })
  const runQueries = useQueries({
    queries: (targets.data ?? []).map((target) => ({
      queryKey: keys.runsOf(target.id),
      queryFn: () => fetchTargetRuns(target.id),
      refetchInterval: 5000,
    })),
  })
  const lastRun = new Map<string, Run | undefined>(
    (targets.data ?? []).map((target, index) => [target.id, runQueries[index]?.data?.[0]]),
  )

  const start = useMutation({
    mutationFn: (target: Target) => runTarget(target.id),
    onSuccess: (run, target) => {
      setBusyRun(null)
      pushToast('success', t('targets.scanStarted'))
      void queryClient.invalidateQueries({ queryKey: keys.runsOf(target.id) })
      onOpenRun(run.id)
    },
    onError: (error, target) => {
      if (error instanceof ApiError && error.code === 'run_in_progress') {
        const running = lastRun.get(target.id)
        setBusyRun({
          targetId: target.id,
          runId: running?.state === 'running' ? running.id : undefined,
        })
        void queryClient.invalidateQueries({ queryKey: keys.runsOf(target.id) })
        return
      }
      pushToast('error', problemText(error))
    },
  })

  const toggle = useMutation({
    mutationFn: ({ target, enabled }: { target: Target; enabled: boolean }) =>
      saveTarget({ enabled }, target),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.targets }),
    onError: (error) => pushToast('error', problemText(error)),
  })

  const remove = useMutation({
    mutationFn: (target: Target) => deleteTarget(target.id),
    onSuccess: () => {
      setRemoving(null)
      pushToast('success', t('targets.deleted'))
      void queryClient.invalidateQueries({ queryKey: keys.targets })
      void queryClient.invalidateQueries({ queryKey: keys.suggestions })
    },
    onError: (error) => {
      setRemoving(null)
      pushToast('error', problemText(error))
    },
  })

  const manage = reason('discovery.manage')
  const run = reason('discovery.run')
  const suggestionChips = (suggestions.data ?? []).map((s) => (
    <button
      key={s.cidr}
      type="button"
      className={styles.chip}
      disabled={Boolean(manage)}
      onClick={() => setForm({ cidr: s.cidr })}
    >
      {t('targets.form.suggested', { cidr: s.cidr })}
    </button>
  ))

  let body
  if (targets.isPending) {
    body = <LoadingSkeleton rows={5} />
  } else if (targets.isError) {
    body = <ErrorState error={targets.error} onRetry={() => void targets.refetch()} />
  } else if (targets.data.length === 0) {
    body = (
      <EmptyState
        icon="scan"
        title={t('targets.emptyTitle')}
        text={t('targets.emptyText')}
        action={
          <>
            <Button variant="primary" disabledReason={manage} onClick={() => setForm({})}>
              {t('targets.add')}
            </Button>
            {suggestionChips.length > 0 ? (
              <div className={styles.chips}>{suggestionChips}</div>
            ) : null}
          </>
        }
      />
    )
  } else {
    body = (
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <caption className="sr-only">{t('targets.caption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('targets.col.name')}</th>
              <th scope="col">{t('targets.col.cidrs')}</th>
              <th scope="col" className={styles.hideNarrow}>
                {t('targets.col.zone')}
              </th>
              <th scope="col">{t('targets.col.schedule')}</th>
              <th scope="col" className={styles.hideNarrow}>
                {t('targets.col.next')}
              </th>
              <th scope="col">{t('targets.col.last')}</th>
              <th scope="col">{t('targets.col.enabled')}</th>
              <th scope="col">
                <span className="sr-only">{t('targets.col.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {targets.data.map((target) => {
              const last = lastRun.get(target.id)
              const running = last?.state === 'running' || last?.state === 'queued'
              return (
                <tr key={target.id}>
                  <th scope="row">{target.name}</th>
                  <td>
                    <span className={styles.chips}>
                      {target.cidrs.map((c) => (
                        <span key={c} className={styles.chip}>
                          {c}
                        </span>
                      ))}
                    </span>
                  </td>
                  <td className={`${styles.hideNarrow} ${styles.nowrap}`}>{target.zone}</td>
                  <td>{scheduleWords(target.schedule_kind, target.every_minutes, target.cron)}</td>
                  <td className={styles.hideNarrow}>
                    {target.enabled && target.next_run_at
                      ? formatWhen(target.next_run_at, timeZone)
                      : t('targets.noNext')}
                  </td>
                  <td>
                    {last ? (
                      <span className={styles.row}>
                        <RunStatePill state={last.state} />
                        <span className={`${styles.muted} ${styles.small}`}>
                          {t('targets.lastCounts', {
                            alive: last.hosts_alive,
                            errors: last.hosts_errors,
                          })}
                        </span>
                        <Link to="/discovery" search={{ run: last.id }} className={styles.link}>
                          {t('targets.openRun')}
                        </Link>
                      </span>
                    ) : (
                      <span className={styles.muted}>{t('targets.neverRun')}</span>
                    )}
                  </td>
                  <td>
                    <Switch
                      label={
                        <>
                          <span aria-hidden="true">{t('targets.col.enabled')}</span>
                          <span className="sr-only">
                            {t('targets.enabledFor', { name: target.name })}
                          </span>
                        </>
                      }
                      checked={target.enabled}
                      disabledReason={manage}
                      onChange={(enabled) => toggle.mutate({ target, enabled })}
                    />
                  </td>
                  <td className={styles.actions}>
                    <span className={styles.cellActions}>
                      <Button
                        size="sm"
                        variant="primary"
                        disabledReason={run}
                        loading={start.isPending && start.variables?.id === target.id}
                        disabled={running}
                        aria-label={t('targets.runNowFor', { name: target.name })}
                        onClick={() => start.mutate(target)}
                      >
                        {t('targets.runNow')}
                      </Button>
                      <Button
                        size="sm"
                        disabledReason={manage}
                        aria-label={t('targets.editFor', { name: target.name })}
                        onClick={() => setForm({ target })}
                      >
                        {t('targets.edit')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabledReason={manage}
                        aria-label={t('targets.deleteFor', { name: target.name })}
                        onClick={() => setRemoving(target)}
                      >
                        <UiIcon name="x" size={14} />
                        {t('targets.delete')}
                      </Button>
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
  }

  const busyTarget = busyRun ? targets.data?.find((x) => x.id === busyRun.targetId) : undefined
  return (
    <div className={styles.page}>
      <LiveBanner />
      <div className={styles.rowBetween}>
        <h2>{t('targets.title')}</h2>
        {targets.data && targets.data.length > 0 ? (
          <Button variant="primary" disabledReason={manage} onClick={() => setForm({})}>
            <UiIcon name="scan" size={16} />
            {t('targets.add')}
          </Button>
        ) : null}
      </div>
      {busyRun ? (
        <Callout tone="warn" icon="alert" role="alert">
          <span>{t('targets.alreadyRunning')}</span>{' '}
          {busyRun.runId ? (
            <Link to="/discovery" search={{ run: busyRun.runId }} className={styles.link}>
              {t('targets.openRunningScan', { name: busyTarget?.name ?? '' })}
            </Link>
          ) : null}
        </Callout>
      ) : null}
      {body}
      {targets.data && targets.data.length > 0 && suggestionChips.length > 0 ? (
        <div className={styles.chips} role="group" aria-label={t('targets.form.suggestions')}>
          {suggestionChips}
        </div>
      ) : null}
      {targets.data && targets.data.length > 0 && manage ? (
        <Pill tone="muted" icon="lock">
          {t('targets.readOnly')}
        </Pill>
      ) : null}
      {form ? (
        <TargetForm target={form.target} initialCidr={form.cidr} onClose={() => setForm(null)} />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        danger
        title={t('targets.deleteTitle', { name: removing?.name ?? '' })}
        text={t('targets.deleteText')}
        confirmLabel={t('targets.delete')}
        onConfirm={() => removing && remove.mutate(removing)}
        onClose={() => setRemoving(null)}
      />
    </div>
  )
}
