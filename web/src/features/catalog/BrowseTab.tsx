import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { ActionDialog } from '@/features/shared/ActionDialog'
import { Badge } from '@/features/shared/Badge'
import { problemCode } from '@/features/shared/fieldErrors'
import styles from '@/features/shared/admin.module.css'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { useUrlFilters } from '@/ui/table/urlFilters'
import {
  categories,
  fetchCatalog,
  setCatalogRetired,
  type CatalogEntry,
  type CatalogKind,
} from './api'
import local from './catalog.module.css'
import { DetailPanel, EntryBadges } from './DetailPanel'
import { LocalCatalogEntryDialog } from './EntryDialog'

const keys = ['q', 'source', 'category', 'vendor', 'review', 'used', 'retired', 'entry'] as const
const PAGE = 100

export function BrowseTab({ kind }: { kind: CatalogKind }) {
  const { t } = useTranslation(['catalog', 'ui'])
  const { can } = usePermissions()
  const queryClient = useQueryClient()
  const { filters, setFilter, clear } = useUrlFilters(keys)
  const [limit, setLimit] = useState(PAGE)
  const [adding, setAdding] = useState(false)
  const [toggle, setToggle] = useState<CatalogEntry | null>(null)
  const canWrite = can('catalog.write')
  const reason = canWrite ? undefined : 'catalog.write'

  const list = useQuery({
    queryKey: ['catalog', 'list', kind, filters, limit],
    queryFn: () =>
      fetchCatalog(kind, {
        q: filters.q.trim(),
        source: filters.source,
        category: kind === 'models' ? filters.category : '',
        vendor: kind === 'vendors' ? '' : filters.vendor,
        needs_review: filters.review === '1',
        used: filters.used === '1',
        include_retired: filters.retired === '1',
        limit,
      }),
    placeholderData: keepPreviousData,
  })
  const vendors = useQuery({
    queryKey: ['catalog', 'options', 'vendors'],
    queryFn: () => fetchCatalog('vendors', { limit: 500 }),
    enabled: kind !== 'vendors',
  })

  const mutation = useMutation({
    mutationFn: (entry: CatalogEntry) => setCatalogRetired(kind, entry.id, !entry.retired),
    onSuccess: (entry) => {
      void queryClient.invalidateQueries({ queryKey: ['catalog'] })
      pushToast(
        'ok',
        t(entry.retired ? 'catalog:toast.retired' : 'catalog:toast.restored', { name: entry.name }),
      )
      setToggle(null)
    },
  })

  if (list.isPending) return <LoadingSkeleton rows={8} />
  if (list.isError) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />

  const page = list.data
  const q = filters.q.trim()
  const filtering = Boolean(
    q ||
    filters.source ||
    filters.category ||
    filters.vendor ||
    filters.review ||
    filters.used ||
    filters.retired,
  )
  const selected = filters.entry
  const toggleCode = problemCode(mutation.error)
  const toggleError = mutation.isError
    ? (toggleCode && t(`catalog:errors.${toggleCode}`, { defaultValue: '' })) ||
      messageForError(mutation.error) ||
      t('catalog:errors.generic')
    : null

  const categoryLabel = (c: string) =>
    t(`catalog:categories.${c as (typeof categories)[number]}`, { defaultValue: c })
  const noun = (key: CatalogKind) => t(`catalog:tabs.${key}`)

  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        <label>
          <span className="sr-only">{t('catalog:filters.search')}</span>
          <Input
            type="search"
            aria-label={t('catalog:filters.search')}
            placeholder={t('catalog:filters.searchPlaceholder')}
            value={filters.q}
            onChange={(e) => setFilter('q', e.target.value)}
          />
        </label>
        <Select
          aria-label={t('catalog:filters.source')}
          value={filters.source}
          options={[
            { value: '', label: t('catalog:filters.allSources') },
            { value: 'pack', label: t('catalog:filters.sourcePack') },
            { value: 'local', label: t('catalog:filters.sourceLocal') },
          ]}
          onChange={(e) => setFilter('source', e.target.value)}
        />
        {kind !== 'vendors' ? (
          <Select
            aria-label={t('catalog:filters.vendor')}
            value={filters.vendor}
            options={[
              { value: '', label: t('catalog:filters.allVendors') },
              ...(vendors.data?.items ?? []).map((v) => ({ value: v.slug, label: v.name })),
            ]}
            onChange={(e) => setFilter('vendor', e.target.value)}
          />
        ) : null}
        {kind === 'models' ? (
          <Select
            aria-label={t('catalog:filters.category')}
            value={filters.category}
            options={[
              { value: '', label: t('catalog:filters.allCategories') },
              ...categories.map((c) => ({ value: c, label: t(`catalog:categories.${c}`) })),
            ]}
            onChange={(e) => setFilter('category', e.target.value)}
          />
        ) : null}
        <span className={local.check}>
          <Checkbox
            label={t('catalog:filters.needsReview')}
            checked={filters.review === '1'}
            onChange={(on) => setFilter('review', on ? '1' : '')}
          />
        </span>
        <span className={local.check}>
          <Checkbox
            label={t('catalog:filters.used')}
            checked={filters.used === '1'}
            onChange={(on) => setFilter('used', on ? '1' : '')}
          />
        </span>
        <span className={local.check}>
          <Checkbox
            label={t('catalog:filters.retired')}
            checked={filters.retired === '1'}
            onChange={(on) => setFilter('retired', on ? '1' : '')}
          />
        </span>
        <Button variant="primary" disabledReason={reason} onClick={() => setAdding(true)}>
          {t('catalog:add')}
        </Button>
      </div>

      <div className={`${local.layout} ${selected ? '' : local.layoutSingle}`}>
        <div className={styles.stack}>
          {page.items.length === 0 ? (
            filters.review === '1' && !q && !filters.source ? (
              <EmptyState icon="check" title={t('catalog:nothingToReview')} />
            ) : (
              <EmptyState
                icon="info"
                title={
                  q
                    ? t('catalog:noMatch.titleQuery', { q })
                    : filtering
                      ? t('catalog:noMatch.title')
                      : t('catalog:empty.title')
                }
                text={filtering ? undefined : t('catalog:empty.text')}
                action={
                  <div className={styles.toolbar}>
                    {filtering ? (
                      <Button onClick={clear}>{t('catalog:noMatch.clear')}</Button>
                    ) : null}
                    <Button
                      variant="primary"
                      disabledReason={reason}
                      onClick={() => setAdding(true)}
                    >
                      {t('catalog:add')}
                    </Button>
                  </div>
                }
              />
            )
          ) : (
            <div className={styles.scroll}>
              <table className={styles.table}>
                <caption className="sr-only">{noun(kind)}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('catalog:columns.name')}</th>
                    {kind !== 'vendors' ? <th scope="col">{t('catalog:columns.vendor')}</th> : null}
                    {kind === 'models' ? (
                      <th scope="col">{t('catalog:columns.category')}</th>
                    ) : null}
                    {kind === 'vendors' || kind === 'series' ? (
                      <th scope="col">{t('catalog:columns.counts')}</th>
                    ) : null}
                    <th scope="col">{t('catalog:columns.used')}</th>
                    <th scope="col">{t('catalog:columns.source')}</th>
                    <th scope="col">
                      <span className="sr-only">{t('catalog:columns.state')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((entry) => (
                    <tr
                      key={entry.id}
                      className={entry.id === selected ? local.selected : undefined}
                    >
                      <td>
                        <button
                          type="button"
                          className={local.nameButton}
                          aria-pressed={entry.id === selected}
                          onClick={() => setFilter('entry', entry.id === selected ? '' : entry.id)}
                        >
                          {entry.name}
                        </button>
                        {kind === 'models' && entry.series ? (
                          <div className={styles.muted}>{entry.series.name}</div>
                        ) : null}
                      </td>
                      {kind !== 'vendors' ? <td>{entry.vendor?.name ?? '—'}</td> : null}
                      {kind === 'models' ? (
                        <td>{entry.category ? categoryLabel(entry.category) : '—'}</td>
                      ) : null}
                      {kind === 'vendors' ? (
                        <td className={styles.nowrap}>
                          {t('catalog:counts.vendor', {
                            series: entry.series_count ?? 0,
                            models: entry.model_count ?? 0,
                          })}
                        </td>
                      ) : null}
                      {kind === 'series' ? (
                        <td className={styles.nowrap}>
                          {t('catalog:counts.series', { models: entry.model_count ?? 0 })}
                        </td>
                      ) : null}
                      <td>{entry.used_count}</td>
                      <td>
                        <EntryBadges entry={entry} />
                      </td>
                      <td>
                        <div className={styles.cellActions}>
                          {entry.source === 'pack' ? (
                            <Badge tone="muted">{t('catalog:readOnly')}</Badge>
                          ) : (
                            <Button
                              size="sm"
                              disabledReason={reason}
                              aria-label={t(
                                entry.retired
                                  ? 'catalog:actions.restoreFor'
                                  : 'catalog:actions.retireFor',
                                {
                                  name: entry.name,
                                },
                              )}
                              onClick={() => {
                                mutation.reset()
                                setToggle(entry)
                              }}
                            >
                              {entry.retired
                                ? t('catalog:actions.restore')
                                : t('catalog:actions.retire')}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {page.items.length > 0 ? (
            <div className={local.footer}>
              <span className={styles.muted} data-testid="showing">
                {t('catalog:showing', { shown: page.items.length, total: page.total })}
              </span>
              {page.items.length < page.total ? (
                <Button onClick={() => setLimit(limit + PAGE)}>{t('catalog:showMore')}</Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {selected ? (
          <DetailPanel kind={kind} id={selected} onClose={() => setFilter('entry', '')} />
        ) : null}
      </div>

      {adding ? (
        <LocalCatalogEntryDialog kind={kind} initialName={q} onClose={() => setAdding(false)} />
      ) : null}
      {toggle ? (
        <ActionDialog
          title={t(toggle.retired ? 'catalog:restore.title' : 'catalog:retire.title', {
            name: toggle.name,
          })}
          text={t(toggle.retired ? 'catalog:restore.text' : 'catalog:retire.text')}
          confirmLabel={t(toggle.retired ? 'catalog:restore.confirm' : 'catalog:retire.confirm')}
          danger={!toggle.retired}
          pending={mutation.isPending}
          error={toggleError}
          onConfirm={() => mutation.mutate(toggle)}
          onClose={() => {
            mutation.reset()
            setToggle(null)
          }}
        />
      ) : null}
    </div>
  )
}
