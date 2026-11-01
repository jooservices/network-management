import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { fieldMessages } from '@/features/shared/fieldErrors'
import styles from '@/features/shared/admin.module.css'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import { createToken, notGrantable, permissionGroup, type CreatedToken } from './api'

type Expiry = '30' | '90' | '365' | 'custom' | 'never'

function addDays(days: number): Date {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return date
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function CreateTokenDialog({
  held,
  isOwner,
  zones,
  onCreated,
  onClose,
}: {
  held: readonly string[]
  isOwner: boolean
  zones: readonly string[]
  onCreated: (created: CreatedToken) => void
  onClose: () => void
}) {
  const { t } = useTranslation('tokens')
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set())
  const [zone, setZone] = useState('')
  const [expiry, setExpiry] = useState<Expiry>('90')
  const [date, setDate] = useState('')
  const [local, setLocal] = useState<Record<string, string>>({})

  const groups = new Map<string, string[]>()
  for (const permission of held) {
    if (notGrantable.has(permission)) continue
    const key = permissionGroup(permission)
    groups.set(key, [...(groups.get(key) ?? []), permission])
  }
  const groupLabel = (key: string) =>
    t(`groups.${key}` as 'groups.other', { defaultValue: t('groups.other') })

  const mutation = useMutation({
    mutationFn: createToken,
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] })
      onCreated(created)
    },
  })
  const known = t('errors', { returnObjects: true }) as Record<string, string>
  const server = fieldMessages(mutation.error, known)
  const topLevel =
    mutation.error instanceof ApiError && mutation.error.errors.length === 0
      ? (known[mutation.error.code ?? ''] ?? known.generic)
      : null
  const error = (field: string) => local[field] ?? server[field]

  function toggle(permission: string, on: boolean) {
    const next = new Set(picked)
    if (on) next.add(permission)
    else next.delete(permission)
    setPicked(next)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const problems: Record<string, string> = {}
    if (!name.trim() || name.trim().length > 80) problems.name = t('errors.nameRequired')
    if (picked.size === 0) problems.permissions = t('errors.namePermissions')
    let days: number | undefined
    if (expiry === 'custom') {
      const target = new Date(`${date}T23:59:59`)
      const diff = Math.ceil((target.getTime() - Date.now()) / 86_400_000)
      if (!date || Number.isNaN(diff) || diff < 1 || diff > 365) {
        problems.expires_in_days = t('errors.dateRequired')
      } else {
        days = diff
      }
    } else if (expiry !== 'never') {
      days = Number(expiry)
    }
    setLocal(problems)
    if (Object.keys(problems).length > 0) return
    mutation.mutate({
      name: name.trim(),
      permissions: [...picked].sort(),
      zone,
      ...(expiry === 'never' ? { never: true } : { expires_in_days: days }),
    })
  }

  return (
    <Dialog
      open
      size="lg"
      title={t('createPanel.title')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('createPanel.cancel')}</Button>
          <Button variant="primary" type="submit" form="token-form" loading={mutation.isPending}>
            {t('createPanel.submit')}
          </Button>
        </>
      }
    >
      <form id="token-form" onSubmit={submit} noValidate>
        <Field label={t('createPanel.name')} error={error('name')}>
          <Input
            autoComplete="off"
            placeholder={t('createPanel.namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className={styles.stack}>
          <p className={styles.muted}>{t('createPanel.permissionsHint')}</p>
          {groups.size === 0 ? <p role="note">{t('createPanel.none')}</p> : null}
          {[...groups.entries()].map(([key, items]) => (
            <fieldset key={key} className={styles.fieldset}>
              <legend>{groupLabel(key)}</legend>
              <div className={styles.checks}>
                {items.map((permission) => (
                  <Checkbox
                    key={permission}
                    label={<span className={styles.mono}>{permission}</span>}
                    checked={picked.has(permission)}
                    onChange={(on) => toggle(permission, on)}
                  />
                ))}
              </div>
            </fieldset>
          ))}
          {error('permissions') ? (
            <p role="alert" className={`${styles.callout} ${styles.badBox}`}>
              {error('permissions')}
            </p>
          ) : null}
        </div>
        <div className={styles.grid2}>
          <Field label={t('createPanel.zone')} error={error('zone')}>
            <Select
              value={zone}
              options={[
                { value: '', label: t('createPanel.zoneAll') },
                ...zones.map((item) => ({
                  value: item,
                  label: t('createPanel.zoneOnly', { name: item }),
                })),
              ]}
              onChange={(e) => setZone(e.target.value)}
            />
          </Field>
          <Field label={t('createPanel.expiry')} error={error('never') ?? error('expires_in_days')}>
            <Select
              value={expiry}
              options={[
                { value: '30', label: t('createPanel.days30') },
                { value: '90', label: t('createPanel.days90') },
                { value: '365', label: t('createPanel.days365') },
                { value: 'custom', label: t('createPanel.custom') },
                ...(isOwner ? [{ value: 'never', label: t('createPanel.neverOption') }] : []),
              ]}
              onChange={(e) => setExpiry(e.target.value as Expiry)}
            />
          </Field>
        </div>
        {expiry === 'custom' ? (
          <Field label={t('createPanel.customDate')} hint={t('createPanel.customHint')}>
            <Input
              type="date"
              value={date}
              min={isoDate(addDays(1))}
              max={isoDate(addDays(365))}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
        ) : null}
        {topLevel ? (
          <p role="alert" className={`${styles.callout} ${styles.badBox}`}>
            {topLevel}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}
