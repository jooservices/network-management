import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import {
  deleteMaintenance,
  endMaintenance,
  fetchMaintenance,
  maintenanceKey,
  type MaintenanceWindow,
} from './api'
import { MaintenanceDialog } from './MaintenanceDialog'
import { ARROW, StatusTime } from './StatusTime'
import styles from './status.module.css'

type Tab = 'active' | 'upcoming' | 'past'

/** Which tab a window belongs to; a recurring window waits for its next slot, so it counts as upcoming. */
export function tabOf(w: MaintenanceWindow): Tab {
  if (w.state === 'ended') return 'past'
  if (w.state === 'active') return 'active'
  return 'upcoming'
}

export function appliesTo(
  w: MaintenanceWindow,
  node: { id: string; zone: string; tags: string[] },
) {
  if (w.scope_type === 'node') return w.scope_value === node.id
  if (w.scope_type === 'zone') return w.scope_value === node.zone
  return node.tags.includes(w.scope_value)
}

export function MaintenancePanel({ node }: { node: { id: string; zone: string; tags: string[] } }) {
  const { t } = useTranslation(['status', 'errors'])
  const { can } = usePermissions()
  const queryClient = useQueryClient()
  const writable = can('node.write')
  const reason = writable ? undefined : 'inventory.write'
  const [tab, setTab] = useState<Tab>('active')
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<{ w: MaintenanceWindow; action: 'end' | 'delete' } | null>(
    null,
  )
  const query = useQuery({
    queryKey: maintenanceKey,
    queryFn: fetchMaintenance,
    refetchInterval: 30_000,
  })

  const act = useMutation({
    mutationFn: ({ w, action }: { w: MaintenanceWindow; action: 'end' | 'delete' }) =>
      (action === 'end' ? endMaintenance(w.id) : deleteMaintenance(w.id)).then(() => undefined),
    onSuccess: async (_d, { action }) => {
      await queryClient.invalidateQueries({ queryKey: maintenanceKey })
      await queryClient.invalidateQueries({ queryKey: ['status'] })
      pushToast('success', t(action === 'end' ? 'maintenance.ended' : 'maintenance.deleted'))
    },
    onError: (error) =>
      pushToast('error', messageForError(error) ?? t('generic', { ns: 'errors' })),
  })

  const mine = (query.data?.items ?? []).filter((w) => appliesTo(w, node))
  const shown = mine.filter((w) => tabOf(w) === tab)
  const addButton = (
    <Button variant="primary" disabledReason={reason} onClick={() => setAdding(true)}>
      {t('maintenance.add')}
    </Button>
  )
  return (
    <section className={styles.card} aria-labelledby="maintenance-title">
      <div className={styles.cardHead}>
        <h2 id="maintenance-title">{t('maintenance.title')}</h2>
        {addButton}
      </div>
      <div className={styles.tabs} role="group" aria-label={t('maintenance.tabs')}>
        {(['active', 'upcoming', 'past'] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={styles.rangeBtn}
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {t('maintenance.count', {
              label: t(`maintenance.${id}`),
              count: mine.filter((w) => tabOf(w) === id).length,
            })}
          </button>
        ))}
      </div>
      {query.isPending ? (
        <LoadingSkeleton rows={2} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState title={t('maintenance.empty')} text={t('maintenance.emptyText')} />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{t('maintenance.scope')}</th>
                <th scope="col">{t('maintenance.when')}</th>
                <th scope="col">{t('maintenance.note')}</th>
                <th scope="col">{t('maintenance.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((w) => (
                <tr key={w.id}>
                  <td>
                    {w.scope_type === 'node'
                      ? t('maintenance.scopeNode')
                      : t(
                          w.scope_type === 'zone'
                            ? 'maintenance.scopeZone'
                            : 'maintenance.scopeTag',
                          {
                            name: w.scope_value,
                          },
                        )}
                  </td>
                  <td>
                    {w.kind === 'once' && w.starts_at && w.ends_at ? (
                      <>
                        <StatusTime value={w.starts_at} /> {ARROW} <StatusTime value={w.ends_at} />
                      </>
                    ) : (
                      t('maintenance.recurring', { cron: w.cron, minutes: w.duration_minutes })
                    )}
                  </td>
                  <td>{w.note}</td>
                  <td>
                    <div className={styles.windowActions}>
                      {tab !== 'past' ? (
                        <Button
                          size="sm"
                          disabledReason={reason}
                          onClick={() => setConfirm({ w, action: 'end' })}
                        >
                          {t('maintenance.endNow')}
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="danger"
                        disabledReason={reason}
                        onClick={() => setConfirm({ w, action: 'delete' })}
                      >
                        {t('maintenance.delete')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <MaintenanceDialog open={adding} onClose={() => setAdding(false)} node={node} />
      <ConfirmDialog
        open={confirm !== null}
        title={t(confirm?.action === 'delete' ? 'maintenance.deleteTitle' : 'maintenance.endTitle')}
        text={t(confirm?.action === 'delete' ? 'maintenance.deleteText' : 'maintenance.endText')}
        confirmLabel={t(confirm?.action === 'delete' ? 'maintenance.delete' : 'maintenance.endNow')}
        danger={confirm?.action === 'delete'}
        onConfirm={() => {
          if (confirm) act.mutate(confirm)
          setConfirm(null)
        }}
        onClose={() => setConfirm(null)}
      />
    </section>
  )
}
