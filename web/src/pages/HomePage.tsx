import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { fetchBackendVersion } from '@/api/version'
import styles from './HomePage.module.css'

export function HomePage() {
  const { t } = useTranslation(['home', 'common'])
  const version = useQuery({
    queryKey: ['backend-version'],
    queryFn: fetchBackendVersion,
  })

  let content
  if (version.isPending || (version.isFetching && version.data === undefined)) {
    content = (
      <div
        className={styles.skeleton}
        role="status"
        aria-busy="true"
        aria-label={t('home:loading')}
      >
        <span className={styles.bar} />
        <span className={styles.barShort} />
      </div>
    )
  } else if (version.isError || version.data === undefined) {
    content = (
      <div className={styles.error} role="alert">
        <p>{t('home:unreachable')}</p>
        <button type="button" className={styles.retry} onClick={() => void version.refetch()}>
          {t('common:retry')}
        </button>
      </div>
    )
  } else {
    content = (
      <dl className={styles.facts}>
        <div>
          <dt>{t('home:versionLabel')}</dt>
          <dd>{version.data.version}</dd>
        </div>
        <div>
          <dt>{t('home:commitLabel')}</dt>
          <dd>{version.data.commit}</dd>
        </div>
        <div>
          <dt>{t('home:builtLabel')}</dt>
          <dd>
            <time dateTime={version.data.built}>{version.data.built}</time>
          </dd>
        </div>
      </dl>
    )
  }

  return (
    <main className={styles.page}>
      <section className={styles.card} aria-labelledby="home-title">
        <h1 id="home-title" className={styles.title}>
          {t('home:title')}
        </h1>
        <p className={styles.intro}>{t('home:intro')}</p>
        {content}
      </section>
    </main>
  )
}
