import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchLatency, type LatencyPoint, type UptimeRange } from './api'
import { RANGE_MS } from './ranges'
import styles from './status.module.css'

const W = 640
const H = 200
const PAD = { l: 46, r: 12, t: 10, b: 24 }

function niceMax(v: number): number {
  if (v <= 0) return 10
  const p = 10 ** Math.floor(Math.log10(v))
  for (const m of [1, 2, 5, 10]) if (v <= m * p) return m * p
  return v
}

export function LatencyChart({ nodeId, range }: { nodeId: string; range: UptimeRange }) {
  const { t } = useTranslation('status')
  const query = useQuery({
    queryKey: ['status', 'node', nodeId, 'latency', range],
    queryFn: () => fetchLatency(nodeId, new Date(Date.now() - RANGE_MS[range]), new Date()),
    refetchInterval: 60_000,
  })
  return (
    <section className={styles.card} aria-labelledby="latency-title">
      <div className={styles.cardHead}>
        <h2 id="latency-title">{t('latency.title')}</h2>
      </div>
      {query.isPending ? (
        <LoadingSkeleton rows={3} />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.data.items.length === 0 ? (
        <EmptyState title={t('latency.empty')} />
      ) : (
        <Chart points={query.data.items} range={range} at={query.dataUpdatedAt} />
      )}
    </section>
  )
}

function Chart({ points, range, at }: { points: LatencyPoint[]; range: UptimeRange; at: number }) {
  const { t } = useTranslation('status')
  const to = at
  const from = to - RANGE_MS[range]
  const maxVal = niceMax(Math.max(1, ...points.map((p) => p.maxMs ?? p.avgMs ?? 0)))
  const x = (time: string) =>
    PAD.l + ((new Date(time).getTime() - from) / (to - from)) * (W - PAD.l - PAD.r)
  const y = (v: number) => PAD.t + (1 - v / maxVal) * (H - PAD.t - PAD.b)
  const line = (pick: (p: LatencyPoint) => number | null) => {
    let d = ''
    let pen = false
    for (const p of points) {
      const v = pick(p)
      if (v === null) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    }
    return d
  }
  const avgs = points.map((p) => p.avgMs).filter((v): v is number => v !== null)
  const maxes = points.map((p) => p.maxMs).filter((v): v is number => v !== null)
  const avg = avgs.length
    ? Math.round((avgs.reduce((a, b) => a + b, 0) / avgs.length) * 10) / 10
    : 0
  const max = maxes.length ? Math.round(Math.max(...maxes) * 10) / 10 : 0
  const loss = Math.round(Math.max(...points.map((p) => p.lossPct)))
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const barW = Math.max(2, (W - PAD.l - PAD.r) / Math.max(points.length, 1) - 1)
  return (
    <>
      <svg
        className={styles.chart}
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${t('latency.chart', { range: t(`history.${range}`) })}. ${t('latency.summary', { avg, max, loss })}`}
      >
        {ticks.map((f) => (
          <g key={f}>
            <line
              className={styles.grid}
              x1={PAD.l}
              x2={W - PAD.r}
              y1={y(maxVal * f)}
              y2={y(maxVal * f)}
            />
            <text x={PAD.l - 6} y={y(maxVal * f) + 4} textAnchor="end">
              {Number((maxVal * f).toFixed(1))}
            </text>
          </g>
        ))}
        <line className={styles.axis} x1={PAD.l} x2={PAD.l} y1={PAD.t} y2={H - PAD.b} />
        {points
          .filter((p) => p.lossPct > 0)
          .map((p) => (
            <rect
              key={p.t}
              className={styles.lossBar}
              x={x(p.t) - barW / 2}
              width={barW}
              y={y((p.lossPct / 100) * maxVal)}
              height={H - PAD.b - y((p.lossPct / 100) * maxVal)}
            />
          ))}
        <path className={styles.maxLine} d={line((p) => p.maxMs)} />
        <path className={styles.avgLine} d={line((p) => p.avgMs)} />
        <text x={PAD.l - 6} y={H - 4} textAnchor="end">
          {t('latency.unit')}
        </text>
      </svg>
      <div className={styles.legend}>
        <span>
          <span className={styles.chip} style={{ background: 'var(--accent)' }} />
          {t('latency.avgLine', { value: avg })}
        </span>
        <span>
          <span className={styles.chip} style={{ background: 'var(--warn)' }} />
          {t('latency.maxLine', { value: max })}
        </span>
        <span>
          <span className={styles.chip} style={{ background: 'var(--bad)' }} />
          {t('latency.lossLine', { value: loss })}
        </span>
      </div>
    </>
  )
}
