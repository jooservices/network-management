import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/features/shared/Badge'
import styles from '@/features/shared/admin.module.css'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchRoles } from './api'

export function RolesTab() {
  const { t } = useTranslation('users')
  const roles = useQuery({ queryKey: ['roles'], queryFn: fetchRoles })
  if (roles.isPending) return <LoadingSkeleton rows={4} />
  if (roles.isError) return <ErrorState error={roles.error} onRetry={() => void roles.refetch()} />
  if (roles.data.length === 0) return <EmptyState title={t('roles.empty')} />
  return (
    <div className={styles.stack}>
      <p className={styles.muted}>{t('roles.intro')}</p>
      {roles.data.map((role) => (
        <section key={role.name} className={styles.fieldset} aria-labelledby={`role-${role.name}`}>
          <div className={styles.toolbar}>
            <h3 id={`role-${role.name}`}>{role.name}</h3>
            <Badge
              tone={role.requires_totp ? 'info' : 'muted'}
              icon={role.requires_totp ? 'lock' : undefined}
            >
              {role.requires_totp ? t('roles.totpRequired') : t('roles.totpOptional')}
            </Badge>
          </div>
          <p className={styles.muted}>{role.description}</p>
          <ul className={styles.chips} aria-label={t('roles.permissions')}>
            {role.permissions.map((permission) => (
              <li key={permission} style={{ listStyle: 'none' }}>
                <span className={`${styles.badge} ${styles.muted} ${styles.mono}`}>
                  {permission}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}
