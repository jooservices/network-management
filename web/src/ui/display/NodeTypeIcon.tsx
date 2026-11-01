import { useTranslation } from 'react-i18next'
import { UiIcon, type UiIconName } from '@/ui/icons'
import styles from './display.module.css'

export const nodeTypes = [
  'router',
  'switch',
  'nas',
  'server',
  'hypervisor',
  'vm',
  'ap',
  'ups',
  'printer',
  'workstation',
  'other',
] as const

export type NodeType = (typeof nodeTypes)[number]

const labelKey = {
  router: 'nodeType.router',
  switch: 'nodeType.switch',
  nas: 'nodeType.nas',
  server: 'nodeType.server',
  hypervisor: 'nodeType.hypervisor',
  vm: 'nodeType.vm',
  ap: 'nodeType.ap',
  ups: 'nodeType.ups',
  printer: 'nodeType.printer',
  workstation: 'nodeType.workstation',
  other: 'nodeType.other',
} as const

const iconName: Record<NodeType, UiIconName> = {
  router: 'router',
  switch: 'switch',
  nas: 'nas',
  server: 'server',
  hypervisor: 'hypervisor',
  vm: 'vm',
  ap: 'ap',
  ups: 'ups',
  printer: 'printer',
  workstation: 'workstation',
  other: 'other',
}

export function NodeTypeIcon({ type }: { type: NodeType }) {
  const { t } = useTranslation('ui')
  return (
    <span className={styles.typeLabel}>
      <span className={styles.typeIcon}>
        <UiIcon name={iconName[type]} size={18} />
      </span>
      <span>{t(labelKey[type])}</span>
    </span>
  )
}
