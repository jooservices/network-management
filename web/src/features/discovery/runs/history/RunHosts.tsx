import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Select } from '@/ui/form/Select'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchHosts, keys, type HostOutcome } from '../../api'
import { hostErrorMessage } from '../../errors'
import { Pill, type Tone } from '../../shared'
import { EvidenceDrawer } from '../evidence/EvidenceDrawer'
import styles from '../../discovery.module.css'

const outcomes = ['created', 'updated', 'queued', 'ignored', 'failed'] as const
const tone: Record<HostOutcome['outcome'], Tone> = {
  created: 'ok',
  updated: 'info',
  queued: 'warn',
  ignored: 'muted',
  failed: 'bad',
}

function FailureText({ code }: { code: string }) {
  const { t } = useTranslation('discovery')
  const [open, setOpen] = useState(false)
  const message = hostErrorMessage(code)
  return (
    <span>
      {message.text}
      {message.known ? null : (
        <>
          {' '}
          <button
            type="button"
            className={styles.link}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {t('hostErrors.details')}
          </button>
          {open ? <code className={styles.mono}> {code}</code> : null}
        </>
      )}
    </span>
  )
}

export function RunHosts({ runId, live }: { runId: string; live: boolean }) {
  const { t } = useTranslation('discovery')
  const [outcome, setOutcome] = useState('')
  const [selected, setSelected] = useState<HostOutcome | null>(null)
  const queryClient = useQueryClient()
  const wasLive = useRef(live)
  const hosts = useQuery({
    queryKey: keys.hosts(runId),
    queryFn: () => fetchHosts(runId),
    refetchInterval: live ? 3000 : false,
  })

  // The last hosts of a scan land with its final state, after the last poll.
  useEffect(() => {
    if (wasLive.current && !live) {
      void queryClient.invalidateQueries({ queryKey: keys.hosts(runId) })
    }
    wasLive.current = live
  }, [live, queryClient, runId])

  if (hosts.isPending) return <LoadingSkeleton rows={4} />
  if (hosts.isError) return <ErrorState error={hosts.error} onRetry={() => void hosts.refetch()} />

  const rows = hosts.data.filter((h) => !outcome || h.outcome === outcome)
  return (
    <section className={styles.page} aria-labelledby="run-hosts-title">
      <div className={styles.rowBetween}>
        <h2 id="run-hosts-title">{t('runs.hosts.title')}</h2>
        <div className={styles.filters}>
          <Field label={t('runs.hosts.filter')}>
            <Select
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
              options={[
                { value: '', label: t('runs.hosts.all') },
                ...outcomes.map((o) => ({ value: o, label: t(`runs.hosts.outcome.${o}`) })),
              ]}
            />
          </Field>
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          icon="scan"
          title={live ? t('runs.hosts.emptyLiveTitle') : t('runs.hosts.emptyTitle')}
          text={hosts.data.length > 0 ? t('runs.hosts.emptyFiltered') : t('runs.hosts.emptyText')}
        />
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{t('runs.hosts.caption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('runs.hosts.ip')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('runs.hosts.mac')}
                </th>
                <th scope="col">{t('runs.hosts.outcomeCol')}</th>
                <th scope="col">{t('runs.hosts.result')}</th>
                <th scope="col">
                  <span className="sr-only">{t('runs.hosts.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((host) => (
                <tr key={host.ip}>
                  <th scope="row" className={styles.mono}>
                    {host.ip}
                  </th>
                  <td className={`${styles.mono} ${styles.hideNarrow}`}>{host.mac ?? t('none')}</td>
                  <td>
                    <Pill tone={tone[host.outcome]}>{t(`runs.hosts.outcome.${host.outcome}`)}</Pill>
                  </td>
                  <td>
                    {host.error_code ? (
                      <FailureText code={host.error_code} />
                    ) : host.node_id ? (
                      <a className={styles.link} href={`/inventory/nodes/${host.node_id}`}>
                        {t('runs.hosts.openNode')}
                      </a>
                    ) : host.outcome === 'queued' ? (
                      <a className={styles.link} href="/discovery?tab=review">
                        {t('runs.hosts.openReview')}
                      </a>
                    ) : (
                      <span className={styles.muted}>{t('none')}</span>
                    )}
                  </td>
                  <td className={styles.actions}>
                    <Button
                      size="sm"
                      aria-label={t('runs.hosts.evidenceFor', { ip: host.ip })}
                      onClick={() => setSelected(host)}
                    >
                      {t('runs.hosts.evidence')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected ? (
        <EvidenceDrawer runId={runId} host={selected} onClose={() => setSelected(null)} />
      ) : null}
    </section>
  )
}
