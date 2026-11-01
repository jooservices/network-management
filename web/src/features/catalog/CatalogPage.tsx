import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { Tabs } from '@/ui/overlay/Tabs'
import { useUrlFilters } from '@/ui/table/urlFilters'
import { catalogKinds, type CatalogKind } from './api'
import { BrowseTab } from './BrowseTab'
import { PackTab } from './PackTab'

export function CatalogPage() {
  const { t } = useTranslation('catalog')
  const { filters, setFilter } = useUrlFilters(['tab'])
  const kind = catalogKinds.find((id) => id === filters.tab)
  const value = kind ?? (filters.tab === 'pack' ? 'pack' : 'models')

  return (
    <article className={styles.page}>
      <header className={styles.pageHead}>
        <div>
          <h1>{t('title')}</h1>
          <p>{t('intro')}</p>
        </div>
      </header>
      <Tabs
        label={t('tabsLabel')}
        value={value}
        onChange={(id) => setFilter('tab', id === 'models' ? '' : id)}
        tabs={[
          ...catalogKinds.map((id) => ({ id, label: t(`tabs.${id}`) })),
          { id: 'pack', label: t('tabs.pack') },
        ]}
      >
        {value === 'pack' ? <PackTab /> : <BrowseTab key={value} kind={value as CatalogKind} />}
      </Tabs>
    </article>
  )
}
