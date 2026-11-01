import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { messageForError } from '@/ui/errors/messages'
import { Dialog } from '@/ui/overlay/Dialog'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { pushToast } from '@/ui/errors/toast'
import { createLink, fetchNode, graphKeyRoot, type TopoGraph } from '../api'
import { linkErrorText } from './linkErrors'
import styles from '../topology.module.css'

export function NewLinkDialog({
  a,
  b,
  graph,
  onClose,
}: {
  a: string
  b: string
  graph: TopoGraph
  onClose: () => void
}) {
  const { t } = useTranslation('topology')
  const queryClient = useQueryClient()
  const [aPort, setAPort] = useState('')
  const [bPort, setBPort] = useState('')
  const [speed, setSpeed] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const nodes = useQueries({
    queries: [a, b].map((id) => ({
      queryKey: ['topology', 'node', id],
      queryFn: () => fetchNode(id),
      retry: false,
    })),
  })
  const nameOf = (id: string) => graph.nodes.find((node) => node.id === id)?.name ?? id
  const save = useMutation({
    mutationFn: () => createLink({ a, b, a_port: aPort, b_port: bPort, speed }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: graphKeyRoot })
      pushToast('success', t('toast.created'))
      onClose()
    },
    onError: (error) => setFormError(linkErrorText(t, error)),
  })
  const loading = nodes.some((query) => query.isPending)
  const failed = nodes.find((query) => query.isError)

  const ports = (index: 0 | 1, value: string, set: (value: string) => void, id: string) => {
    const interfaces = nodes[index]?.data?.interfaces ?? []
    if (interfaces.length === 0) {
      return <p className={styles.muted}>{t('link.noInterfaces', { name: nameOf(id) })}</p>
    }
    return (
      <Field label={t('link.port', { name: nameOf(id) })} optional>
        <Select
          value={value}
          onChange={(event) => set(event.target.value)}
          options={[
            { value: '', label: t('link.noPort') },
            ...interfaces.map((item) => ({ value: item.name, label: item.name })),
          ]}
        />
      </Field>
    )
  }

  return (
    <Dialog
      open
      title={t('link.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={loading}
            onClick={() => {
              setFormError(null)
              save.mutate()
            }}
          >
            {t('link.save')}
          </Button>
        </>
      }
    >
      <p>{t('link.between', { a: nameOf(a), b: nameOf(b) })}</p>
      {loading ? <LoadingSkeleton rows={3} /> : null}
      {failed ? (
        <div role="alert" className={styles.inlineError}>
          <span>{messageForError(failed.error) ?? t('error.generic')}</span>
          <Button size="sm" onClick={() => nodes.forEach((query) => void query.refetch())}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {!loading && !failed ? (
        <div className={styles.formStack}>
          {ports(0, aPort, setAPort, a)}
          {ports(1, bPort, setBPort, b)}
          <Field label={t('link.speed')} optional hint={t('link.speedHint')}>
            <Input value={speed} onChange={(event) => setSpeed(event.target.value)} />
          </Field>
          <Field label={t('link.kind')}>
            <Select
              value="manual"
              onChange={() => undefined}
              options={[{ value: 'manual', label: t('kind.manual') }]}
            />
          </Field>
        </div>
      ) : null}
      {formError ? (
        <p role="alert" className={styles.formError}>
          {formError}
        </p>
      ) : null}
    </Dialog>
  )
}
