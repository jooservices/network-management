import { memo } from 'react'
import { BaseEdge, getStraightPath, type EdgeProps } from '@xyflow/react'
import { useTranslation } from 'react-i18next'
import { linkStyle, type FlowEdge } from '../model'
import styles from './canvas.module.css'

function LinkEdgeView({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<FlowEdge>) {
  const { t } = useTranslation('topology')
  const [path, labelX, labelY] = getStraightPath({ sourceX, sourceY, targetX, targetY })
  if (!data) return null
  const link = data.link
  const style = link ? linkStyle(link) : 'physical'
  const label = link
    ? link.down
      ? t('edge.down')
      : link.speed
    : t('edge.many', { count: data.count })
  const warn = link?.conflict === true
  return (
    <g
      className={styles.edge}
      data-style={style}
      data-dim={data.dim || undefined}
      data-onpath={data.onPath || undefined}
      data-selected={data.selected || undefined}
      data-hidden={link?.hidden || undefined}
      data-aggregate={link ? undefined : true}
    >
      <BaseEdge id={id} path={path} interactionWidth={link ? 16 : 0} className={styles.edgePath} />
      <text x={labelX} y={labelY - 6} className={styles.edgeLabel} textAnchor="middle">
        {label}
      </text>
      {link?.kind === 'manual' ? (
        <g transform={`translate(${labelX - 22} ${labelY + 4})`} className={styles.badgeM}>
          <title>{t('edge.manual')}</title>
          <rect width="16" height="14" rx="4" />
          <text x="8" y="11" textAnchor="middle">
            {t('edge.manualMark')}
          </text>
        </g>
      ) : null}
      {link?.locked ? (
        <g transform={`translate(${labelX + 6} ${labelY + 3})`} className={styles.badgeIcon}>
          <title>{t('edge.locked')}</title>
          <rect x="1" y="6" width="10" height="7" rx="1.5" />
          <path d="M3 6V4a3 3 0 0 1 6 0v2" />
        </g>
      ) : null}
      {warn ? (
        <g transform={`translate(${labelX + 22} ${labelY + 2})`} className={styles.badgeWarn}>
          <title>{t('edge.conflict')}</title>
          <path d="M7 1l7 12H0z" />
          <text x="7" y="11.5" textAnchor="middle">
            {t('edge.conflictMark')}
          </text>
        </g>
      ) : null}
    </g>
  )
}

export const LinkEdge = memo(LinkEdgeView)
