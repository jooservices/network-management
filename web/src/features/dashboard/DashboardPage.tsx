import { Link, useNavigate } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { useDashboardSummary } from './useDashboardSummary'
import {
  getDashboardProblems,
  tabTitleForSummary,
  type DashboardActivity,
  type DashboardBreakdown,
  type DashboardProblem,
} from './api'
import { useDashboardRealtime } from './useDashboardRealtime'
import { usePermissions, Can } from '@/app/permissions'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { ErrorState } from '@/ui/state/ErrorState'
import { EmptyState } from '@/ui/state/EmptyState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { UiIcon } from '@/ui/icons'
import styles from './dashboard.module.css'

function formatAge(value: string, t: TFunction<'dashboard'>): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) {
    return t('activity.justNow')
  }
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000))
  if (minutes < 1) {
    return t('activity.justNow')
  }
  if (minutes < 60) {
    return t(minutes === 1 ? 'activity.minutesAgo_one' : 'activity.minutesAgo_other', {
      count: minutes,
    })
  }
  const hours = Math.floor(minutes / 60)
  if (hours < 24) {
    return t(hours === 1 ? 'activity.hoursAgo_one' : 'activity.hoursAgo_other', { count: hours })
  }
  const days = Math.floor(hours / 24)
  return t(days === 1 ? 'activity.daysAgo_one' : 'activity.daysAgo_other', { count: days })
}

function PageHeader({
  empty = false,
  devices,
  zones,
}: {
  empty?: boolean
  devices?: number
  zones?: number
}) {
  const { t } = useTranslation(['dashboard', 'shell'])
  const navigate = useNavigate()
  return (
    <div className={styles.pageHead}>
      <div>
        <h1>{t('title')}</h1>
        {devices !== undefined && zones !== undefined ? (
          <p className={styles.subtitle}>{t('subtitle', { devices, zones })}</p>
        ) : null}
      </div>
      {!empty ? (
        <div className={styles.actions}>
          <Can permission="node.write">
            <Button
              variant="primary"
              onClick={() => pushToast('info', t('shell:notAvailable'))}
              data-testid="dashboard-add-device"
            >
              <UiIcon name="box" size={16} />
              {t('actions.addDevice')}
            </Button>
          </Can>
          <Can permission="discovery.run">
            <Button
              onClick={() => void navigate({ to: '/discovery' })}
              data-testid="dashboard-scan"
            >
              <UiIcon name="scan" size={16} />
              {t('actions.scan')}
            </Button>
          </Can>
        </div>
      ) : null}
    </div>
  )
}

function MetricTile({
  count,
  label,
  status,
  details,
}: {
  count: number
  label: string
  status: string
  details?: string[]
}) {
  const formattedCount = count.toLocaleString()
  const filterStatus = status === 'total' ? 'all' : status
  return (
    <Link
      className={`${styles.metric} ${styles[`metric_${status}`]}`}
      to="/inventory"
      search={{ status: filterStatus }}
    >
      {/* The link's name is its own text; the spaces keep the number, label and details apart for screen readers. */}
      <strong className={styles.metricCount}>{formattedCount}</strong>{' '}
      <span className={styles.metricLabel}>{label}</span>
      {details?.map((detail) => (
        <span key={detail}>
          {' '}
          <span className={styles.metricDetail}>{detail}</span>
        </span>
      ))}
    </Link>
  )
}

function SummaryTiles({
  counts,
}: {
  counts: {
    total: number
    online: number
    degraded: number
    offline: number
    maintenance: number
    unknown: number
    powered_off: number
    unreachable: number
  }
}) {
  const { t } = useTranslation('dashboard')
  return (
    <nav className={styles.metrics} aria-label={t('statusSummary')}>
      <MetricTile count={counts.total} label={t('status.total')} status="total" />
      <MetricTile count={counts.online} label={t('status.online')} status="online" />
      <MetricTile count={counts.degraded} label={t('status.degraded')} status="degraded" />
      <MetricTile
        count={counts.offline}
        label={t('status.offline')}
        status="offline"
        details={[
          t('status.poweredOff', { count: counts.powered_off }),
          t('status.unreachable', { count: counts.unreachable }),
        ]}
      />
      <MetricTile count={counts.maintenance} label={t('status.maintenance')} status="maintenance" />
      <MetricTile count={counts.unknown} label={t('status.unknown')} status="unknown" />
    </nav>
  )
}

function ProblemsCard({ problems }: { problems: DashboardProblem[] }) {
  const { t } = useTranslation('dashboard')
  if (problems.length === 0) {
    return null
  }
  return (
    <section className={styles.card} aria-labelledby="dashboard-attention-title">
      <div className={styles.cardHead}>
        <h2 id="dashboard-attention-title">{t('attention.title')}</h2>
        <span className={styles.muted}>{t('attention.order')}</span>
      </div>
      <ul className={styles.problems}>
        {problems.map((problem) => (
          <li
            className={`${styles.problem} ${styles[`severity_${problem.severity}`]}`}
            key={`${problem.node_id}-${problem.message}`}
          >
            <span className={styles.severityBar} aria-hidden="true" />
            <div className={styles.problemBody}>
              <Link
                to="/inventory"
                search={{ node: problem.node_id }}
                aria-label={t('attention.openNode', { name: problem.node_name })}
                className={styles.nodeLink}
              >
                {problem.node_name}
              </Link>
              <p>{problem.message}</p>
            </div>
            <span
              className={`${styles.severityLabel} ${styles[`severityLabel_${problem.severity}`]}`}
            >
              {t(`attention.${problem.severity}`)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function BreakdownFigure({ title, items }: { title: string; items: DashboardBreakdown[] }) {
  const { t } = useTranslation('dashboard')
  const maximum = Math.max(1, ...items.map((item) => item.count))
  return (
    <figure className={styles.chart}>
      <figcaption>{title}</figcaption>
      {items.length === 0 ? (
        <p className={styles.muted}>{t('breakdown.empty')}</p>
      ) : (
        <ul className={styles.breakdownList}>
          {items.map((item) => (
            <li className={styles.breakdownRow} key={item.label}>
              <div className={styles.breakdownLabel}>
                <span>{item.label}</span>
                <strong>{item.count.toLocaleString()}</strong>
              </div>
              <span className={styles.barTrack} aria-hidden="true">
                <span
                  className={styles.barFill}
                  style={{ width: `${(item.count / maximum) * 100}%` }}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  )
}

function BreakdownCard({
  byType,
  byZone,
}: {
  byType: DashboardBreakdown[]
  byZone: DashboardBreakdown[]
}) {
  const { t } = useTranslation('dashboard')
  return (
    <section className={styles.card} aria-labelledby="dashboard-breakdown-title">
      <h2 id="dashboard-breakdown-title">{t('breakdown.title')}</h2>
      <div className={styles.charts}>
        <BreakdownFigure title={t('breakdown.byType')} items={byType} />
        <BreakdownFigure title={t('breakdown.byZone')} items={byZone} />
      </div>
    </section>
  )
}

function ReviewQueueCard({
  queue,
}: {
  queue: {
    unrecognised: number
    suggested_identities: number
    conflicts: number
    ignored: number
    total: number
  }
}) {
  const { t } = useTranslation('dashboard')
  const counts = [
    ['unrecognised', queue.unrecognised],
    ['suggested-identities', queue.suggested_identities],
    ['conflicts', queue.conflicts],
    ['ignored', queue.ignored],
  ] as const
  const first = counts.find(([, count]) => count > 0)?.[0] ?? 'unrecognised'
  const waiting = t(queue.total === 1 ? 'review.waiting_one' : 'review.waiting_other', {
    count: queue.total,
  })
  return (
    <section className={styles.reviewCard} aria-label={waiting}>
      <span className={styles.reviewCount}>{queue.total.toLocaleString()}</span>
      <Link to="/discovery" search={{ tab: first }} className={styles.reviewLink}>
        {waiting}
      </Link>
    </section>
  )
}

function ActivityList({
  title,
  items,
  audit = false,
}: {
  title: string
  items: DashboardActivity[] | { id: string; actor: string; message: string; at: string }[]
  audit?: boolean
}) {
  const { t } = useTranslation('dashboard')
  if (items.length === 0) {
    return null
  }
  return (
    <section className={styles.card} aria-label={title}>
      <h2>{title}</h2>
      <ul className={styles.activityList}>
        {items.map((item) => (
          <li className={styles.activityItem} key={item.id}>
            <span className={styles.activityDot} aria-hidden="true" />
            <div className={styles.activityBody}>
              <p>
                <strong>{item.actor}</strong> {item.message}
              </p>
              <span className={styles.muted}>{formatAge(item.at, t)}</span>
            </div>
          </li>
        ))}
      </ul>
      {audit ? (
        <Link to="/audit" className={styles.auditLink}>
          {t('activity.openAudit')}
        </Link>
      ) : null}
    </section>
  )
}

export function DashboardPage() {
  const { t } = useTranslation('dashboard')
  const navigate = useNavigate()
  const { data, error, isError, isPending, refetch } = useDashboardSummary()
  const { can } = usePermissions()
  useDashboardRealtime()

  useEffect(() => {
    if (data) {
      document.title = tabTitleForSummary(data)
    }
  }, [data])

  if (isPending) {
    return (
      <div className={styles.page} data-testid="dashboard">
        <PageHeader />
        <div data-testid="dashboard-loading">
          <LoadingSkeleton rows={7} />
        </div>
      </div>
    )
  }

  if (isError || !data) {
    return (
      <div className={styles.page} data-testid="dashboard">
        <PageHeader />
        <ErrorState error={error} onRetry={() => void refetch()} />
      </div>
    )
  }

  const problems = getDashboardProblems(data)
  const nonAuditActivity = data.activity.filter((activity) => activity.kind !== 'audit').slice(0, 6)
  const isEmpty = data.counts.total === 0

  if (isEmpty) {
    return (
      <div className={styles.page} data-testid="dashboard">
        <PageHeader empty />
        <EmptyState
          title={t('empty.title')}
          text={t('empty.text')}
          icon="box"
          action={
            <Can permission="discovery.run">
              <Button variant="primary" onClick={() => void navigate({ to: '/discovery' })}>
                <UiIcon name="scan" size={16} />
                {t('empty.action')}
              </Button>
            </Can>
          }
        />
      </div>
    )
  }

  return (
    <div className={styles.page} data-testid="dashboard">
      <PageHeader devices={data.counts.total} zones={data.by_zone.length} />
      <SummaryTiles counts={data.counts} />
      {data.review_queue.total > 0 && can('discovery.review') ? (
        <ReviewQueueCard queue={data.review_queue} />
      ) : null}
      <div className={styles.columns}>
        <div className={styles.column}>
          <ProblemsCard problems={problems} />
          <BreakdownCard byType={data.by_type} byZone={data.by_zone} />
        </div>
        <div className={styles.column}>
          <ActivityList title={t('activity.title')} items={nonAuditActivity} />
          {can('audit.read') ? (
            <ActivityList title={t('activity.auditTitle')} items={data.audit_highlights} audit />
          ) : null}
        </div>
      </div>
    </div>
  )
}
