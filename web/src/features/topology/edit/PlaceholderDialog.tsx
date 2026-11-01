import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Textarea } from '@/ui/form/Textarea'
import { Dialog } from '@/ui/overlay/Dialog'
import { pushToast } from '@/ui/errors/toast'
import { createPlaceholder, graphKeyRoot, type TopoNode } from '../api'
import { linkErrorText } from './linkErrors'
import styles from '../topology.module.css'

export const UNASSIGNED = 'Unassigned'

export function PlaceholderDialog({
  zones,
  onClose,
  onCreated,
}: {
  zones: string[]
  onClose: () => void
  onCreated: (node: TopoNode) => void
}) {
  const { t } = useTranslation('topology')
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [zone, setZone] = useState(UNASSIGNED)
  const [notes, setNotes] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [nameError, setNameError] = useState<string | null>(null)
  const options = [...new Set([UNASSIGNED, ...zones.filter(Boolean)])]
  const save = useMutation({
    mutationFn: () => createPlaceholder({ name: name.trim(), zone, notes }),
    onSuccess: async (node) => {
      await queryClient.invalidateQueries({ queryKey: graphKeyRoot })
      pushToast('success', t('toast.placeholder'))
      onCreated(node)
      onClose()
    },
    onError: (failure) => setError(linkErrorText(t, failure)),
  })

  return (
    <Dialog
      open
      title={t('placeholder.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => {
              setError(null)
              if (!name.trim()) {
                setNameError(t('placeholder.nameRequired'))
                return
              }
              setNameError(null)
              save.mutate()
            }}
          >
            {t('placeholder.save')}
          </Button>
        </>
      }
    >
      <div className={styles.formStack}>
        <Field label={t('placeholder.name')} error={nameError ?? undefined}>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
          />
        </Field>
        <Field label={t('placeholder.zone')}>
          <Select
            value={zone}
            onChange={(event) => setZone(event.target.value)}
            options={options.map((item) => ({ value: item, label: item }))}
          />
        </Field>
        <Field label={t('placeholder.notes')} optional>
          <Textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
        </Field>
        {error ? (
          <p role="alert" className={styles.formError}>
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
