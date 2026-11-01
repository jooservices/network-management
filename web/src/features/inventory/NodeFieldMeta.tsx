import { useTranslation } from 'react-i18next'
import { ProvenanceIcon, type ProvenanceKind } from '@/ui/display/ProvenanceIcon'
import { Switch } from '@/ui/form/Switch'
import type { InventoryNode } from './api'
import styles from './inventory.module.css'

function provenanceKind(source: string): ProvenanceKind {
  if (source === 'discovery') return 'discovered'
  if (source === 'hypervisor') return 'hypervisor'
  if (source === 'import' || source === 'catalog') return 'imported'
  return 'manual'
}

export function NodeFieldMeta({
  node,
  field,
  label,
  locked,
  onLockChange,
}: {
  node?: InventoryNode
  field: string
  label: string
  locked: boolean
  onLockChange: (locked: boolean) => void
}) {
  const { t } = useTranslation(['inventory', 'ui'])
  const provenance =
    node?.fieldProvenance?.[field] ??
    (node ? { source: node.identitySource, at: node.lastDiscovery ?? node.lastSeen } : undefined)
  return (
    <div className={styles.fieldMeta}>
      <Switch
        label={t('form.lockField', { field: label })}
        checked={locked}
        onChange={onLockChange}
      />
      {provenance ? (
        <span
          title={t('form.provenanceTooltip', {
            source: t(`ui:provenance.${provenanceKind(provenance.source)}`),
            time: provenance.at,
          })}
        >
          <ProvenanceIcon kind={provenanceKind(provenance.source)} />
        </span>
      ) : null}
    </div>
  )
}
