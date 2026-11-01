import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import { statusOrder, type FlowNode, type GroupData } from '../model'
import { useCanvasActions } from './context'
import styles from './canvas.module.css'

const glyph: Record<string, string> = {
  degraded: '!',
  offline: '×',
  unknown: '?',
  maintenance: '≈',
}

function GroupNodeView({ data }: NodeProps<FlowNode>) {
  const { t } = useTranslation('topology')
  const { toggleGroup } = useCanvasActions()
  const group = data as GroupData
  const label = group.name || t('group.none')
  const hint = t(group.collapsed ? 'group.expand' : 'group.collapse')

  if (!group.collapsed) {
    return (
      <div className={styles.group} data-dim={group.dim || undefined}>
        <button
          type="button"
          className={`${styles.groupToggle} nodrag nopan`}
          aria-expanded="true"
          onClick={() => toggleGroup(group.name)}
        >
          <UiIcon name="down" size={14} />
          <span>{label}</span>
          <span className={styles.groupCount}>{group.members}</span>
          <span className="sr-only">{hint}</span>
        </button>
      </div>
    )
  }
  const parts = statusOrder
    .filter((status) => status !== 'online' && group.counts[status] > 0)
    .map((status) =>
      t('group.count', { count: group.counts[status], status: t(`status.${status}`) }),
    )
  return (
    <div className={styles.summary} data-status={group.worst} data-dim={group.dim || undefined}>
      <button
        type="button"
        className={`${styles.groupToggle} nodrag nopan`}
        aria-expanded="false"
        onClick={() => toggleGroup(group.name)}
      >
        <span className={styles.dot} data-status={group.worst} aria-hidden="true">
          {glyph[group.worst] ?? ''}
        </span>
        <span>{label}</span>
        <span className={styles.groupCount}>{t('group.devices', { count: group.members })}</span>
        <span className="sr-only">{hint}</span>
      </button>
      <span className={styles.summaryLine}>
        {t(`worst.${group.worst}`)}
        {parts.length > 0 ? ` · ${parts.join(', ')}` : ''}
      </span>
      <Handle type="source" position={Position.Top} className={styles.centerHandle} />
      <Handle type="target" position={Position.Top} className={styles.centerHandle} />
    </div>
  )
}

export const GroupNode = memo(GroupNodeView)
