import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchVaultStatus } from '../api'
import { OwnerOnly, Time } from '../shared'
import styles from '../settings.module.css'

export function VaultPage() {
  return (
    <OwnerOnly>
      <VaultContent />
    </OwnerOnly>
  )
}

function VaultContent() {
  const { t } = useTranslation('settings')
  const query = useQuery({ queryKey: ['vault', 'status'], queryFn: fetchVaultStatus })
  if (query.isPending) return <LoadingSkeleton rows={5} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const status = query.data
  return (
    <section className={styles.card} aria-labelledby="vault-title">
      <h2 id="vault-title">{t('vault.title')}</h2>
      <p className={styles.muted}>{t('vault.intro')}</p>
      {status.unlocked ? null : (
        <div className={`${styles.callout} ${styles.calloutWarn}`} role="status">
          <UiIcon name="lock" size={18} />
          <p>{t('vault.lockedHint')}</p>
        </div>
      )}
      <dl className={styles.kv}>
        <dt>{t('vault.state')}</dt>
        <dd>
          {status.unlocked ? (
            <span className={`${styles.badge} ${styles.badgeOk}`}>
              <UiIcon name="check" size={13} />
              {t('vault.unlocked')}
            </span>
          ) : (
            <span className={`${styles.badge} ${styles.badgeWarn}`}>
              <UiIcon name="lock" size={13} />
              {t('vault.locked')}
            </span>
          )}
          {status.unlocked && status.unlocked_until ? (
            <>
              {' '}
              <span className={styles.muted}>
                <Time value={status.unlocked_until} mode="absolute" />
              </span>
            </>
          ) : null}
        </dd>
        <dt>{t('vault.keyId')}</dt>
        <dd>{status.kek_id}</dd>
        <dt>{t('vault.secrets')}</dt>
        <dd>{status.credentials}</dd>
        <dt>{t('vault.overdue')}</dt>
        <dd>{status.rotation_overdue}</dd>
        <dt>{t('vault.lastReveal')}</dt>
        <dd>{status.last_reveal_at ? <Time value={status.last_reveal_at} /> : t('vault.never')}</dd>
      </dl>
      <p className={styles.muted}>{t('vault.docs')}</p>
    </section>
  )
}
