import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@/api/client'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Switch } from '@/ui/form/Switch'
import { Textarea } from '@/ui/form/Textarea'
import { Dialog } from '@/ui/overlay/Dialog'
import {
  fetchSuggestions,
  fetchZones,
  keys,
  saveTarget,
  type Methods,
  type Target,
  type TargetInput,
} from '../api'
import { fieldProblems, problemText } from '../errors'
import { Callout } from '../shared'
import styles from '../discovery.module.css'

type Profile = { id: string; name: string; kind: string }

const methodNames = ['icmp', 'arp', 'tcp', 'snmp', 'http', 'ssh'] as const
const defaultMethods: Methods = {
  icmp: true,
  arp: true,
  tcp: true,
  snmp: true,
  http: true,
  ssh: true,
}

function splitList(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function TargetForm({
  target,
  initialCidr,
  onClose,
  onSaved,
}: {
  target?: Target
  initialCidr?: string
  onClose: () => void
  onSaved?: (target: Target) => void
}) {
  const { t } = useTranslation('discovery')
  const queryClient = useQueryClient()
  const zones = useQuery({ queryKey: keys.zones, queryFn: fetchZones })
  const suggestions = useQuery({ queryKey: keys.suggestions, queryFn: fetchSuggestions })
  const profiles = useQuery({
    queryKey: ['vault', 'profiles'],
    queryFn: () => api.request<{ items: Profile[] }>('/api/v1/vault/profiles').then((r) => r.items),
  })

  const [name, setName] = useState(target?.name ?? '')
  const [zone, setZone] = useState(target?.zone ?? '')
  const [cidrs, setCidrs] = useState(target?.cidrs.join('\n') ?? initialCidr ?? '')
  const [excludes, setExcludes] = useState(target?.excludes.join('\n') ?? '')
  const [methods, setMethods] = useState<Methods>(target?.methods ?? defaultMethods)
  const [ports, setPorts] = useState(target?.tcp_ports.join(', ') ?? '')
  const [profileIds, setProfileIds] = useState<string[]>(target?.credential_profile_ids ?? [])
  const [kind, setKind] = useState(target?.schedule_kind ?? 'interval')
  const [every, setEvery] = useState(String(target?.every_minutes ?? 360))
  const [cron, setCron] = useState(target?.cron ?? '')
  const [maxConcurrent, setMaxConcurrent] = useState(String(target?.max_concurrent ?? 64))
  const [pps, setPps] = useState(String(target?.packets_per_second ?? 200))
  const [timeoutMs, setTimeoutMs] = useState(String(target?.timeout_ms ?? 2000))
  const [retries, setRetries] = useState(String(target?.icmp_retries ?? 1))
  const [enabled, setEnabled] = useState(target?.enabled ?? true)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)

  const zoneOptions = (zones.data ?? []).map((z) => ({ value: z.name, label: z.name }))
  const cidrList = splitList(cidrs)
  const unusedSuggestions = (suggestions.data ?? []).filter((s) => !cidrList.includes(s.cidr))

  const save = useMutation({
    mutationFn: (input: TargetInput) => saveTarget(input, target),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: keys.targets })
      void queryClient.invalidateQueries({ queryKey: keys.suggestions })
      pushToast('success', t('targets.saved'))
      onSaved?.(saved)
      onClose()
    },
    onError: (error) => {
      const mapped = fieldProblems(error)
      setErrors(mapped)
      if (Object.keys(mapped).length === 0) {
        setFormError(problemText(error))
      } else {
        setFormError(null)
      }
    },
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    const local: Record<string, string> = {}
    if (!name.trim()) local.name = t('targets.form.nameRequired')
    if (cidrList.length === 0) local.cidrs = t('targets.form.cidrsRequired')
    const portNumbers = splitList(ports).map(Number)
    if (portNumbers.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
      local.tcp_ports = t('targets.form.portsInvalid')
    }
    if (kind === 'cron' && !cron.trim()) local.cron = t('targets.form.cronRequired')
    setErrors(local)
    setFormError(null)
    if (Object.keys(local).length > 0) return
    const input: TargetInput = {
      name: name.trim(),
      cidrs: cidrList,
      excludes: splitList(excludes),
      methods,
      tcp_ports: portNumbers,
      credential_profile_ids: profileIds,
      schedule_kind: kind,
      enabled,
      max_concurrent: Number(maxConcurrent),
      packets_per_second: Number(pps),
      timeout_ms: Number(timeoutMs),
      icmp_retries: Number(retries),
    }
    if (zone) input.zone = zone
    if (kind === 'cron') input.cron = cron.trim()
    else input.every_minutes = Number(every)
    save.mutate(input)
  }

  const formId = 'target-form'
  return (
    <Dialog
      open
      size="lg"
      title={target ? t('targets.form.editTitle') : t('targets.form.createTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={save.isPending}>
            {t('targets.form.save')}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} noValidate className={styles.formGrid}>
        {formError ? (
          <div className={styles.fullRow}>
            <Callout tone="bad" icon="alert" role="alert">
              {formError}
            </Callout>
          </div>
        ) : null}
        <Field label={t('targets.form.name')} error={errors.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={t('targets.form.zone')} error={errors.zone} hint={t('targets.form.zoneHint')}>
          {zoneOptions.length > 0 ? (
            <Select
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              options={[{ value: '', label: t('targets.form.zoneDefault') }, ...zoneOptions]}
            />
          ) : (
            <Input value={zone} onChange={(e) => setZone(e.target.value)} />
          )}
        </Field>
        <div className={styles.fullRow}>
          <Field
            label={t('targets.form.cidrs')}
            hint={t('targets.form.cidrsHint')}
            error={errors.cidrs}
          >
            <Textarea
              rows={3}
              value={cidrs}
              onChange={(e) => setCidrs(e.target.value)}
              spellCheck={false}
            />
          </Field>
          {unusedSuggestions.length > 0 ? (
            <div className={styles.chips} role="group" aria-label={t('targets.form.suggestions')}>
              {unusedSuggestions.map((s) => (
                <button
                  key={s.cidr}
                  type="button"
                  className={styles.chip}
                  onClick={() =>
                    setCidrs((current) =>
                      current.trim() ? `${current.trim()}\n${s.cidr}` : s.cidr,
                    )
                  }
                >
                  {t('targets.form.suggested', { cidr: s.cidr })}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className={styles.fullRow}>
          <Field
            label={t('targets.form.excludes')}
            hint={t('targets.form.excludesHint')}
            error={errors.excludes}
            optional
          >
            <Textarea
              rows={2}
              value={excludes}
              onChange={(e) => setExcludes(e.target.value)}
              spellCheck={false}
            />
          </Field>
        </div>
        <fieldset className={`${styles.fieldset} ${styles.fullRow}`}>
          <legend>{t('targets.form.methods')}</legend>
          <div className={styles.checks}>
            {methodNames.map((m) => (
              <Checkbox
                key={m}
                label={t(`targets.form.method.${m}`)}
                checked={methods[m]}
                onChange={(checked) => setMethods((current) => ({ ...current, [m]: checked }))}
              />
            ))}
          </div>
        </fieldset>
        <div className={styles.fullRow}>
          <Field
            label={t('targets.form.ports')}
            hint={t('targets.form.portsHint')}
            error={errors.tcp_ports}
            optional
          >
            <Input value={ports} onChange={(e) => setPorts(e.target.value)} inputMode="numeric" />
          </Field>
        </div>
        <fieldset className={`${styles.fieldset} ${styles.fullRow}`}>
          <legend>{t('targets.form.profiles')}</legend>
          {(profiles.data ?? []).length > 0 ? (
            <div className={styles.checks}>
              {(profiles.data ?? []).map((p) => (
                <Checkbox
                  key={p.id}
                  label={p.name}
                  hint={p.kind}
                  checked={profileIds.includes(p.id)}
                  onChange={(checked) =>
                    setProfileIds((current) =>
                      checked ? [...current, p.id] : current.filter((id) => id !== p.id),
                    )
                  }
                />
              ))}
            </div>
          ) : (
            <p className={styles.muted}>
              {profiles.isError
                ? t('targets.form.profilesUnavailable')
                : t('targets.form.profilesNone')}
            </p>
          )}
        </fieldset>
        <Field label={t('targets.form.scheduleKind')}>
          <Select
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            options={[
              { value: 'interval', label: t('targets.form.kindInterval') },
              { value: 'cron', label: t('targets.form.kindCron') },
            ]}
          />
        </Field>
        {kind === 'cron' ? (
          <Field
            label={t('targets.form.cron')}
            hint={t('targets.form.cronHint')}
            error={errors.cron}
          >
            <Input value={cron} onChange={(e) => setCron(e.target.value)} spellCheck={false} />
          </Field>
        ) : (
          <Field label={t('targets.form.every')} error={errors.every_minutes}>
            <Input type="number" min={1} value={every} onChange={(e) => setEvery(e.target.value)} />
          </Field>
        )}
        <fieldset className={`${styles.fieldset} ${styles.fullRow}`}>
          <legend>{t('targets.form.limits')}</legend>
          <div className={styles.formGrid}>
            <Field label={t('targets.form.maxConcurrent')} error={errors.max_concurrent}>
              <Input
                type="number"
                min={1}
                value={maxConcurrent}
                onChange={(e) => setMaxConcurrent(e.target.value)}
              />
            </Field>
            <Field label={t('targets.form.pps')} error={errors.packets_per_second}>
              <Input type="number" min={1} value={pps} onChange={(e) => setPps(e.target.value)} />
            </Field>
            <Field label={t('targets.form.timeout')} error={errors.timeout_ms}>
              <Input
                type="number"
                min={100}
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
              />
            </Field>
            <Field label={t('targets.form.retries')} error={errors.icmp_retries}>
              <Input
                type="number"
                min={0}
                value={retries}
                onChange={(e) => setRetries(e.target.value)}
              />
            </Field>
          </div>
        </fieldset>
        <div className={styles.fullRow}>
          <Switch label={t('targets.form.enabled')} checked={enabled} onChange={setEnabled} />
        </div>
      </form>
    </Dialog>
  )
}
