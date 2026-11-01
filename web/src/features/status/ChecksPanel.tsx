import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Input } from '@/ui/form/Input'
import { Switch } from '@/ui/form/Switch'
import { EmptyState } from '@/ui/state/EmptyState'
import { updateCheck, statusKey, type CheckChange, type NodeCheck } from './api'
import { StatusTime } from './StatusTime'
import styles from './status.module.css'

export function ChecksPanel({ nodeId, checks }: { nodeId: string; checks: NodeCheck[] }) {
  const { t } = useTranslation(['status', 'errors'])
  const { can } = usePermissions()
  const queryClient = useQueryClient()
  const writable = can('node.write')
  const reason = writable ? undefined : 'inventory.write'
  const save = useMutation({
    mutationFn: (vars: { check: NodeCheck; change: CheckChange }) =>
      updateCheck(nodeId, vars.check.kind, vars.check.port, vars.change),
    onSuccess: (data) => {
      queryClient.setQueryData(statusKey(nodeId), data)
      pushToast('success', t('checks.updated'))
    },
    onError: (error) =>
      pushToast('error', messageForError(error) ?? t('generic', { ns: 'errors' })),
  })

  if (checks.length === 0) {
    return (
      <section className={styles.card} aria-labelledby="checks-title">
        <div className={styles.cardHead}>
          <h2 id="checks-title">{t('checks.title')}</h2>
        </div>
        <EmptyState title={t('checks.empty')} text="" />
      </section>
    )
  }
  return (
    <section className={styles.card} aria-labelledby="checks-title">
      <div className={styles.cardHead}>
        <h2 id="checks-title">{t('checks.title')}</h2>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t('checks.kind')}</th>
              <th scope="col">{t('checks.result')}</th>
              <th scope="col">{t('checks.latency')}</th>
              <th scope="col">{t('checks.interval')}</th>
              <th scope="col">{t('checks.critical')}</th>
              <th scope="col">{t('checks.enabled')}</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((check) => (
              <CheckRow
                key={`${check.kind}:${check.port}`}
                check={check}
                reason={reason}
                busy={save.isPending}
                onChange={(change) => save.mutate({ check, change })}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function checkName(check: NodeCheck, t: (k: string, o?: object) => string): string {
  return t(`checks.${check.kind}`, { port: check.port })
}

function CheckRow({
  check,
  reason,
  busy,
  onChange,
}: {
  check: NodeCheck
  reason: string | undefined
  busy: boolean
  onChange: (change: CheckChange) => void
}) {
  const { t } = useTranslation('status')
  const name = checkName(check, t as never)
  const [draft, setDraft] = useState(
    check.interval_seconds === null ? '' : String(check.interval_seconds),
  )
  const [error, setError] = useState<string>()
  const original = check.interval_seconds === null ? '' : String(check.interval_seconds)

  function saveInterval() {
    const n = Number(draft)
    if (!Number.isInteger(n) || n < 10 || n > 600) {
      setError(t('checks.intervalRange'))
      return
    }
    setError(undefined)
    onChange({ interval_seconds: n })
  }

  let result = t('checks.notRun')
  if (check.last_ok === true) result = t('checks.ok')
  else if (check.last_ok === false) result = t('checks.failed')
  return (
    <tr>
      <th scope="row">{name}</th>
      <td>
        {result}
        {check.last_at ? (
          <>
            {' '}
            <span className={styles.muted}>
              <StatusTime value={check.last_at} mode="relative" />
            </span>
          </>
        ) : null}
        {check.last_ok === false && check.last_reason ? (
          <div className={styles.muted}>{check.last_reason}</div>
        ) : null}
      </td>
      <td>
        {check.last_latency_ms === null
          ? '-'
          : t('latency.ms', { value: Math.round(check.last_latency_ms * 10) / 10 })}
      </td>
      <td>
        <div className={styles.intervalCell}>
          <Input
            className={styles.intervalInput}
            type="number"
            inputMode="numeric"
            min={10}
            max={600}
            aria-label={t('checks.intervalLabel', { name })}
            placeholder={t('checks.defaultInterval')}
            value={draft}
            invalid={Boolean(error)}
            disabledReason={reason}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(undefined)
            }}
          />
          {draft !== original && !reason ? (
            <Button size="sm" loading={busy} onClick={saveInterval}>
              {t('checks.save')}
            </Button>
          ) : null}
        </div>
        {error ? (
          <div role="alert" className={styles.muted}>
            {error}
          </div>
        ) : null}
      </td>
      <td>
        <Switch
          label={<span className="sr-only">{t('checks.criticalLabel', { name })}</span>}
          checked={check.critical}
          disabledReason={reason}
          onChange={(critical) => onChange({ critical })}
        />
      </td>
      <td>
        <Switch
          label={<span className="sr-only">{t('checks.enabledLabel', { name })}</span>}
          checked={!check.disabled}
          disabledReason={reason}
          onChange={(enabled) => onChange({ disabled: !enabled })}
        />
      </td>
    </tr>
  )
}
