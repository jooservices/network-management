import { memo } from 'react'
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import { knownType, type DeviceData, type FlowNode } from '../model'
import styles from './canvas.module.css'

const glyph: Record<string, string> = {
  degraded: '!',
  offline: '×',
  unknown: '?',
  maintenance: '≈',
}

function DeviceNodeView({ data }: NodeProps<FlowNode>) {
  const { t } = useTranslation('ui')
  const device = data as DeviceData
  const { node } = device
  const type = knownType(node.type)
  const flapping = node.flags.includes('flapping')
  return (
    <div
      className={styles.device}
      data-status={node.status}
      data-dim={device.dim || undefined}
      data-onpath={device.onPath || undefined}
      data-found={device.found || undefined}
      data-linkfrom={device.linkFrom || undefined}
      data-selected={device.selected || undefined}
      data-flapping={flapping || undefined}
    >
      <span className={styles.deviceIcon}>
        <UiIcon name={type} size={20} />
      </span>
      <span className={styles.deviceText}>
        <span className={styles.deviceName}>{node.name}</span>
        <span className={styles.deviceSub}>{t(`nodeType.${type}`)}</span>
      </span>
      <span className={styles.dot} data-status={node.status} aria-hidden="true">
        {glyph[node.status] ?? ''}
      </span>
      {device.connectable ? (
        <Handle type="source" position={Position.Top} className={styles.coverHandle} />
      ) : (
        <Handle type="source" position={Position.Top} className={styles.centerHandle} />
      )}
      <Handle type="target" position={Position.Top} className={styles.centerHandle} />
    </div>
  )
}

export const DeviceNode = memo(DeviceNodeView)
