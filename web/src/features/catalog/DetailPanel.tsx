import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/features/shared/Badge'
import { Button } from '@/ui/form/Button'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchCatalogEntry, type CatalogEntry, type CatalogKind } from './api'
import styles from './catalog.module.css'

export function EntryBadges({ entry }: { entry: CatalogEntry }) {
  const { t } = useTranslation('catalog')
  return (
    <span className={styles.badges}>
      <Badge tone={entry.source === 'pack' ? 'info' : 'muted'}>
        {entry.source === 'pack' ? t('badge.pack') : t('badge.local')}
      </Badge>
      {entry.needs_review ? <Badge tone="warn">{t('badge.review')}</Badge> : null}
      {entry.retired ? <Badge tone="bad">{t('badge.retired')}</Badge> : null}
    </span>
  )
}

function List({ values }: { values?: readonly string[] }) {
  const { t } = useTranslation('catalog')
  return values && values.length > 0 ? <>{values.join(', ')}</> : <>{t('detail.none')}</>
}

export function DetailPanel({
  kind,
  id,
  onClose,
}: {
  kind: CatalogKind
  id: string
  onClose: () => void
}) {
  const { t } = useTranslation('catalog')
  const entry = useQuery({
    queryKey: ['catalog', 'entry', kind, id],
    queryFn: () => fetchCatalogEntry(kind, id),
  })

  if (entry.isPending)
    return (
      <aside className={styles.panel} aria-label={t('detail.loading')}>
        <LoadingSkeleton rows={5} />
      </aside>
    )
  if (entry.isError)
    return (
      <aside className={styles.panel} aria-label={t('detail.loading')}>
        <ErrorState error={entry.error} onRetry={() => void entry.refetch()} />
      </aside>
    )

  const e = entry.data
  const used =
    e.used_count === 0
      ? t('detail.usedByNone')
      : e.used_count === 1
        ? t('detail.usedByOne')
        : t('detail.usedBy', { count: e.used_count })
  return (
    <aside className={styles.panel} aria-label={t('detail.region', { name: e.name })}>
      <div className={styles.panelHead}>
        <h2>{e.name}</h2>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label={t('detail.close')}>
          {t('detail.closeShort')}
        </Button>
      </div>
      <EntryBadges entry={e} />
      {e.source === 'pack' ? <p className={styles.hint}>{t('readOnly')}</p> : null}
      <dl className={styles.facts}>
        <dt>{t('detail.slug')}</dt>
        <dd className={styles.slug}>{e.slug}</dd>
        <dt>{t('detail.source')}</dt>
        <dd>
          {e.source === 'pack'
            ? t('detail.packVersion', { version: e.pack_version ?? '' })
            : t('badge.local')}
        </dd>
        {e.vendor && kind !== 'vendors' ? (
          <>
            <dt>{t('detail.vendor')}</dt>
            <dd>{e.vendor.name}</dd>
          </>
        ) : null}
        {e.series ? (
          <>
            <dt>{t('detail.series')}</dt>
            <dd>{e.series.name}</dd>
          </>
        ) : null}
        {kind === 'models' ? (
          <>
            <dt>{t('detail.category')}</dt>
            <dd>
              {e.category
                ? t(`categories.${e.category as 'router'}`, { defaultValue: e.category })
                : t('detail.none')}
            </dd>
            <dt>{t('detail.formFactor')}</dt>
            <dd>{e.form_factor || t('detail.none')}</dd>
            <dt>{t('detail.platform')}</dt>
            <dd>{e.platform?.name ?? t('detail.none')}</dd>
            <dt>{t('detail.ports')}</dt>
            <dd>
              {e.ports && e.ports.length > 0
                ? e.ports
                    .map((p) =>
                      t('detail.portLine', { count: p.count, speed: p.speed, type: p.type }),
                    )
                    .join(', ')
                : t('detail.none')}
            </dd>
            <dt>{t('detail.sysObjectId')}</dt>
            <dd>
              <List values={e.sysobjectid_prefixes} />
            </dd>
            <dt>{t('detail.lldp')}</dt>
            <dd>
              <List values={e.lldp_strings} />
            </dd>
            <dt>{t('detail.oui')}</dt>
            <dd>
              <List values={e.oui_hints} />
            </dd>
          </>
        ) : null}
        {kind === 'vendors' ? (
          <>
            <dt>{t('detail.contents')}</dt>
            <dd>
              {t('counts.vendor', { series: e.series_count ?? 0, models: e.model_count ?? 0 })}
            </dd>
          </>
        ) : null}
        {kind === 'series' ? (
          <>
            <dt>{t('detail.contents')}</dt>
            <dd>{t('counts.series', { models: e.model_count ?? 0 })}</dd>
          </>
        ) : null}
        <dt>{t('detail.aliases')}</dt>
        <dd>
          <List values={e.aliases} />
        </dd>
      </dl>
      <div>
        <p data-testid="used-by">{used}</p>
        {e.used_count > 0 ? (
          <a href={`/inventory?q=${encodeURIComponent(e.name)}`}>{t('detail.usedByLink')}</a>
        ) : null}
      </div>
    </aside>
  )
}
