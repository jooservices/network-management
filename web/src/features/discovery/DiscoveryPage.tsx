import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Can, usePermissions } from '@/app/permissions'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import { Tabs } from '@/ui/overlay/Tabs'
import { NoPermission } from '@/ui/state/NoPermission'
import { AddByIpDialog } from './add-by-ip/AddByIpDialog'
import { fetchCandidates, keys, type CandidateTab } from './api'
import { RunsTab } from './runs/history/RunsTab'
import { RunPage } from './runs/live/RunPage'
import { ReviewTab } from './review/ReviewTab'
import { TargetForm } from './targets/TargetForm'
import { TargetsTab } from './targets/TargetsTab'
import styles from './discovery.module.css'

type Section = 'targets' | 'review' | 'runs'
const reviewTabs: readonly CandidateTab[] = ['unrecognised', 'suggested', 'conflicts', 'ignored']

export type DiscoverySearch = { tab?: string; run?: string }

export function validateDiscoverySearch(search: Record<string, unknown>): DiscoverySearch {
  return {
    tab: typeof search.tab === 'string' ? search.tab : undefined,
    run: typeof search.run === 'string' ? search.run : undefined,
  }
}

function resolve(tab: string | undefined): { section: Section; review: CandidateTab } {
  if (tab === 'runs') return { section: 'runs', review: 'unrecognised' }
  if (tab === 'review') return { section: 'review', review: 'unrecognised' }
  if ((reviewTabs as readonly string[]).includes(tab ?? '')) {
    return { section: 'review', review: tab as CandidateTab }
  }
  return { section: 'targets', review: 'unrecognised' }
}

export function DiscoveryPage() {
  const { t } = useTranslation('discovery')
  const { can, isLoading } = usePermissions()
  const search = useSearch({ strict: false }) as DiscoverySearch
  const navigate = useNavigate()
  const [addByIp, setAddByIp] = useState(false)
  const [addNetwork, setAddNetwork] = useState(false)
  const { section, review } = resolve(search.tab)
  const allowed = isLoading || can('discovery.read')

  const counts = useQuery({
    queryKey: [...keys.candidates, 'unrecognised'],
    queryFn: () => fetchCandidates('unrecognised'),
    enabled: allowed,
  })
  const waiting = counts.data
    ? counts.data.tab_counts.unrecognised +
      counts.data.tab_counts.suggested +
      counts.data.tab_counts.conflicts
    : undefined

  function go(tab: string, run?: string) {
    void navigate({ to: '/discovery', search: { tab, run } })
  }

  if (!allowed) {
    return <NoPermission permission="discovery.read" />
  }

  return (
    <article className={styles.page}>
      <div className={styles.head}>
        <div>
          <h1>{t('title')}</h1>
          <p className={styles.sub}>{t('intro')}</p>
        </div>
        <Can permission="discovery.run" mode="hide">
          <Button onClick={() => setAddByIp(true)}>
            <UiIcon name="scan" size={16} />
            {t('addByIp.open')}
          </Button>
        </Can>
      </div>
      {search.run ? (
        <RunPage runId={search.run} />
      ) : (
        <Tabs
          label={t('sections')}
          value={section}
          onChange={(id) => go(id === 'review' ? review : id)}
          tabs={[
            { id: 'targets', label: t('tabs.targets') },
            { id: 'review', label: t('tabs.review'), count: waiting },
            { id: 'runs', label: t('tabs.runs') },
          ]}
        >
          {section === 'targets' ? <TargetsTab onOpenRun={(id) => go('targets', id)} /> : null}
          {section === 'review' ? (
            <ReviewTab tab={review} onTab={(tab) => go(tab)} onRunScan={() => go('targets')} />
          ) : null}
          {section === 'runs' ? <RunsTab onAddNetwork={() => setAddNetwork(true)} /> : null}
        </Tabs>
      )}
      {addByIp ? <AddByIpDialog onClose={() => setAddByIp(false)} /> : null}
      {addNetwork ? <TargetForm onClose={() => setAddNetwork(false)} /> : null}
    </article>
  )
}
