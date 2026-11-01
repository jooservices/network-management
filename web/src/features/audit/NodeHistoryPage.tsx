import { Link, useParams } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { NodeHistory } from './NodeHistory'

// Mounted on /audit/node/$nodeId until the inventory detail page hosts <NodeHistory />.
export function NodeHistoryPage() {
  const { t } = useTranslation('audit')
  const { nodeId } = useParams({ from: '/_app/audit/node/$nodeId' })
  return (
    <article className={styles.page}>
      <header className={styles.pageHead}>
        <div>
          <h1>{t('history.title')}</h1>
          <p>{t('history.pageTitle', { id: nodeId })}</p>
        </div>
        <Link to="/audit" className="btn">
          {t('history.back')}
        </Link>
      </header>
      <NodeHistory nodeId={nodeId} />
    </article>
  )
}
