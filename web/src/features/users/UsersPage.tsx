import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import styles from '@/features/shared/admin.module.css'
import { TokensTab } from '@/features/tokens/TokensTab'
import { Tabs } from '@/ui/overlay/Tabs'
import { useUrlFilters } from '@/ui/table/urlFilters'
import { PeopleTab } from './PeopleTab'
import { RolesTab } from './RolesTab'

const tabIds = ['people', 'roles', 'tokens'] as const

export function UsersPage() {
  const { t } = useTranslation('users')
  const { can } = usePermissions()
  const { filters, setFilter } = useUrlFilters(['tab'])
  const value = tabIds.find((id) => id === filters.tab) ?? 'people'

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
        onChange={(id) => setFilter('tab', id === 'people' ? '' : id)}
        tabs={[
          { id: 'people', label: t('tabs.people') },
          { id: 'roles', label: t('tabs.roles') },
          { id: 'tokens', label: t('tabs.tokens') },
        ]}
      >
        {value === 'people' ? <PeopleTab /> : null}
        {value === 'roles' ? <RolesTab /> : null}
        {value === 'tokens' ? <TokensTab key={String(can('tokens.manage'))} /> : null}
      </Tabs>
    </article>
  )
}
