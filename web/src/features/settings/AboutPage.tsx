import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchVersion } from './api'
import { Time } from './shared'
import styles from './settings.module.css'

export function AboutPage() {
  const { t } = useTranslation('settings')
  const query = useQuery({ queryKey: ['version'], queryFn: fetchVersion })
  if (query.isPending) return <LoadingSkeleton rows={4} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const info = query.data
  return (
    <div className={styles.sections}>
      <section className={styles.card} aria-labelledby="about-title">
        <h2 id="about-title">{t('about.title')}</h2>
        <dl className={styles.kv}>
          <dt>{t('about.version')}</dt>
          <dd>{info.version}</dd>
          <dt>{t('about.commit')}</dt>
          <dd>{info.commit}</dd>
          <dt>{t('about.built')}</dt>
          <dd>
            <Time value={info.built} mode="absolute" />
          </dd>
        </dl>
      </section>
      <section className={styles.card} aria-labelledby="licences-title">
        <h2 id="licences-title">{t('about.licences')}</h2>
        <p>{t('about.licencesText')}</p>
        <p className={styles.muted}>{t('about.licencesPlaceholder')}</p>
      </section>
    </div>
  )
}
