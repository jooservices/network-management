import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { StatusBadge, statusNames } from '@/ui/display/StatusBadge'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { DataTable, type Column } from '@/ui/table/DataTable'
import { fetchMetrics, fetchZoneNames, type MetricsRow } from './api'
import { Sparkline } from './Sparkline'
import local from './metrics.module.css'

const ms = (v: number | null) => (v === null ? '—' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`)

export function MetricsPage() {
  const { t } = useTranslation('metrics')
  const [draft, setDraft] = useState('')
  const [q, setQ] = useState('')
  const [zone, setZone] = useState('')
  const [status, setStatus] = useState('')

  useEffect(() => {
    const timer = window.setTimeout(() => setQ(draft), 300)
    return () => window.clearTimeout(timer)
  }, [draft])

  const zones = useQuery({ queryKey: ['zones'], queryFn: fetchZoneNames })
  const query = useInfiniteQuery({
    queryKey: ['metrics-overview', q, zone, status],
    queryFn: ({ pageParam }) => fetchMetrics({ q, zone, status }, pageParam),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    refetchInterval: 30_000,
  })
  const rows = query.data?.pages.flatMap((p) => p.items) ?? []
  const total = query.data?.pages[0]?.total ?? 0
  const filtered = Boolean(q || zone || status)

  const columns: Column<MetricsRow>[] = [
    {
      id: 'name',
      header: t('columns.device'),
      sortValue: (r) => r.name.toLowerCase(),
      cell: (r) => (
        <Link to="/inventory/$nodeId" params={{ nodeId: r.node_id }} search={{ tab: 'overview' }}>
          {r.name}
        </Link>
      ),
    },
    { id: 'zone', header: t('columns.zone'), sortValue: (r) => r.zone, cell: (r) => r.zone },
    {
      id: 'status',
      header: t('columns.status'),
      sortValue: (r) => r.state,
      cell: (r) => <StatusBadge status={r.state} />,
    },
    {
      id: 'latency',
      header: t('columns.latency'),
      sortValue: (r) => r.latency_ms ?? -1,
      cell: (r) => ms(r.latency_ms),
    },
    {
      id: 'avg',
      header: t('columns.average'),
      sortValue: (r) => r.avg_ms ?? -1,
      cell: (r) => ms(r.avg_ms),
    },
    {
      id: 'max',
      header: t('columns.slowest'),
      sortValue: (r) => r.max_ms ?? -1,
      cell: (r) => ms(r.max_ms),
    },
    {
      id: 'loss',
      header: t('columns.loss'),
      sortValue: (r) => r.loss_pct,
      cell: (r) => (r.samples ? `${r.loss_pct}%` : '—'),
    },
    {
      id: 'uptime',
      header: t('columns.uptime'),
      sortValue: (r) => r.uptime_24h ?? -1,
      cell: (r) => (r.uptime_24h === null ? t('notChecked') : `${r.uptime_24h}%`),
    },
    {
      id: 'trend',
      header: t('columns.trend'),
      cell: (r) => <Sparkline points={r.spark} label={t('trendLabel', { name: r.name })} />,
    },
  ]

  return (
    <section className={styles.page} aria-labelledby="metrics-title">
      <header className={styles.head}>
        <div>
          <h1 id="metrics-title">{t('title')}</h1>
          <p className={styles.lead}>{t('lead')}</p>
        </div>
      </header>
      <div className={local.filters} role="search">
        <Field label={t('filters.search')}>
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('filters.searchPlaceholder')}
          />
        </Field>
        <Field label={t('filters.zone')}>
          <Select
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            placeholder={t('filters.anyZone')}
            options={(zones.data?.items ?? []).map((z) => ({ value: z.name, label: z.name }))}
          />
        </Field>
        <Field label={t('filters.status')}>
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            placeholder={t('filters.anyStatus')}
            options={statusNames.map((s) => ({ value: s, label: t(`status.${s}`) }))}
          />
        </Field>
      </div>
      <DataTable<MetricsRow>
        tableId="metrics"
        caption={t('caption')}
        columns={columns}
        rows={rows}
        getRowId={(r) => r.node_id}
        rowLabel={(r) => r.name}
        persistColumns={false}
        state={
          query.isPending
            ? 'loading'
            : query.isError
              ? 'error'
              : rows.length === 0
                ? filtered
                  ? 'filtered'
                  : 'empty'
                : 'ready'
        }
        error={query.error}
        onRetry={() => void query.refetch()}
        onClearFilters={() => {
          setDraft('')
          setZone('')
          setStatus('')
        }}
      />
      <p className={styles.lead} aria-live="polite">
        {t('count', { shown: rows.length, total })}
      </p>
      {query.hasNextPage ? (
        <Button onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {t('more')}
        </Button>
      ) : null}
    </section>
  )
}
