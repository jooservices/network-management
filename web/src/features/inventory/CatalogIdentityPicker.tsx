import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LocalCatalogEntryDialog } from '@/features/catalog/EntryDialog'
import { Button } from '@/ui/form/Button'
import { Combobox, type ComboboxOption } from '@/ui/form/Combobox'
import type { CatalogModelIdentity } from './api'
import { searchCatalogModelIdentities } from './api'

// One search across vendors, series and models. Choosing a model fills vendor, model and the model's default platform.
export function CatalogIdentityPicker({
  value,
  currentLabel,
  onSelect,
  canAddEntry = false,
}: {
  value?: string | null
  currentLabel: string
  onSelect: (identity: CatalogModelIdentity | null) => void
  canAddEntry?: boolean
}) {
  const { t } = useTranslation('inventory')
  const [selectedId, setSelectedId] = useState<string | null>(value ?? null)
  const [selectedLabel, setSelectedLabel] = useState(currentLabel)
  const [identities, setIdentities] = useState<CatalogModelIdentity[]>([])
  const [adding, setAdding] = useState(false)

  const labelOf = (identity: CatalogModelIdentity) =>
    [identity.vendor, identity.series, identity.model].filter(Boolean).join(' · ')

  async function loadOptions(query: string): Promise<readonly ComboboxOption[]> {
    const response = await searchCatalogModelIdentities(query)
    setIdentities(response.items)
    return response.items.map((identity) => ({ value: identity.id, label: labelOf(identity) }))
  }

  return (
    <>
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
      {canAddEntry ? (
        <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
          {t('form.catalogNotInList')}
        </Button>
      ) : null}
      {adding ? (
        <LocalCatalogEntryDialog
          kind="models"
          onClose={() => setAdding(false)}
          onCreated={(entry) => {
            const identity: CatalogModelIdentity = {
              id: entry.id,
              vendor: entry.vendor?.name ?? '',
              series: entry.series?.name ?? '',
              model: entry.name,
              platform: entry.platform?.name ?? '',
              source: entry.source,
              retired: entry.retired,
            }
            setSelectedId(identity.id)
            setSelectedLabel(labelOf(identity))
            onSelect(identity)
          }}
        />
      ) : null}
    </>
  )
}
