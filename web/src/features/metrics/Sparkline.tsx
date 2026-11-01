import { useTranslation } from 'react-i18next'

/** A tiny line of the last 24 hourly averages. Hours without a reply break the line. The numbers are also in the table, so this is decoration for sighted users. */
export function Sparkline({ points, label }: { points: Array<number | null>; label: string }) {
  const { t } = useTranslation('metrics')
  const width = 96
  const height = 24
  const values = points.filter((p): p is number => p !== null)
  if (values.length === 0) {
    return <span className="muted">{t('noTrend')}</span>
  }
  const max = Math.max(...values, 1)
  const step = width / Math.max(points.length - 1, 1)
  const segments: string[] = []
  let current: string[] = []
  points.forEach((p, i) => {
    if (p === null) {
      if (current.length) segments.push(current.join(' '))
      current = []
      return
    }
    current.push(`${(i * step).toFixed(1)},${(height - 2 - (p / max) * (height - 4)).toFixed(1)}`)
  })
  if (current.length) segments.push(current.join(' '))
  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      data-testid="sparkline"
    >
      {segments.map((s) =>
        s.includes(' ') ? (
          <polyline
            key={s}
            points={s}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : (
          <circle
            key={s}
            cx={Number(s.split(',')[0])}
            cy={Number(s.split(',')[1])}
            r="1.8"
            fill="currentColor"
          />
        ),
      )}
    </svg>
  )
}
