import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { useSession } from '@/app/session'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Textarea } from '@/ui/form/Textarea'
import { Dialog } from '@/ui/overlay/Dialog'
import { chosenTimeZone, formatAbsolute } from '@/ui/display/TimeDisplay'
import {
  createMaintenance,
  fetchZoneNames,
  maintenanceKey,
  type MaintenanceInput,
  type MaintenanceWindow,
} from './api'
import { nextRuns, parseCron } from './cron'
import styles from './status.module.css'

type Scope = MaintenanceWindow['scope_type']
type Errors = Partial<Record<'scope_value' | 'starts' | 'ends' | 'cron' | 'duration', string>>

/** `datetime-local` text for a Date, in the browser's own zone (the input has no zone of its own). */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export function MaintenanceDialog({
  open,
  onClose,
  node,
}: {
  open: boolean
  onClose: () => void
  node?: { id: string; zone: string }
}) {
  if (!open) return null
  return <DialogBody onClose={onClose} node={node} />
}

function DialogBody({
  onClose,
  node,
}: {
  onClose: () => void
  node?: { id: string; zone: string }
}) {
  const { t } = useTranslation(['status', 'errors'])
  const { me } = useSession()
  const queryClient = useQueryClient()
  const zones = useQuery({ queryKey: ['status', 'zones'], queryFn: fetchZoneNames })
  const [scope, setScope] = useState<Scope>(node ? 'node' : 'zone')
  const [value, setValue] = useState(node ? node.id : '')
  const [kind, setKind] = useState<'once' | 'recurring'>('once')
  const [starts, setStarts] = useState(() => localInput(new Date()))
  const [ends, setEnds] = useState(() => localInput(new Date(Date.now() + 3_600_000)))
  const [cron, setCron] = useState('0 2 * * 0')
  const [duration, setDuration] = useState('60')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState<string>()
  const zone = chosenTimeZone(me?.preferences.time_zone, me?.organisation_time_zone ?? 'UTC')

  const create = useMutation({
    mutationFn: createMaintenance,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['status'] })
      await queryClient.invalidateQueries({ queryKey: maintenanceKey })
      pushToast('success', t('maintenance.saved'))
      onClose()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 422 && error.errors.length > 0) {
        const next: Errors = {}
        for (const e of error.errors) {
          if (e.field === 'scope_value') next.scope_value = e.message
          else if (e.field === 'cron') next.cron = e.message
          else if (e.field === 'duration_minutes') next.duration = e.message
          else if (e.field === 'ends_at') next.ends = e.message
        }
        setErrors(next)
        return
      }
      setFormError(messageForError(error) ?? t('generic', { ns: 'errors' }))
    },
  })

  const scopeWord = scope === 'node' ? 'device' : scope
  const upcoming =
    kind === 'recurring' && parseCron(cron) ? nextRuns(cron, new Date(), zone, 3) : null

  function submit() {
    setFormError(undefined)
    const next: Errors = {}
    if (!value.trim()) next.scope_value = t('maintenance.errors.scopeValue', { scope: scopeWord })
    const input: MaintenanceInput = {
      scope_type: scope,
      scope_value: value.trim(),
      kind,
      note: note.trim(),
    }
    if (kind === 'once') {
      const s = new Date(starts)
      const e = new Date(ends)
      if (!starts || Number.isNaN(s.getTime())) next.starts = t('maintenance.errors.start')
      else if (!ends || Number.isNaN(e.getTime())) next.ends = t('maintenance.errors.end')
      else if (e <= s) next.ends = t('maintenance.errors.endAfterStart')
      else {
        input.starts_at = s.toISOString()
        input.ends_at = e.toISOString()
      }
    } else {
      const mins = Number(duration)
      if (!parseCron(cron)) next.cron = t('maintenance.errors.cron')
      if (!Number.isInteger(mins) || mins < 1 || mins > 10080)
        next.duration = t('maintenance.errors.duration')
      input.cron = cron.trim()
      input.duration_minutes = mins
    }
    setErrors(next)
    if (Object.keys(next).length === 0) create.mutate(input)
  }

  return (
    <Dialog
      open
      size="md"
      title={t('maintenance.dialogTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('maintenance.cancel')}</Button>
          <Button variant="primary" loading={create.isPending} onClick={submit}>
            {t('maintenance.save')}
          </Button>
        </>
      }
    >
      <form
        className={styles.formGrid}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        {formError ? <div role="alert">{formError}</div> : null}
        <Field label={t('maintenance.scopeLabel')}>
          <Select
            value={scope}
            options={[
              ...(node ? [{ value: 'node', label: t('maintenance.scopeNode') }] : []),
              { value: 'zone', label: t('maintenance.optZone') },
              { value: 'tag', label: t('maintenance.optTag') },
            ]}
            onChange={(event) => {
              const s = event.target.value as Scope
              setScope(s)
              setValue(s === 'node' && node ? node.id : s === 'zone' ? (node?.zone ?? '') : '')
            }}
          />
        </Field>
        {scope !== 'node' ? (
          <Field
            label={t('maintenance.scopeValue', { scope: scopeWord })}
            error={errors.scope_value}
          >
            {scope === 'zone' ? (
              <Select
                value={value}
                placeholder="-"
                options={(zones.data?.items ?? []).map((z) => ({ value: z.name, label: z.name }))}
                onChange={(event) => setValue(event.target.value)}
              />
            ) : (
              <Input
                value={value}
                autoComplete="off"
                onChange={(event) => setValue(event.target.value)}
              />
            )}
          </Field>
        ) : null}
        <Field label={t('maintenance.kind')}>
          <Select
            value={kind}
            options={[
              { value: 'once', label: t('maintenance.kindOnce') },
              { value: 'recurring', label: t('maintenance.kindRecurring') },
            ]}
            onChange={(event) => setKind(event.target.value as 'once' | 'recurring')}
          />
        </Field>
        {kind === 'once' ? (
          <div className={styles.twoCols}>
            <Field label={t('maintenance.starts')} error={errors.starts}>
              <Input
                type="datetime-local"
                value={starts}
                onChange={(event) => setStarts(event.target.value)}
              />
            </Field>
            <Field label={t('maintenance.ends')} error={errors.ends}>
              <Input
                type="datetime-local"
                value={ends}
                onChange={(event) => setEnds(event.target.value)}
              />
            </Field>
          </div>
        ) : (
          <>
            <Field
              label={t('maintenance.cron')}
              hint={t('maintenance.cronHint')}
              error={errors.cron}
            >
              <Input
                value={cron}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setCron(event.target.value)}
              />
            </Field>
            <div aria-live="polite">
              {upcoming ? (
                upcoming.length > 0 ? (
                  <>
                    <strong>{t('maintenance.next', { zone })}</strong>
                    <ul className={styles.nextList}>
                      {upcoming.map((d) => (
                        <li key={d.toISOString()}>{formatAbsolute(d, zone)}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <span className={styles.muted}>{t('maintenance.noNext')}</span>
                )
              ) : null}
            </div>
            <Field label={t('maintenance.durationLabel')} error={errors.duration}>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={10080}
                value={duration}
                onChange={(event) => setDuration(event.target.value)}
              />
            </Field>
          </>
        )}
        <Field label={t('maintenance.noteLabel')} optional>
          <Textarea value={note} rows={2} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  )
}
