import { useTranslation } from 'react-i18next'
import { qrMatrix } from './qr'
import styles from './security.module.css'

export function TotpQr({ uri }: { uri: string }) {
  const { t } = useTranslation(['setup', 'account'])
  const modules = qrMatrix(uri)
  const size = modules.length
  const path = modules
    .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x},${y}h1v1h-1z`] : [])))
    .join(' ')

  return (
    <svg
      className={styles.qr}
      viewBox={`-4 -4 ${size + 8} ${size + 8}`}
      role="img"
      aria-label={t('setup:qrAlt')}
      shapeRendering="crispEdges"
      focusable="false"
    >
      <rect x="-4" y="-4" width={size + 8} height={size + 8} fill="var(--qr-bg)" />
      <path d={path} fill="var(--qr-fg)" />
    </svg>
  )
}
