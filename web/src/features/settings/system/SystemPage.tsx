import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchSystemInfo, type SystemInfo } from '../api'
import { OwnerOnly, Time } from '../shared'
import styles from '../settings.module.css'

const REFRESH_MS = 30_000

export function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (days > 0) return `${days} d ${hours} h`
  if (hours > 0) return `${hours} h ${minutes} min`
  return `${minutes} min`
}

export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

export function SystemPage() {
  return (
    <OwnerOnly>
      <SystemContent />
    </OwnerOnly>
  )
}

function SystemContent() {
  const { t } = useTranslation('settings')
  const query = useQuery({
    queryKey: ['system', 'info'],
    queryFn: fetchSystemInfo,
    refetchInterval: REFRESH_MS,
  })
  if (query.isPending) return <LoadingSkeleton rows={6} />
  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  const info = query.data
  const na = t('system.notAvailable')
  const num = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value)
  const lag = (value: unknown) =>
    num(value) ? t('system.seconds', { value: Math.round(value) }) : na

  return (
    <section className={styles.card} aria-labelledby="system-title">
      <div className={styles.toolbar}>
        <h2 id="system-title">{t('system.title')}</h2>
        <Link to="/settings/about" className={styles.link}>
          {t('system.versionLink')}
        </Link>
      </div>
      <div className={styles.toolbar}>
        <p className={styles.muted}>{t('system.intro')}</p>
        <Button size="sm" loading={query.isFetching} onClick={() => void query.refetch()}>
          <UiIcon name="refresh" size={14} />
          {t('system.refresh')}
        </Button>
      </div>
      <dl className={styles.kv}>
        <dt>{t('system.uptime')}</dt>
        <dd>{num(info.uptimeSeconds) ? formatUptime(info.uptimeSeconds) : na}</dd>
        <dt>{t('system.dbSize')}</dt>
        <dd>{num(info.dbSizeBytes) ? formatBytes(info.dbSizeBytes) : na}</dd>
        <dt>{t('system.queue')}</dt>
        <dd>
          {num(info.jobQueueDepth) ? t('system.queueValue', { count: info.jobQueueDepth }) : na}
        </dd>
        <dt>{t('system.pollerLag')}</dt>
        <dd>{lag(info.pollerLagSeconds)}</dd>
        <dt>{t('system.checkerLag')}</dt>
        <dd>{lag(info.checkerLagSeconds)}</dd>
        <dt>{t('system.sink')}</dt>
        <dd>
          <Sink status={info.sinkStatus} />
        </dd>
        <dt>{t('system.lastBackup')}</dt>
        <dd>
          {info.lastBackupAt ? <Time value={info.lastBackupAt} /> : t('system.notConfigured')}
        </dd>
      </dl>
    </section>
  )
}

function Sink({ status }: { status: SystemInfo['sinkStatus'] }) {
  const { t } = useTranslation('settings')
  if (status === 'ok') {
    return (
      <span className={`${styles.badge} ${styles.badgeOk}`}>
        <UiIcon name="check" size={13} />
        {t('system.sinkOk')}
      </span>
    )
  }
  if (status === 'failing') {
    return (
      <span className={`${styles.badge} ${styles.badgeBad}`}>
        <UiIcon name="alert" size={13} />
        {t('system.sinkFailing')}
      </span>
    )
  }
  return <span className={styles.badge}>{t('system.sinkNotConfigured')}</span>
}
