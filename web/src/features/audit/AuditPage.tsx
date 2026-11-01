import { useInfiniteQuery, useMutation } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Can, usePermissions } from '@/app/permissions'
import styles from '@/features/shared/admin.module.css'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { useUrlFilters } from '@/ui/table/urlFilters'
import {
  emptyFilters,
  exportUrl,
  fetchAudit,
  filterKeys,
  verifyAudit,
  type AuditEntry,
  type AuditFilters,
} from './api'
import { AuditDrawer } from './AuditDrawer'
import { AuditTable } from './AuditTable'
import local from './audit.module.css'

const targetTypes = ['node', 'user', 'token', 'credential', 'zone', 'link', 'vault', 'settings']
const textKeys = ['actor', 'action', 'q'] as const

function filtersFrom(values: Record<string, string>): AuditFilters {
  return { ...emptyFilters, ...values }
}

export function AuditPage() {
  const { t } = useTranslation('audit')
  const { can } = usePermissions()
  const { filters: values, setFilter, clear } = useUrlFilters(filterKeys)
  const filters = filtersFrom(values)
  const range = filters.range || '24h'
  const [draft, setDraft] = useState<Record<string, string>>({
    actor: values.actor ?? '',
    action: values.action ?? '',
    q: values.q ?? '',
  })
  const [open, setOpen] = useState<AuditEntry | null>(null)

  // Typing updates the URL after a short pause, so every keystroke is not a request.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      for (const key of textKeys) {
        if ((draft[key] ?? '') !== (values[key] ?? '')) setFilter(key, draft[key] ?? '')
      }
    }, 300)
    return () => window.clearTimeout(timer)
  })

  const query = useInfiniteQuery({
    queryKey: ['audit', filters],
    queryFn: ({ pageParam }) => fetchAudit(filters, pageParam),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  })

  const verify = useMutation({ mutationFn: verifyAudit })

  const entries = query.data?.pages.flatMap((page) => page.items) ?? []
  const filtering = filterKeys.some((key) => Boolean(values[key]))

  function clearAll() {
    setDraft({ actor: '', action: '', q: '' })
    clear()
  }

  return (
    <article className={styles.page}>
      <header className={styles.pageHead}>
        <div>
          <h1>{t('title')}</h1>
          <p>{t('intro')}</p>
        </div>
        <div className={styles.toolbar}>
          <Can permission="settings.write">
            <Button loading={verify.isPending} onClick={() => verify.mutate()}>
              {t('verify')}
            </Button>
          </Can>
          {can('audit.read') ? (
            <a
              className={`btn ${local.exportLink}`}
              href={exportUrl(filters)}
              download="audit-log.csv"
              onClick={() => pushToast('ok', t('exportStarted'))}
            >
              {t('export')}
            </a>
          ) : null}
        </div>
      </header>

      {verify.isSuccess ? (
        <p
          role="status"
          className={`${styles.callout} ${verify.data.intact ? styles.okBox : styles.badBox}`}
        >
          {verify.data.intact ? t('verifyOk') : t('verifyBad', { id: verify.data.first_bad_id })}
        </p>
      ) : null}
      {verify.isError ? (
        <p role="alert" className={`${styles.callout} ${styles.badBox}`}>
          {messageForError(verify.error) ?? t('verifyFailed')}
        </p>
      ) : null}

      <div className={local.filters}>
        <Field label={t('filters.range')}>
          <Select
            value={range}
            options={[
              { value: '24h', label: t('filters.r24h') },
              { value: '7d', label: t('filters.r7d') },
              { value: '30d', label: t('filters.r30d') },
              { value: 'all', label: t('filters.all') },
              { value: 'custom', label: t('filters.custom') },
            ]}
            onChange={(e) => setFilter('range', e.target.value === '24h' ? '' : e.target.value)}
          />
        </Field>
        {range === 'custom' ? (
          <>
            <Field label={t('filters.from')}>
              <Input
                type="date"
                value={filters.from}
                onChange={(e) => setFilter('from', e.target.value)}
              />
            </Field>
            <Field label={t('filters.to')}>
              <Input
                type="date"
                value={filters.to}
                onChange={(e) => setFilter('to', e.target.value)}
              />
            </Field>
          </>
        ) : null}
        <Field label={t('filters.actor')}>
          <Input
            placeholder={t('filters.actorPlaceholder')}
            value={draft.actor}
            onChange={(e) => setDraft({ ...draft, actor: e.target.value })}
          />
        </Field>
        <Field label={t('filters.action')}>
          <Input
            placeholder={t('filters.actionPlaceholder')}
            value={draft.action}
            onChange={(e) => setDraft({ ...draft, action: e.target.value })}
          />
        </Field>
        <Field label={t('filters.targetType')}>
          <Select
            value={filters.target_type}
            options={[
              { value: '', label: t('filters.allTargets') },
              ...targetTypes.map((type) => ({
                value: type,
                label: t(`targets.${type}` as 'targets.node'),
              })),
            ]}
            onChange={(e) => setFilter('target_type', e.target.value)}
          />
        </Field>
        <Field label={t('filters.text')}>
          <Input
            type="search"
            placeholder={t('filters.textPlaceholder')}
            value={draft.q}
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </Field>
      </div>

      {query.isPending ? <LoadingSkeleton rows={8} /> : null}
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : null}
      {query.isSuccess && entries.length === 0 ? (
        <EmptyState
          icon="box"
          title={t('empty.title')}
          text={t('empty.text')}
          action={filtering ? <Button onClick={clearAll}>{t('empty.action')}</Button> : null}
        />
      ) : null}
      {entries.length > 0 ? (
        <>
          <AuditTable entries={entries} onOpen={setOpen} />
          <div className={local.more}>
            {query.hasNextPage ? (
              <Button loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                {t('loadMore')}
              </Button>
            ) : (
              <span>{t('end')}</span>
            )}
          </div>
        </>
      ) : null}
      {open ? <AuditDrawer entry={open} onClose={() => setOpen(null)} /> : null}
    </article>
  )
}
