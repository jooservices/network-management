import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useTopic } from '@/realtime/RealtimeProvider'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Tabs } from '@/ui/overlay/Tabs'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import {
  acceptCandidate,
  fetchCandidates,
  identityGuess,
  keys,
  unignoreCandidate,
  type Candidate,
  type CandidateTab,
} from '../api'
import { problemText } from '../errors'
import { formatWhen } from '../format'
import { useReason, useTimeZone } from '../hooks'
import { Confidence, LiveBanner } from '../shared'
import { AcceptDialog, IgnoreDialog, MergeDialog } from './ReviewDialogs'
import { BulkResult, runBulk, type BulkOutcome } from './bulk'
import { EvidencePopover } from './EvidencePopover'
import styles from '../discovery.module.css'

const tabIds: readonly CandidateTab[] = ['unrecognised', 'suggested', 'conflicts', 'ignored']

type Dialog =
  | { kind: 'accept'; candidate: Candidate }
  | { kind: 'merge'; candidate: Candidate }
  | { kind: 'ignore'; candidates: Candidate[] }
  | null

export function ReviewTab({
  tab,
  onTab,
  onRunScan,
}: {
  tab: CandidateTab
  onTab: (tab: CandidateTab) => void
  onRunScan: () => void
}) {
  const { t } = useTranslation('discovery')
  const queryClient = useQueryClient()
  const reason = useReason()
  const timeZone = useTimeZone()
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [dialog, setDialog] = useState<Dialog>(null)
  const [bulk, setBulk] = useState<BulkOutcome | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)

  const list = useQuery({
    queryKey: [...keys.candidates, tab],
    queryFn: () => fetchCandidates(tab),
  })

  useTopic(
    'discovery.candidates',
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: keys.candidates })
    }, [queryClient]),
  )

  const refresh = useCallback(() => {
    setSelected(new Set())
    void queryClient.invalidateQueries({ queryKey: keys.candidates })
  }, [queryClient])

  const unignore = useMutation({
    mutationFn: (c: Candidate) => unignoreCandidate(c.id),
    onSuccess: (_result, c) => {
      pushToast('info', t('review.toast.unignored', { ip: c.ip }))
      refresh()
    },
    onError: (error) => pushToast('error', problemText(error)),
  })

  const review = reason('discovery.review')
  const counts = list.data?.tab_counts
  const rows = list.data?.items ?? []
  const chosen = rows.filter((c) => selected.has(c.id))

  async function bulkAccept() {
    setBulkBusy(true)
    const outcome = await runBulk(chosen, (c) => acceptCandidate(c.id).then(() => undefined))
    setBulkBusy(false)
    setBulk(outcome)
    refresh()
  }

  function toggle(id: string, on: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  let body
  if (list.isPending) {
    body = <LoadingSkeleton rows={6} />
  } else if (list.isError) {
    body = <ErrorState error={list.error} onRetry={() => void list.refetch()} />
  } else if (rows.length === 0) {
    body =
      tab === 'ignored' ? (
        <EmptyState icon="check" title={t('review.emptyIgnored')} />
      ) : (
        <EmptyState
          icon="check"
          title={t('review.emptyTitle')}
          action={
            <Button variant="primary" onClick={onRunScan}>
              {t('review.runScan')}
            </Button>
          }
        />
      )
  } else {
    body = (
      <>
        {tab !== 'ignored' ? (
          <div className={styles.row}>
            <Checkbox
              label={t('review.selectAll')}
              checked={chosen.length === rows.length}
              onChange={(on) =>
                setSelected(on ? new Set(rows.slice(0, 200).map((c) => c.id)) : new Set())
              }
            />
            <Button
              disabledReason={review}
              disabled={chosen.length === 0}
              loading={bulkBusy}
              onClick={() => void bulkAccept()}
            >
              {t('review.bulkAccept', { count: chosen.length })}
            </Button>
            <Button
              disabledReason={review}
              disabled={chosen.length === 0}
              onClick={() => setDialog({ kind: 'ignore', candidates: chosen })}
            >
              {t('review.bulkIgnore', { count: chosen.length })}
            </Button>
          </div>
        ) : null}
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{t(`review.caption.${tab}`)}</caption>
            <thead>
              <tr>
                {tab !== 'ignored' ? (
                  <th scope="col">
                    <span className="sr-only">{t('review.col.select')}</span>
                  </th>
                ) : null}
                <th scope="col">{t('review.col.ip')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('review.col.mac')}
                </th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('review.col.name')}
                </th>
                <th scope="col">{t('review.col.identity')}</th>
                <th scope="col">{t('review.col.confidence')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('review.col.seen')}
                </th>
                <th scope="col">
                  <span className="sr-only">{t('review.col.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  {tab !== 'ignored' ? (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('review.selectRow', { ip: c.ip })}
                        checked={selected.has(c.id)}
                        onChange={(e) => toggle(c.id, e.target.checked)}
                      />
                    </td>
                  ) : null}
                  <th scope="row" className={styles.mono}>
                    {c.ip}
                  </th>
                  <td className={styles.hideNarrow}>
                    <span className={styles.mono}>{c.mac ?? t('none')}</span>
                  </td>
                  <td className={styles.hideNarrow}>{c.name_guess || t('none')}</td>
                  <td>
                    {identityGuess(c) || (
                      <span className={styles.muted}>{t('review.notRecognised')}</span>
                    )}
                    {c.conflict_reason ? (
                      <div className={`${styles.muted} ${styles.small}`}>{c.conflict_reason}</div>
                    ) : null}
                  </td>
                  <td>
                    <span className={styles.row}>
                      <Confidence value={c.confidence} />
                      <EvidencePopover candidate={c} />
                    </span>
                  </td>
                  <td className={`${styles.hideNarrow} ${styles.small}`}>
                    {t('review.seen', {
                      first: formatWhen(c.first_seen_at, timeZone),
                      last: formatWhen(c.last_seen_at, timeZone),
                    })}
                  </td>
                  <td className={styles.actions}>
                    <span className={styles.cellActions}>
                      {tab === 'ignored' ? (
                        <Button
                          size="sm"
                          disabledReason={review}
                          loading={unignore.isPending && unignore.variables?.id === c.id}
                          aria-label={t('review.unignoreFor', { ip: c.ip })}
                          onClick={() => unignore.mutate(c)}
                        >
                          {t('review.unignore')}
                        </Button>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            variant="primary"
                            disabledReason={review}
                            aria-label={t(
                              tab === 'conflicts' ? 'review.createNewFor' : 'review.acceptFor',
                              { ip: c.ip },
                            )}
                            onClick={() => setDialog({ kind: 'accept', candidate: c })}
                          >
                            {tab === 'conflicts' ? t('review.createNew') : t('review.accept')}
                          </Button>
                          <Button
                            size="sm"
                            disabledReason={review}
                            aria-label={t('review.mergeFor', { ip: c.ip })}
                            onClick={() => setDialog({ kind: 'merge', candidate: c })}
                          >
                            {t('review.merge')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabledReason={review}
                            aria-label={t('review.ignoreFor', { ip: c.ip })}
                            onClick={() => setDialog({ kind: 'ignore', candidates: [c] })}
                          >
                            {t('review.ignore')}
                          </Button>
                        </>
                      )}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  return (
    <div className={styles.page}>
      <LiveBanner />
      <Tabs
        label={t('review.tabsLabel')}
        value={tab}
        onChange={(id) => {
          setSelected(new Set())
          onTab(id as CandidateTab)
        }}
        tabs={tabIds.map((id) => ({
          id,
          label: t(`review.tab.${id}`),
          count: counts?.[id],
        }))}
      >
        {body}
      </Tabs>
      {dialog?.kind === 'accept' ? (
        <AcceptDialog
          candidate={dialog.candidate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog?.kind === 'merge' ? (
        <MergeDialog
          candidate={dialog.candidate}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {dialog?.kind === 'ignore' ? (
        <IgnoreDialog
          candidates={dialog.candidates}
          onClose={() => setDialog(null)}
          onDone={refresh}
        />
      ) : null}
      {bulk ? <BulkResult outcome={bulk} onClose={() => setBulk(null)} /> : null}
    </div>
  )
}
