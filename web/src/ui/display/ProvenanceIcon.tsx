import { useTranslation } from 'react-i18next'
import { UiIcon, type UiIconName } from '@/ui/icons'
import styles from './display.module.css'

export const provenanceKinds = ['manual', 'discovered', 'hypervisor', 'imported'] as const
export type ProvenanceKind = (typeof provenanceKinds)[number]

const labelKey = {
  manual: 'provenance.manual',
  discovered: 'provenance.discovered',
  hypervisor: 'provenance.hypervisor',
  imported: 'provenance.imported',
} as const

const iconName: Record<ProvenanceKind, UiIconName> = {
  manual: 'user',
  discovered: 'scan',
  hypervisor: 'hypervisor',
  imported: 'download',
}

export function ProvenanceIcon({ kind }: { kind: ProvenanceKind }) {
  const { t } = useTranslation('ui')
  return (
    <span className={styles.provenance}>
      <UiIcon name={iconName[kind]} size={16} />
      <span>{t(labelKey[kind])}</span>
    </span>
  )
}
