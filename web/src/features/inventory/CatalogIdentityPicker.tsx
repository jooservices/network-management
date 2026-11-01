import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Combobox, type ComboboxOption } from '@/ui/form/Combobox'
import type { CatalogModelIdentity } from './api'
import { searchCatalogModelIdentities } from './api'

export function CatalogIdentityPicker({
  value,
  currentLabel,
  onSelect,
}: {
  value?: string | null
  currentLabel: string
  onSelect: (identity: CatalogModelIdentity | null) => void
}) {
  const { t } = useTranslation('inventory')
  const [selectedId, setSelectedId] = useState<string | null>(value ?? null)
  const [selectedLabel, setSelectedLabel] = useState(currentLabel)
  const [identities, setIdentities] = useState<CatalogModelIdentity[]>([])

  async function loadOptions(query: string): Promise<readonly ComboboxOption[]> {
    const response = await searchCatalogModelIdentities(query)
    setIdentities(response.items)
    return response.items.map((identity) => ({
      value: identity.id,
      label: `${identity.vendor} ${identity.model}`,
    }))
  }

  return (
    <Combobox
      value={selectedId}
      selectedLabel={selectedLabel}
      placeholder={t('form.catalogIdentityPlaceholder')}
      loadOptions={loadOptions}
      onChange={(id, option) => {
        setSelectedId(id)
        setSelectedLabel(option?.label ?? '')
        onSelect(identities.find((identity) => identity.id === id) ?? null)
      }}
    />
  )
}
