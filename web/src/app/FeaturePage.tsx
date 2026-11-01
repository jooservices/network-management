import { useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { pushToast } from '@/ui/errors/toast'
import { pageKey, shellNavKey } from './labels'
import { navigationItemForPath } from './navigation'
import { Can } from './permissions'
import { useSession } from './session'
import styles from './Shell.module.css'

export function FeaturePage() {
  const { t } = useTranslation(['shell', 'pages'])
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const item = navigationItemForPath(pathname)
  if (!item) {
    return null
  }

  return (
    <article className={styles.page}>
      <h1>{t(shellNavKey(item.id))}</h1>
      <p className={styles.intro}>{t(pageKey(item.id))}</p>
      {item.id === 'dashboard' ? (
        <Can permission="node.write">
          <button
            type="button"
            className="btn primary"
            onClick={() => pushToast('info', t('shell:notAvailable'))}
          >
            {t('shell:addDevice')}
          </button>
        </Can>
      ) : null}
      {item.id === 'users' ? (
        <Can permission="users.write">
          <button
            type="button"
            className="btn primary"
            onClick={() => pushToast('info', t('shell:notAvailable'))}
          >
            {t('shell:invite')}
          </button>
        </Can>
      ) : null}
    </article>
  )
}

export function AccountPage() {
  const { t } = useTranslation(['shell', 'pages'])
  const session = useSession()
  const me = session.me

  return (
    <article className={styles.page}>
      <h1>{t('shell:myAccount')}</h1>
      <p className={styles.intro}>{t('pages:account')}</p>
      {me ? (
        <dl>
          <div>
            <dt>{t('shell:nameLabel')}</dt>
            <dd>{me.display_name}</dd>
          </div>
          <div>
            <dt>{t('shell:emailLabel')}</dt>
            <dd>{me.email}</dd>
          </div>
          <div>
            <dt>{t('shell:roleLabel')}</dt>
            <dd>{me.role}</dd>
          </div>
        </dl>
      ) : null}
    </article>
  )
}
