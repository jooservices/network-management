import type { ComboboxOption } from '@/ui/form/Combobox'

export const catalogOptions: readonly ComboboxOption[] = [
  { value: 'draytek-3912s', label: 'DrayTek Vigor 3912S' },
  { value: 'cambium-ex2028', label: 'Cambium cnMatrix EX2028-P' },
  { value: 'synology-ds925', label: 'Synology DS925+' },
  { value: 'unifi-u6', label: 'Ubiquiti UniFi U6 Pro' },
]

export function loadCatalog(query: string): Promise<readonly ComboboxOption[]> {
  const needle = query.trim().toLowerCase()
  return Promise.resolve(
    catalogOptions.filter((option) => option.label.toLowerCase().includes(needle)),
  )
}
