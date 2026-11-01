import type { ErrorComponentProps } from '@tanstack/react-router'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

export function RouteErrorPage({ reset }: ErrorComponentProps) {
  const { t } = useTranslation(['errors', 'common'])
  return (
    <div className="panel-wrap">
      <div className="panel" role="alert">
        <h1>{t('errors:routeTitle')}</h1>
        <p>{t('errors:routeBody')}</p>
        <button type="button" className="btn primary" onClick={() => reset()}>
          {t('common:retry')}
        </button>
      </div>
    </div>
  )
}

export function NotFoundPage() {
  const { t } = useTranslation('errors')
  return (
    <div className="panel" role="region" aria-labelledby="not-found-title">
      <h1 id="not-found-title">{t('notFoundTitle')}</h1>
      <p>{t('notFoundBody')}</p>
      <Link to="/" className="btn primary">
        {t('goDashboard')}
      </Link>
    </div>
  )
}

export function ForbiddenPage() {
  const { t } = useTranslation('errors')
  return (
    <div className="panel-wrap">
      <div className="panel">
        <h1>{t('forbiddenTitle')}</h1>
        <p>{t('forbiddenBody')}</p>
        <Link to="/" className="btn primary">
          {t('goDashboard')}
        </Link>
      </div>
    </div>
  )
}

export function SignInPage() {
  const { t } = useTranslation('errors')
  return (
    <div className="panel-wrap">
      <div className="panel">
        <h1>{t('signInTitle')}</h1>
        <p>{t('signInBody')}</p>
      </div>
    </div>
  )
}

export function NoPermission({ permission }: { permission: string }) {
  const { t } = useTranslation('errors')
  return (
    <div className="panel" role="status">
      <h1>{t('noPermissionTitle')}</h1>
      <p>{t('requiresPermission', { name: permission })}</p>
    </div>
  )
}
