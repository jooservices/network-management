import type { SettingItem, SettingValue } from './api'

export type Problem =
  | { kind: 'whole' }
  | { kind: 'range'; min: number; max: number }
  | { kind: 'required' }
  | { kind: 'tooLong' }
  | { kind: 'option' }

export type Draft = string | boolean

export function draftOf(value: SettingValue): Draft {
  return typeof value === 'boolean' ? value : String(value)
}

// Mirrors the server rules in internal/settings/registry.go so most mistakes are caught before saving.
export function validate(item: SettingItem, draft: Draft): Problem | null {
  switch (item.type) {
    case 'int': {
      const text = String(draft).trim()
      if (text === '') return { kind: 'required' }
      const number = Number(text)
      if (!Number.isInteger(number)) return { kind: 'whole' }
      if (
        item.min !== undefined &&
        item.max !== undefined &&
        (number < item.min || number > item.max)
      ) {
        return { kind: 'range', min: item.min, max: item.max }
      }
      return null
    }
    case 'enum':
      return item.options?.includes(String(draft)) ? null : { kind: 'option' }
    case 'string': {
      const text = String(draft).trim()
      if (text === '') return { kind: 'required' }
      return text.length > 100 ? { kind: 'tooLong' } : null
    }
    default:
      return null
  }
}

export function valueOf(item: SettingItem, draft: Draft): SettingValue {
  if (item.type === 'int') return Number(String(draft).trim())
  if (item.type === 'bool') return Boolean(draft)
  return String(draft).trim()
}

export function labelOf(key: string): string {
  const last = key.split('.').pop() ?? key
  const text = last.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
