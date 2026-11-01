import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import { pushToast } from '@/ui/errors/toast'
import { fieldMessages } from '@/features/shared/fieldErrors'
import styles from '@/features/shared/admin.module.css'
import { scopeParts, updateUser, type Person, type Role, type Zone } from './api'
import { ScopeFields } from './ScopeFields'

export function EditUserDialog({
  person,
  roles,
  zones,
  onClose,
}: {
  person: Person
  roles: readonly Role[]
  zones: readonly Zone[]
  onClose: () => void
}) {
  const { t } = useTranslation(['users', 'ui'])
  const queryClient = useQueryClient()
  const initial = scopeParts(person.scope)
  const [role, setRole] = useState(person.role)
  const [kind, setKind] = useState(initial.kind)
  const [zone, setZone] = useState(initial.zone)
  const [local, setLocal] = useState<string | undefined>()

  const mutation = useMutation({
    mutationFn: () =>
      updateUser(person.id, { role, scope: kind === 'zone' ? `zone:${zone}` : 'all' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      pushToast('ok', t('users:toast.updated', { name: person.display_name }))
      onClose()
    },
  })
  const known = t('users:errors', { returnObjects: true }) as Record<string, string>
  const server = fieldMessages(mutation.error, known)

  function save() {
    if (kind === 'zone' && !zone) {
      setLocal(t('users:errors.zone_required'))
      return
    }
    setLocal(undefined)
    mutation.mutate()
  }

  return (
    <Dialog
      open
      title={t('users:editPanel.title', { name: person.display_name })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('users:editPanel.cancel')}</Button>
          <Button variant="primary" loading={mutation.isPending} onClick={save}>
            {t('users:editPanel.save')}
          </Button>
        </>
      }
    >
      <div className={styles.stack}>
        <Field label={t('users:invitePanel.role')} error={server.role}>
          <Select
            value={role}
            options={roles.map((item) => ({ value: item.name, label: item.name }))}
            onChange={(e) => setRole(e.target.value)}
          />
        </Field>
        <ScopeFields
          zones={zones}
          kind={kind}
          zone={zone}
          onKind={setKind}
          onZone={setZone}
          error={local ?? server.scope}
        />
      </div>
    </Dialog>
  )
}
