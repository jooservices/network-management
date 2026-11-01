import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { CopyButton } from '@/ui/form/CopyButton'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import { pushToast } from '@/ui/errors/toast'
import { fieldMessages } from '@/features/shared/fieldErrors'
import styles from '@/features/shared/admin.module.css'
import { inviteUser, type Role, type Zone } from './api'
import { ScopeFields } from './ScopeFields'

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export function InviteDialog({
  roles,
  zones,
  onClose,
}: {
  roles: readonly Role[]
  zones: readonly Zone[]
  onClose: () => void
}) {
  const { t } = useTranslation(['users', 'ui'])
  const queryClient = useQueryClient()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState(
    roles.find((item) => item.name === 'Viewer')?.name ?? roles[0]?.name ?? 'Viewer',
  )
  const [zone, setZone] = useState('')
  const [scopeKind, setScopeKind] = useState<'all' | 'zone'>('all')
  const [local, setLocal] = useState<Record<string, string>>({})

  const mutation = useMutation({
    mutationFn: inviteUser,
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      pushToast('ok', t('users:toast.invited', { email: result.user.email }))
    },
  })

  const known = Object.fromEntries(
    Object.entries(t('users:errors', { returnObjects: true }) as Record<string, string>),
  )
  const server = fieldMessages(mutation.error, known)
  const error = (field: string) => local[field] ?? server[field]

  if (mutation.data) {
    const link = `${window.location.origin}/accept-invite?token=${encodeURIComponent(mutation.data.invite_token)}`
    return (
      <Dialog
        open
        title={t('users:invitePanel.doneTitle')}
        onClose={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            {t('users:invitePanel.close')}
          </Button>
        }
      >
        <div className={styles.stack}>
          <p>{t('users:invitePanel.doneText', { name: mutation.data.user.display_name })}</p>
          <div className={styles.copyBox}>
            <code aria-label={t('users:invitePanel.link')} data-testid="invite-link">
              {link}
            </code>
            <CopyButton value={link} label={t('users:invitePanel.copy')} />
          </div>
          <p className={styles.muted}>
            {t('users:invitePanel.valid', { days: mutation.data.invite_valid_days })}
          </p>
        </div>
      </Dialog>
    )
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const problems: Record<string, string> = {}
    if (!emailPattern.test(email.trim())) problems.email = t('users:errors.email_invalid')
    if (!name.trim()) problems.display_name = t('users:errors.name_required')
    if (scopeKind === 'zone' && !zone) problems.scope = t('users:errors.zone_required')
    setLocal(problems)
    if (Object.keys(problems).length > 0) return
    mutation.mutate({
      email: email.trim(),
      display_name: name.trim(),
      role,
      scope: scopeKind === 'zone' ? `zone:${zone}` : 'all',
    })
  }

  return (
    <Dialog
      open
      title={t('users:invitePanel.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('users:invitePanel.cancel')}</Button>
          <Button variant="primary" type="submit" form="invite-form" loading={mutation.isPending}>
            {t('users:invitePanel.send')}
          </Button>
        </>
      }
    >
      <form id="invite-form" onSubmit={submit} noValidate>
        <div className={styles.grid2}>
          <Field label={t('users:invitePanel.email')} error={error('email')}>
            <Input
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </Field>
          <Field label={t('users:invitePanel.name')} error={error('display_name')}>
            <Input autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Field label={t('users:invitePanel.role')} error={error('role')}>
          <Select
            value={role}
            options={roles.map((item) => ({ value: item.name, label: item.name }))}
            onChange={(e) => setRole(e.target.value)}
          />
        </Field>
        <ScopeFields
          zones={zones}
          kind={scopeKind}
          zone={zone}
          onKind={setScopeKind}
          onZone={setZone}
          error={error('scope')}
        />
      </form>
    </Dialog>
  )
}
