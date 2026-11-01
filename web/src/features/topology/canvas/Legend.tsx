import { useTranslation } from 'react-i18next'
import styles from '../topology.module.css'

const swatches = ['physical', 'stale', 'virtual', 'manual', 'down'] as const

export function Legend() {
  const { t } = useTranslation('topology')
  return (
    <section className={styles.legend} aria-label={t('legend.title')}>
      <h2>{t('legend.title')}</h2>
      <ul>
        {swatches.map((key) => (
          <li key={key}>
            <svg
              width="34"
              height="10"
              aria-hidden="true"
              className={styles.swatch}
              data-style={key}
            >
              <line x1="1" y1="5" x2="33" y2="5" />
            </svg>
            <span>{t(`legend.${key}`)}</span>
          </li>
        ))}
        <li>
          <span className={styles.chip}>{t('edge.manualMark')}</span>
          <span>{t('legend.manualBadge')}</span>
        </li>
        <li>
          <span className={styles.chip}>{t('legend.lowMark')}</span>
          <span>{t('legend.lowConfidence')}</span>
        </li>
      </ul>
      <ul>
        {(['online', 'degraded', 'offline', 'maintenance', 'unknown'] as const).map((status) => (
          <li key={status}>
            <span className={styles.dotKey} data-status={status} aria-hidden="true" />
            <span>{t(`status.${status}`)}</span>
          </li>
        ))}
      </ul>
      <h3>{t('legend.keys')}</h3>
      <ul>
        <li>{t('keys.tab')}</li>
        <li>{t('keys.pan')}</li>
        <li>{t('keys.zoom')}</li>
        <li>{t('keys.move')}</li>
        <li>{t('keys.open')}</li>
        <li>{t('keys.find')}</li>
        <li>{t('keys.menu')}</li>
      </ul>
    </section>
  )
}
