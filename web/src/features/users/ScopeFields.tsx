import { useTranslation } from 'react-i18next'
import { Field } from '@/ui/form/field'
import { Select } from '@/ui/form/Select'
import type { Zone } from './api'
import styles from '@/features/shared/admin.module.css'

export function ScopeFields({
  zones,
  kind,
  zone,
  onKind,
  onZone,
  error,
}: {
  zones: readonly Zone[]
  kind: 'all' | 'zone'
  zone: string
  onKind: (kind: 'all' | 'zone') => void
  onZone: (zone: string) => void
  error?: string
}) {
  const { t } = useTranslation('users')
  return (
    <div className={styles.grid2}>
      <Field label={t('invitePanel.scope')} hint={t('invitePanel.scopeHint')}>
        <Select
          value={kind}
          options={[
            { value: 'all', label: t('invitePanel.scopeAll') },
            { value: 'zone', label: t('invitePanel.scopeZone') },
          ]}
          onChange={(e) => onKind(e.target.value === 'zone' ? 'zone' : 'all')}
        />
      </Field>
      {kind === 'zone' ? (
        <Field label={t('invitePanel.zone')} error={error}>
          <Select
            value={zone}
            placeholder={t('invitePanel.zoneChoose')}
            options={zones.map((item) => ({ value: item.name, label: item.name }))}
            onChange={(e) => onZone(e.target.value)}
          />
        </Field>
      ) : null}
    </div>
  )
}
