import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import {
  applyLayout,
  deleteLayout,
  fetchLayouts,
  graphKeyRoot,
  layoutsKey,
  saveLayout,
  type TopoLayout,
  type TopoPosition,
} from '../api'
import styles from '../topology.module.css'

export function LayoutsDialog({
  current,
  canApply,
  onClose,
  onApplied,
}: {
  current: Record<string, TopoPosition>
  canApply: boolean
  onClose: () => void
  onApplied: (positions: Record<string, TopoPosition>) => void
}) {
  const { t } = useTranslation('topology')
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [toDelete, setToDelete] = useState<TopoLayout | null>(null)
  const layouts = useQuery({ queryKey: layoutsKey, queryFn: fetchLayouts, retry: false })

  const save = useMutation({
    mutationFn: () => saveLayout(name.trim(), current),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: layoutsKey })
      pushToast('success', t('toast.layoutSaved'))
      setName('')
    },
    onError: (error) =>
      setNameError(
        error instanceof ApiError && error.status === 409
          ? t('layouts.nameTaken')
          : (messageForError(error) ?? t('error.generic')),
      ),
  })
  const apply = useMutation({
    mutationFn: async (layout: TopoLayout) => {
      if (canApply) await applyLayout(layout.id)
      return layout
    },
    onSuccess: async (layout) => {
      if (canApply) await queryClient.invalidateQueries({ queryKey: graphKeyRoot })
      onApplied(layout.positions)
      pushToast('success', t('toast.layoutApplied', { name: layout.name }))
      onClose()
    },
    onError: (error) => pushToast('error', messageForError(error) ?? t('error.generic')),
  })
  const remove = useMutation({
    mutationFn: (layout: TopoLayout) => deleteLayout(layout.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: layoutsKey })
      pushToast('success', t('toast.layoutDeleted'))
    },
    onError: (error) => pushToast('error', messageForError(error) ?? t('error.generic')),
  })

  return (
    <>
      <Dialog open title={t('layouts.title')} onClose={onClose} size="lg">
        <form
          className={styles.saveRow}
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) {
              setNameError(t('layouts.nameRequired'))
              return
            }
            setNameError(null)
            save.mutate()
          }}
        >
          <Field label={t('layouts.name')} error={nameError ?? undefined}>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
            />
          </Field>
          <Button type="submit" variant="primary" loading={save.isPending}>
            {t('layouts.save')}
          </Button>
        </form>
        {layouts.isPending ? <LoadingSkeleton rows={3} /> : null}
        {layouts.isError ? (
          <ErrorState error={layouts.error} onRetry={() => void layouts.refetch()} />
        ) : null}
        {layouts.data && layouts.data.length === 0 ? (
          <EmptyState icon="box" title={t('layouts.emptyTitle')} text={t('layouts.emptyText')} />
        ) : null}
        {layouts.data && layouts.data.length > 0 ? (
          <ul className={styles.layoutList} aria-label={t('layouts.list')}>
            {layouts.data.map((layout) => (
              <li key={layout.id}>
                <div>
                  <strong>{layout.name}</strong>
                  <span className={styles.meta}>
                    <span>
                      {t('layouts.devices', { count: Object.keys(layout.positions).length })}
                    </span>
                    <TimeDisplay value={layout.created_at} />
                  </span>
                </div>
                <div className={styles.actions}>
                  <Button
                    size="sm"
                    loading={apply.isPending && apply.variables?.id === layout.id}
                    onClick={() => apply.mutate(layout)}
                  >
                    {t('layouts.apply')}
                    <span className="sr-only"> {layout.name}</span>
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setToDelete(layout)}>
                    {t('layouts.delete')}
                    <span className="sr-only"> {layout.name}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </Dialog>
      <ConfirmDialog
        open={toDelete !== null}
        danger
        title={t('layouts.deleteTitle', { name: toDelete?.name ?? '' })}
        text={t('layouts.deleteText')}
        confirmLabel={t('layouts.delete')}
        onClose={() => setToDelete(null)}
        onConfirm={() => {
          if (toDelete) remove.mutate(toDelete)
          setToDelete(null)
        }}
      />
    </>
  )
}
