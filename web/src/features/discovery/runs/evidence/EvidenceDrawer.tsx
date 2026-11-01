import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { ApiError } from '@/api/client'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import { Drawer } from '@/ui/overlay/Drawer'
import type { HostOutcome } from '../../api'
import { hostErrorMessage } from '../../errors'
import { Callout } from '../../shared'
import styles from '../../discovery.module.css'

type DetailEvidence = { source?: string; rule?: string; value?: string; weight?: number }

function asList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

async function downloadSnapshot(runId: string, ip: string): Promise<void> {
  const response = await fetch(
    `/api/v1/discovery/runs/${encodeURIComponent(runId)}/hosts/${encodeURIComponent(ip)}/snapshot`,
    { credentials: 'include' },
  )
  if (!response.ok) {
    throw new ApiError(response.status, {})
  }
  const blob = await response.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `snapshot-${ip}.json`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function EvidenceDrawer({
  runId,
  host,
  onClose,
}: {
  runId: string
  host: HostOutcome
  onClose: () => void
}) {
  const { t } = useTranslation('discovery')
  const { can } = usePermissions()
  const [expired, setExpired] = useState(false)
  const allowed = can('org.manage')
  const methods = asList(host.detail.methods)
  const confidence = typeof host.detail.confidence === 'number' ? host.detail.confidence : null
  const evidence = Array.isArray(host.detail.evidence)
    ? (host.detail.evidence as DetailEvidence[])
    : []
  const rtt = typeof host.detail.rtt_ms === 'number' ? host.detail.rtt_ms : null
  const model = typeof host.detail.model === 'string' ? host.detail.model : null
  const snmpProfile = typeof host.detail.snmp_profile === 'string' ? host.detail.snmp_profile : null
  const failure = host.error_code ? hostErrorMessage(host.error_code) : null

  const download = useMutation({
    mutationFn: () => downloadSnapshot(runId, host.ip),
    onSuccess: () => {
      setExpired(false)
      pushToast('success', t('evidence.downloaded'))
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) {
        setExpired(true)
      } else {
        pushToast('error', t('evidence.downloadFailed'))
      }
    },
  })

  return (
    <Drawer open title={t('evidence.title', { ip: host.ip })} onClose={onClose}>
      <div className={styles.page}>
        {failure ? (
          <Callout tone="bad" icon="alert">
            {failure.text}
          </Callout>
        ) : null}
        <dl className={styles.kv}>
          <dt>{t('evidence.methods')}</dt>
          <dd>{methods.length > 0 ? methods.join(', ') : t('evidence.noMethods')}</dd>
          <dt>{t('evidence.responseTime')}</dt>
          <dd>{rtt === null ? t('none') : t('evidence.ms', { count: rtt })}</dd>
          <dt>{t('evidence.snmpProfile')}</dt>
          <dd>{snmpProfile ?? t('evidence.noSnmp')}</dd>
          <dt>{t('evidence.guess')}</dt>
          <dd>{model ?? t('none')}</dd>
          <dt>{t('evidence.confidence')}</dt>
          <dd>{confidence === null ? t('none') : `${confidence}%`}</dd>
        </dl>
        <h3>{t('evidence.matches')}</h3>
        {evidence.length > 0 ? (
          <ul className={styles.list}>
            {evidence.map((entry, index) => (
              <li key={`${entry.rule ?? entry.source ?? 'e'}-${index}`}>
                {t('evidence.match', {
                  rule: entry.rule ?? entry.source ?? t('none'),
                  value: entry.value ?? t('none'),
                  weight: entry.weight ?? 0,
                })}
              </li>
            ))}
          </ul>
        ) : (
          <p className={styles.muted}>{t('evidence.noMatches')}</p>
        )}
        <h3>{t('evidence.snapshot')}</h3>
        <div className={styles.row}>
          <Button
            variant="secondary"
            disabled={!allowed}
            loading={download.isPending}
            onClick={() => download.mutate()}
          >
            <UiIcon name="download" size={16} />
            {t('evidence.download')}
          </Button>
          {allowed ? null : <span className={styles.muted}>{t('evidence.ownerOnly')}</span>}
        </div>
        {expired ? (
          <Callout tone="warn" icon="info" role="alert">
            {t('evidence.expired')}
          </Callout>
        ) : null}
      </div>
    </Drawer>
  )
}
