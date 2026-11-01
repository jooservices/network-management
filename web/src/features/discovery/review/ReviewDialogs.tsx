import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { RadioGroup } from '@/ui/form/RadioGroup'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import {
  acceptCandidate,
  fetchZones,
  identityGuess,
  ignoreCandidate,
  keys,
  mergeCandidate,
  searchNodes,
  type Candidate,
} from '../api'
import { fieldProblems, problemText } from '../errors'
import { Callout } from '../shared'
import { runBulk } from './bulk'
import styles from '../discovery.module.css'

const nodeTypes = [
  'router',
  'switch',
  'nas',
  'server',
  'hypervisor',
  'vm',
  'ap',
  'ups',
  'printer',
  'workstation',
  'other',
] as const

export function AcceptDialog({
  candidate,
  onClose,
  onDone,
}: {
  candidate: Candidate
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation('discovery')
  const { t: tu } = useTranslation('ui')
  const zones = useQuery({ queryKey: keys.zones, queryFn: fetchZones })
  const [name, setName] = useState(candidate.name_guess || candidate.ip)
  const [type, setType] = useState(
    (nodeTypes as readonly string[]).includes(candidate.category) ? candidate.category : 'other',
  )
  const [zone, setZone] = useState(candidate.zone)
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})

  const accept = useMutation({
    mutationFn: () => acceptCandidate(candidate.id, { name: name.trim(), type, zone }),
    onSuccess: (node) => {
      pushToast('success', t('review.toast.accepted', { ip: candidate.ip, name: node.name }))
      onDone()
      onClose()
    },
    onError: (e) => {
      setFields(fieldProblems(e))
      setError(problemText(e, { ip: candidate.ip }))
    },
  })

  const zoneOptions = (zones.data ?? []).map((z) => ({ value: z.name, label: z.name }))
  if (zone && !zoneOptions.some((z) => z.value === zone))
    zoneOptions.unshift({ value: zone, label: zone })

  return (
    <Dialog
      open
      title={t('review.acceptDialog.title', { ip: candidate.ip })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={accept.isPending}
            disabled={!name.trim()}
            onClick={() => accept.mutate()}
          >
            {t('review.acceptDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.page}>
        {identityGuess(candidate) ? (
          <p>{t('review.acceptDialog.looksLike', { identity: identityGuess(candidate) })}</p>
        ) : (
          <p className={styles.muted}>{t('review.notRecognised')}</p>
        )}
        {error ? (
          <Callout tone="bad" icon="alert" role="alert">
            {error}
          </Callout>
        ) : null}
        <Field label={t('review.acceptDialog.name')} error={fields.name}>
          <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        </Field>
        <Field label={t('review.acceptDialog.type')} error={fields.type}>
          <Select
            value={type}
            onChange={(e) => setType(e.target.value)}
            options={nodeTypes.map((n) => ({ value: n, label: tu(`nodeType.${n}`) }))}
          />
        </Field>
        <Field label={t('review.acceptDialog.zone')} error={fields.zone}>
          <Select value={zone} onChange={(e) => setZone(e.target.value)} options={zoneOptions} />
        </Field>
      </div>
    </Dialog>
  )
}

export function MergeDialog({
  candidate,
  onClose,
  onDone,
}: {
  candidate: Candidate
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation('discovery')
  const [query, setQuery] = useState('')
  const [chosen, setChosen] = useState<string | null>(candidate.match_node_id ?? null)
  const [error, setError] = useState<string | null>(null)
  const nodes = useQuery({
    queryKey: ['discovery', 'node-search', query],
    queryFn: () => searchNodes(query),
  })

  const merge = useMutation({
    mutationFn: () => mergeCandidate(candidate.id, chosen ?? ''),
    onSuccess: (node) => {
      pushToast('success', t('review.toast.merged', { ip: candidate.ip, name: node.name }))
      onDone()
      onClose()
    },
    onError: (e) => setError(problemText(e, { ip: candidate.ip })),
  })

  return (
    <Dialog
      open
      title={t('review.mergeDialog.title', { ip: candidate.ip })}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!chosen}
            loading={merge.isPending}
            onClick={() => merge.mutate()}
          >
            {t('review.mergeDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.page}>
        <p className={styles.muted}>{t('review.mergeDialog.help')}</p>
        {error ? (
          <Callout tone="bad" icon="alert" role="alert">
            {error}
          </Callout>
        ) : null}
        <Field label={t('review.mergeDialog.search')}>
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
        </Field>
        {nodes.isError ? (
          <Callout tone="bad" icon="alert" role="alert">
            {problemText(nodes.error)}
          </Callout>
        ) : (
          <div
            className={styles.pickList}
            role="group"
            aria-label={t('review.mergeDialog.results')}
            aria-busy={nodes.isPending}
          >
            {(nodes.data ?? []).length === 0 && !nodes.isPending ? (
              <p className={styles.muted}>{t('review.mergeDialog.none')}</p>
            ) : null}
            {(nodes.data ?? []).map((n) => (
              <button
                key={n.id}
                type="button"
                className={styles.pickItem}
                aria-pressed={chosen === n.id}
                onClick={() => setChosen(n.id)}
              >
                <span>{n.name}</span>
                <span className={styles.muted}>{n.zone}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  )
}

export function IgnoreDialog({
  candidates,
  onClose,
  onDone,
}: {
  candidates: Candidate[]
  onClose: () => void
  onDone: () => void
}) {
  const { t } = useTranslation('discovery')
  const [by, setBy] = useState<'ip' | 'mac'>('ip')
  const [error, setError] = useState<string | null>(null)
  const single = candidates.length === 1 ? candidates[0] : undefined
  const noMac = candidates.some((c) => !c.mac)

  const ignore = useMutation({
    mutationFn: async () => {
      const outcome = await runBulk(candidates, (c) =>
        ignoreCandidate(c.id, by).then(() => undefined),
      )
      if (outcome.failed.length > 0) {
        throw new Error(outcome.failed[0]?.message ?? '')
      }
      return outcome
    },
    onSuccess: () => {
      pushToast(
        'info',
        single
          ? t('review.toast.ignored', { ip: single.ip })
          : t('review.toast.ignoredMany', { count: candidates.length }),
      )
      onDone()
      onClose()
    },
    onError: (e) => setError(e instanceof Error && e.message ? e.message : problemText(e)),
  })

  return (
    <Dialog
      open
      size="sm"
      title={
        single
          ? t('review.ignoreDialog.title', { ip: single.ip })
          : t('review.ignoreDialog.titleMany', { count: candidates.length })
      }
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={ignore.isPending} onClick={() => ignore.mutate()}>
            {t('review.ignoreDialog.confirm')}
          </Button>
        </>
      }
    >
      <div className={styles.page}>
        {error ? (
          <Callout tone="bad" icon="alert" role="alert">
            {error}
          </Callout>
        ) : null}
        <RadioGroup
          name="ignore-by"
          label={t('review.ignoreDialog.by')}
          value={by}
          onChange={(v) => setBy(v === 'mac' ? 'mac' : 'ip')}
          options={[
            { value: 'ip', label: t('review.ignoreDialog.byIp') },
            {
              value: 'mac',
              label: t('review.ignoreDialog.byMac'),
              hint: noMac ? t('review.ignoreDialog.noMac') : undefined,
            },
          ]}
        />
      </div>
    </Dialog>
  )
}
