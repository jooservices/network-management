import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { fieldProblems, problemText } from '@/features/discovery/errors'
import { Callout, Pill } from '@/features/discovery/shared'
import discovery from '@/features/discovery/discovery.module.css'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Switch } from '@/ui/form/Switch'
import { Dialog } from '@/ui/overlay/Dialog'
import {
  connectionTypes,
  createConnection,
  fetchCredentials,
  keys,
  testConnection,
  updateConnection,
  type Connection,
  type ConnectionInput,
  type TestResult,
} from './api'
import styles from './hypervisor.module.css'

export type Prefill = { type?: string; endpoint?: string; hostNodeId?: string }
type Step = 'details' | 'test' | 'save'

export function ConnectionWizard({
  connection,
  prefill,
  serverTypes = [],
  onClose,
}: {
  connection?: Connection
  prefill?: Prefill
  /** The types the server says it can connect to; the simulated "lab" type is only offered when it is listed. */
  serverTypes?: readonly string[]
  onClose: () => void
}) {
  const { t } = useTranslation('hypervisor')
  const queryClient = useQueryClient()
  const [step, setStep] = useState<Step>('details')
  const [name, setName] = useState(connection?.name ?? '')
  const [type, setType] = useState(connection?.type ?? prefill?.type ?? 'esxi')
  const [endpoint, setEndpoint] = useState(connection?.endpoint ?? prefill?.endpoint ?? '')
  const [credentialId, setCredentialId] = useState(connection?.credential_id ?? '')
  const [tlsMode, setTlsMode] = useState(connection?.tls_mode ?? 'verify')
  const [tlsPin, setTlsPin] = useState(connection?.tls_pin ?? '')
  const [interval, setIntervalMinutes] = useState(String(connection?.interval_minutes ?? 15))
  const [enabled, setEnabled] = useState(connection?.enabled ?? true)
  const [hostNodeId, setHostNodeId] = useState(
    connection?.host_node_id ?? prefill?.hostNodeId ?? '',
  )
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [result, setResult] = useState<TestResult | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [ambiguous, setAmbiguous] = useState<string | null>(null)

  const credentials = useQuery({
    queryKey: keys.credentials,
    queryFn: fetchCredentials,
    retry: false,
  })
  const locked = credentials.error instanceof ApiError && credentials.error.code === 'vault_locked'

  function input(): ConnectionInput {
    const body: ConnectionInput = {
      name: name.trim(),
      type,
      endpoint: endpoint.trim(),
      tls_mode: tlsMode,
      interval_minutes: Number(interval),
      enabled,
    }
    if (credentialId) body.credential_id = credentialId
    if (tlsMode === 'pin') body.tls_pin = tlsPin.trim()
    if (hostNodeId) body.host_node_id = hostNodeId
    return body
  }

  const test = useMutation({
    mutationFn: () => testConnection(input()),
    onSuccess: (r) => {
      setResult(r)
      setFormError(null)
      setConfirmed(false)
    },
    onError: (e) => {
      setResult(null)
      setFormError(problemText(e, { endpoint: endpoint.trim() }))
    },
  })

  const save = useMutation({
    mutationFn: () =>
      connection ? updateConnection(connection, input()) : createConnection(input()),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.list })
      pushToast('success', t('wizard.saved'))
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'host_ambiguous') {
        setAmbiguous(problemText(e))
        return
      }
      const mapped = fieldProblems(e)
      setErrors(mapped)
      setFormError(Object.keys(mapped).length > 0 ? null : problemText(e))
      if (Object.keys(mapped).length > 0) setStep('details')
    },
  })

  function next() {
    const local: Record<string, string> = {}
    if (!name.trim()) local.name = t('wizard.nameRequired')
    if (!endpoint.trim()) local.endpoint = t('wizard.endpointRequired')
    if (tlsMode === 'pin' && !tlsPin.trim()) local.tls_pin = t('wizard.pinRequired')
    const minutes = Number(interval)
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 60)
      local.interval_minutes = t('wizard.intervalInvalid')
    setErrors(local)
    if (Object.keys(local).length > 0) return
    setStep('test')
    setResult(null)
    test.mutate()
  }

  const helpType = connectionTypes.find((x) => x === type) ?? 'esxi'
  const needsConfirm = Boolean(result?.fingerprint)
  const canSave = Boolean(result) && (!needsConfirm || confirmed)
  const stepIds: Step[] = ['details', 'test', 'save']

  return (
    <Dialog
      open
      size="lg"
      title={connection ? t('wizard.editTitle') : t('wizard.addTitle')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          {step === 'details' ? (
            <Button variant="primary" onClick={next}>
              {t('wizard.next')}
            </Button>
          ) : (
            <>
              <Button onClick={() => setStep('details')}>{t('wizard.back')}</Button>
              {!result ? (
                <Button loading={test.isPending} onClick={() => test.mutate()}>
                  {t('wizard.testAgain')}
                </Button>
              ) : null}
              <Button
                variant="primary"
                disabled={!canSave}
                loading={save.isPending}
                onClick={() => save.mutate()}
              >
                {t('wizard.save')}
              </Button>
            </>
          )}
        </>
      }
    >
      <ol className={styles.steps} aria-label={t('wizard.steps')}>
        {stepIds.map((id) => (
          <li key={id} aria-current={id === (step === 'save' ? 'test' : step) ? 'step' : undefined}>
            {t(`wizard.step.${id}`)}
          </li>
        ))}
      </ol>
      {formError ? (
        <Callout tone="bad" icon="alert" role="alert">
          {formError}
        </Callout>
      ) : null}
      {ambiguous ? (
        <Callout tone="warn" icon="alert" role="alert">
          {ambiguous}
        </Callout>
      ) : null}
      {step === 'details' ? (
        <form
          className={discovery.formGrid}
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            next()
          }}
        >
          <Field label={t('wizard.name')} error={errors.name}>
            <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label={t('wizard.type')} error={errors.type}>
            <Select
              value={type}
              onChange={(e) => setType(e.target.value)}
              options={[
                ...connectionTypes,
                ...(serverTypes.includes('lab') ? ['lab' as const] : []),
              ].map((x) => ({
                value: x,
                label: t(`type.${x}`),
              }))}
            />
          </Field>
          <div className={discovery.fullRow}>
            <Field
              label={t('wizard.endpoint')}
              hint={t('wizard.endpointHint')}
              error={errors.endpoint}
            >
              <Input
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                spellCheck={false}
              />
            </Field>
          </div>
          <div className={discovery.fullRow}>
            <Callout tone="info" icon="info">
              {t(`readOnlyHelp.${helpType}`)}
            </Callout>
          </div>
          <div className={discovery.fullRow}>
            {locked ? (
              <Callout tone="warn" icon="lock" role="status">
                {t('vaultLocked')}
              </Callout>
            ) : (
              <Field
                label={t('wizard.credential')}
                hint={t('wizard.credentialHint')}
                error={errors.credential_id}
                optional
              >
                <Select
                  value={credentialId}
                  onChange={(e) => setCredentialId(e.target.value)}
                  options={[
                    { value: '', label: t('wizard.noCredential') },
                    ...(credentials.data ?? []).map((c) => ({
                      value: c.id,
                      label: c.node_name ? `${c.label} (${c.node_name})` : c.label,
                    })),
                  ]}
                />
              </Field>
            )}
          </div>
          <Field label={t('wizard.tls')} error={errors.tls_mode}>
            <Select
              value={tlsMode}
              onChange={(e) => setTlsMode(e.target.value)}
              options={[
                { value: 'verify', label: t('wizard.tlsVerify') },
                { value: 'pin', label: t('wizard.tlsPin') },
                { value: 'skip', label: t('wizard.tlsSkip') },
              ]}
            />
          </Field>
          {tlsMode === 'pin' ? (
            <Field
              label={t('wizard.fingerprint')}
              hint={t('wizard.fingerprintHint')}
              error={errors.tls_pin}
            >
              <Input
                value={tlsPin}
                onChange={(e) => setTlsPin(e.target.value)}
                spellCheck={false}
              />
            </Field>
          ) : (
            <span />
          )}
          <Field label={t('wizard.interval')} error={errors.interval_minutes}>
            <Input
              type="number"
              min={1}
              max={60}
              value={interval}
              onChange={(e) => setIntervalMinutes(e.target.value)}
            />
          </Field>
          {prefill?.hostNodeId || connection?.host_node_id ? (
            <Field label={t('wizard.hostNode')} error={errors.host_node_id}>
              <Input
                value={hostNodeId}
                onChange={(e) => setHostNodeId(e.target.value)}
                spellCheck={false}
              />
            </Field>
          ) : null}
          <div className={discovery.fullRow}>
            <Switch label={t('wizard.enabled')} checked={enabled} onChange={setEnabled} />
          </div>
        </form>
      ) : (
        <section aria-label={t('wizard.testResult')} className={discovery.page}>
          {test.isPending ? <p role="status">{t('wizard.testing', { endpoint })}</p> : null}
          {result ? (
            <>
              <Callout tone="ok" icon="check" role="status">
                {t('wizard.testOk')}
              </Callout>
              <dl className={discovery.kv}>
                <dt>{t('wizard.version')}</dt>
                <dd>{result.version}</dd>
                <dt>{t('wizard.hostName')}</dt>
                <dd>{result.host_name}</dd>
                <dt>{t('wizard.vmCount')}</dt>
                <dd>{result.vm_count}</dd>
                <dt>{t('wizard.missing')}</dt>
                <dd>
                  {result.missing_permissions.length === 0 ? (
                    <Pill tone="ok" icon="check">
                      {t('wizard.noMissing')}
                    </Pill>
                  ) : (
                    result.missing_permissions.join(', ')
                  )}
                </dd>
              </dl>
              {result.fingerprint ? (
                <div className={discovery.card}>
                  <p>{t('wizard.hostKey')}</p>
                  <p className={styles.mono}>{result.fingerprint}</p>
                  <Checkbox
                    label={t('wizard.confirmFingerprint')}
                    checked={confirmed}
                    onChange={setConfirmed}
                  />
                </div>
              ) : null}
            </>
          ) : null}
        </section>
      )}
    </Dialog>
  )
}
