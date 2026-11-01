import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { UiIcon } from '@/ui/icons'
import { Dialog } from '@/ui/overlay/Dialog'
import {
  acceptCandidate,
  fetchNode,
  identityGuess,
  keys,
  probeAddress,
  type Candidate,
} from '../api'
import { fieldProblems, problemText } from '../errors'
import { Callout, Confidence } from '../shared'
import styles from '../discovery.module.css'

const steps = ['reachable', 'snmp', 'identify', 'done'] as const

export function AddByIpDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('discovery')
  const queryClient = useQueryClient()
  const [ip, setIp] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | undefined>()
  const [result, setResult] = useState<Candidate | null>(null)
  const [dirty, setDirty] = useState(false)

  const probe = useMutation({
    mutationFn: () => probeAddress(ip.trim()),
    onSuccess: (candidate) => {
      setResult(candidate)
      void queryClient.invalidateQueries({ queryKey: keys.candidates })
    },
    onError: (e) => {
      const mapped = fieldProblems(e)
      setFieldError(mapped.ip)
      setError(mapped.ip ? null : problemText(e, { ip: ip.trim() }))
    },
  })

  const owner = useQuery({
    queryKey: ['discovery', 'probe-owner', result?.match_node_id],
    queryFn: () => fetchNode(result?.match_node_id ?? ''),
    enabled: Boolean(result?.match_node_id),
  })

  const accept = useMutation({
    mutationFn: (candidate: Candidate) => acceptCandidate(candidate.id),
    onSuccess: (node) => {
      pushToast('success', t('addByIp.saved', { name: node.name }))
      void queryClient.invalidateQueries({ queryKey: keys.candidates })
      onClose()
    },
    onError: (e) => setError(problemText(e, { ip: ip.trim() })),
  })

  function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    setFieldError(undefined)
    if (!ip.trim()) {
      setFieldError(t('addByIp.hint'))
      return
    }
    probe.mutate()
  }

  function close() {
    if (dirty && !result && !window.confirm(t('addByIp.discard'))) return
    onClose()
  }

  const stepState = (step: (typeof steps)[number]): 'done' | 'active' | 'todo' => {
    if (result) return 'done'
    if (!probe.isPending) return 'todo'
    return step === 'reachable' ? 'active' : 'todo'
  }

  return (
    <Dialog
      open
      title={t('addByIp.title')}
      onClose={close}
      footer={
        result ? (
          <>
            <Button onClick={close}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              disabled={Boolean(result.match_node_id)}
              loading={accept.isPending}
              onClick={() => accept.mutate(result)}
            >
              {t('addByIp.accept')}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close}>{t('common.cancel')}</Button>
            <Button variant="primary" type="submit" form="add-by-ip" loading={probe.isPending}>
              {t('addByIp.identify')}
            </Button>
          </>
        )
      }
    >
      <form id="add-by-ip" onSubmit={submit} noValidate className={styles.page}>
        <Field label={t('addByIp.address')} hint={t('addByIp.hint')} error={fieldError}>
          <Input
            value={ip}
            autoFocus
            autoComplete="off"
            onChange={(e) => {
              setIp(e.target.value)
              setResult(null)
              setDirty(true)
            }}
          />
        </Field>
        {error ? (
          <Callout tone="bad" icon="alert" role="alert">
            {error}{' '}
            <Button size="sm" onClick={() => probe.mutate()}>
              {t('addByIp.retry')}
            </Button>
          </Callout>
        ) : null}
        {probe.isPending || result ? (
          <ol className={styles.steps} aria-label={t('addByIp.steps')}>
            {steps.map((step) => {
              const state = stepState(step)
              return (
                <li key={step}>
                  <UiIcon
                    name={state === 'done' ? 'check' : state === 'active' ? 'refresh' : 'info'}
                    size={16}
                  />
                  <span>{t(`addByIp.step.${step}`)}</span>
                  <span className="sr-only">{t(`addByIp.stepState.${state}`)}</span>
                </li>
              )
            })}
          </ol>
        ) : null}
        <p className="sr-only" aria-live="polite">
          {probe.isPending
            ? t('addByIp.working')
            : result
              ? t('addByIp.finished', { ip: result.ip })
              : ''}
        </p>
        {result?.match_node_id ? (
          <Callout tone="warn" icon="info">
            {t('addByIp.alreadyOwned', {
              ip: result.ip,
              name: owner.data?.name ?? t('addByIp.aDevice'),
            })}{' '}
            <a className={styles.link} href={`/inventory/nodes/${result.match_node_id}`}>
              {t('addByIp.openNode')}
            </a>
          </Callout>
        ) : null}
        {result ? (
          <section className={styles.card} aria-label={t('addByIp.result')}>
            <dl className={styles.kv}>
              <dt>{t('addByIp.resultIp')}</dt>
              <dd className={styles.mono}>{result.ip}</dd>
              <dt>{t('addByIp.resultMac')}</dt>
              <dd className={styles.mono}>{result.mac ?? t('none')}</dd>
              <dt>{t('addByIp.resultIdentity')}</dt>
              <dd>{identityGuess(result) || t('review.notRecognised')}</dd>
              <dt>{t('addByIp.resultConfidence')}</dt>
              <dd>
                <Confidence value={result.confidence} />
              </dd>
            </dl>
          </section>
        ) : null}
      </form>
    </Dialog>
  )
}
