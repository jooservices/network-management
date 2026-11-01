import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { problemText } from '@/features/discovery/errors'
import { durationText, formatWhen } from '@/features/discovery/format'
import { useReason, useTimeZone } from '@/features/discovery/hooks'
import { Callout, LiveBanner, Pill } from '@/features/discovery/shared'
import discovery from '@/features/discovery/discovery.module.css'
import { useTopic } from '@/realtime/RealtimeProvider'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { RadioGroup } from '@/ui/form/RadioGroup'
import { Switch } from '@/ui/form/Switch'
import { UiIcon } from '@/ui/icons'
import { Dialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { NoPermission } from '@/ui/state/NoPermission'
import {
  deleteConnection,
  fetchConnections,
  keys,
  syncNow,
  updateConnection,
  type Connection,
} from './api'
import { ConnectionWizard, type Prefill } from './ConnectionWizard'
import { SyncHistoryDrawer } from './SyncHistoryDrawer'

function statusPill(
  c: Connection,
  t: (key: 'status.ok' | 'status.failed' | 'status.never' | 'status.off') => string,
) {
  if (!c.enabled)
    return (
      <Pill tone="muted" icon="x">
        {t('status.off')}
      </Pill>
    )
  if (c.last_status === 'ok')
    return (
      <Pill tone="ok" icon="check">
        {t('status.ok')}
      </Pill>
    )
  if (c.last_status === 'failed')
    return (
      <Pill tone="bad" icon="alert">
        {t('status.failed')}
      </Pill>
    )
  return (
    <Pill tone="info" icon="info">
      {t('status.never')}
    </Pill>
  )
}

export function VmSyncPage({ openNew = false, prefill }: { openNew?: boolean; prefill?: Prefill }) {
  const { t } = useTranslation('hypervisor')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const reason = useReason()
  const timeZone = useTimeZone()
  const { can, isLoading } = usePermissions()
  const [wizard, setWizard] = useState<{ connection?: Connection } | null>(openNew ? {} : null)
  const [history, setHistory] = useState<Connection | null>(null)
  const [removing, setRemoving] = useState<Connection | null>(null)
  const [keepVms, setKeepVms] = useState<'keep' | 'archive'>('keep')
  const allowed = isLoading || can('node.read')

  const list = useQuery({ queryKey: keys.list, queryFn: fetchConnections, enabled: allowed })
  useTopic(
    'hypervisor.sync',
    useCallback(() => void queryClient.invalidateQueries({ queryKey: keys.list }), [queryClient]),
  )

  const sync = useMutation({
    mutationFn: (c: Connection) => syncNow(c.id),
    onSuccess: (result) => {
      if (result.status === 'ok') pushToast('success', t('toast.syncStarted'))
      else pushToast('error', t('toast.syncFailed'))
      void queryClient.invalidateQueries({ queryKey: keys.list })
    },
    onError: (error) => {
      pushToast('error', problemText(error))
      void queryClient.invalidateQueries({ queryKey: keys.list })
    },
  })
  const toggle = useMutation({
    mutationFn: ({ c, enabled }: { c: Connection; enabled: boolean }) =>
      updateConnection(c, { enabled }),
    onSuccess: (_r, v) => {
      pushToast('success', v.enabled ? t('toast.enabled') : t('toast.disabled'))
      void queryClient.invalidateQueries({ queryKey: keys.list })
    },
    onError: (error) => pushToast('error', problemText(error)),
  })
  const remove = useMutation({
    mutationFn: (c: Connection) => deleteConnection(c.id, keepVms),
    onSuccess: () => {
      setRemoving(null)
      pushToast('success', t('toast.deleted'))
      void queryClient.invalidateQueries({ queryKey: keys.list })
    },
    onError: (error) => {
      setRemoving(null)
      pushToast('error', problemText(error))
    },
  })

  function closeWizard() {
    setWizard(null)
    if (openNew) void navigate({ to: '/vm-sync' })
  }

  if (!allowed) return <NoPermission permission="node.read" />

  const manage = reason('hypervisor.manage')
  const run = reason('hypervisor.sync')
  const lockedText = list.error instanceof ApiError && list.error.code === 'vault_locked'

  let body
  if (list.isPending) body = <LoadingSkeleton rows={4} />
  else if (list.isError) {
    body = lockedText ? (
      <Callout tone="warn" icon="lock" role="status">
        {t('vaultLocked')}
      </Callout>
    ) : (
      <ErrorState error={list.error} onRetry={() => void list.refetch()} />
    )
  } else if (list.data.items.length === 0) {
    body = (
      <EmptyState
        icon="hypervisor"
        title={t('emptyTitle')}
        text={t('emptyText')}
        action={
          <Button
            variant="primary"
            disabled={Boolean(manage)}
            title={manage ? t('ownerOnly') : undefined}
            onClick={() => setWizard({})}
          >
            {t('add')}
          </Button>
        }
      />
    )
  } else {
    body = (
      <div className={discovery.cards}>
        {list.data.items.map((c) => (
          <section key={c.id} className={discovery.card} aria-label={c.name}>
            <div className={discovery.rowBetween}>
              <div>
                <h2>{c.name}</h2>
                <p className={discovery.muted}>
                  {t('card.typeEndpoint', {
                    type: t(`type.${c.type as 'esxi'}`),
                    endpoint: c.endpoint,
                  })}
                </p>
              </div>
              {statusPill(c, t)}
            </div>
            {c.last_error ? (
              <Callout tone="bad" icon="alert" role="alert">
                {c.last_error}
              </Callout>
            ) : null}
            <dl className={discovery.stats}>
              <div className={discovery.stat}>
                <dt>{t('card.vms')}</dt>
                <dd>{c.last_vm_count}</dd>
              </div>
              <div className={discovery.stat}>
                <dt>{t('card.duration')}</dt>
                <dd>
                  {c.last_sync_at
                    ? durationText(Math.round(c.last_duration_ms / 1000))
                    : t('card.none')}
                </dd>
              </div>
              <div className={discovery.stat}>
                <dt>{t('card.lastSync')}</dt>
                <dd className={discovery.small}>
                  {c.last_sync_at ? formatWhen(c.last_sync_at, timeZone) : t('card.never')}
                </dd>
              </div>
            </dl>
            <div className={discovery.row}>
              <Switch
                label={
                  <>
                    <span aria-hidden="true">{t('card.enabled')}</span>
                    <span className="sr-only">{t('card.enabledFor', { name: c.name })}</span>
                  </>
                }
                checked={c.enabled}
                disabled={!can('hypervisor.manage')}
                onChange={(enabled) => toggle.mutate({ c, enabled })}
              />
            </div>
            <div className={discovery.row}>
              <Button
                variant="primary"
                size="sm"
                disabledReason={run}
                disabled={!c.enabled}
                loading={sync.isPending && sync.variables?.id === c.id}
                aria-label={t('card.syncNowFor', { name: c.name })}
                onClick={() => sync.mutate(c)}
              >
                <UiIcon name="refresh" size={14} />
                {t('card.syncNow')}
              </Button>
              <Button
                size="sm"
                aria-label={t('card.historyFor', { name: c.name })}
                onClick={() => setHistory(c)}
              >
                {t('card.history')}
              </Button>
              <Button
                size="sm"
                disabled={Boolean(manage)}
                title={manage ? t('ownerOnly') : undefined}
                aria-label={t('card.editFor', { name: c.name })}
                onClick={() => setWizard({ connection: c })}
              >
                {t('card.edit')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={Boolean(manage)}
                title={manage ? t('ownerOnly') : undefined}
                aria-label={t('card.deleteFor', { name: c.name })}
                onClick={() => {
                  setKeepVms('keep')
                  setRemoving(c)
                }}
              >
                {t('card.delete')}
              </Button>
            </div>
          </section>
        ))}
      </div>
    )
  }

  return (
    <article className={discovery.page}>
      <div className={discovery.head}>
        <div>
          <h1>{t('title')}</h1>
          <p className={discovery.sub}>{t('intro')}</p>
        </div>
        {list.data && list.data.items.length > 0 ? (
          <Button
            variant="primary"
            disabled={Boolean(manage)}
            title={manage ? t('ownerOnly') : undefined}
            onClick={() => setWizard({})}
          >
            {t('add')}
          </Button>
        ) : null}
      </div>
      {manage ? <p className={discovery.muted}>{t('ownerOnly')}</p> : null}
      <LiveBanner />
      {body}
      {wizard ? (
        <ConnectionWizard
          connection={wizard.connection}
          prefill={prefill}
          serverTypes={list.data?.types}
          onClose={closeWizard}
        />
      ) : null}
      {history ? <SyncHistoryDrawer connection={history} onClose={() => setHistory(null)} /> : null}
      {removing ? (
        <Dialog
          open
          size="sm"
          title={t('delete.title', { name: removing.name })}
          onClose={() => setRemoving(null)}
          footer={
            <>
              <Button onClick={() => setRemoving(null)}>{t('common.cancel')}</Button>
              <Button
                variant="danger"
                loading={remove.isPending}
                onClick={() => remove.mutate(removing)}
              >
                {t('delete.confirm')}
              </Button>
            </>
          }
        >
          <p>{t('delete.text')}</p>
          <RadioGroup
            name="delete-vms"
            label={t('delete.choice')}
            value={keepVms}
            onChange={(v) => setKeepVms(v === 'archive' ? 'archive' : 'keep')}
            options={[
              { value: 'keep', label: t('delete.keep') },
              { value: 'archive', label: t('delete.archive') },
            ]}
          />
        </Dialog>
      ) : null}
    </article>
  )
}
