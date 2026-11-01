import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { catalogKinds, fetchPackInfo } from './api'
import local from './catalog.module.css'

export function PackTab() {
  const { t } = useTranslation('catalog')
  const pack = useQuery({ queryKey: ['catalog', 'pack'], queryFn: fetchPackInfo })

  if (pack.isPending) return <LoadingSkeleton rows={4} />
  if (pack.isError) return <ErrorState error={pack.error} onRetry={() => void pack.refetch()} />

  const info = pack.data
  return (
    <section className={local.panel} aria-labelledby="pack-title">
      <h2 id="pack-title">{t('pack.title')}</h2>
      <dl className={local.facts}>
        <dt>{t('pack.version')}</dt>
        <dd data-testid="pack-version">{info.version}</dd>
        <dt>{t('pack.source')}</dt>
        <dd>{info.source === 'embedded' ? t('pack.sourceEmbedded') : info.source}</dd>
      </dl>
      <div className={styles.scroll}>
        <table className={styles.table}>
          <caption className="sr-only">{t('pack.entries')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('pack.entries')}</th>
              <th scope="col">{t('pack.packCount')}</th>
              <th scope="col">{t('pack.localCount')}</th>
            </tr>
          </thead>
          <tbody>
            {catalogKinds.map((kind) => (
              <tr key={kind}>
                <th scope="row">{t(`tabs.${kind}`)}</th>
                <td data-testid={`pack-count-${kind}`}>{info.counts[kind]}</td>
                <td data-testid={`local-count-${kind}`}>{info.local_counts[kind]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={local.hint}>{t('pack.note')}</p>
    </section>
  )
}
