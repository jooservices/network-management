import { ApiError } from '@/api/client'

export type FieldMessages = Record<string, string>

// Returns the first error per field. `known` maps backend codes to plain sentences; anything else
// falls back to the backend message (already plain language) so no raw code ever reaches the screen.
export function fieldMessages(error: unknown, known: Record<string, string>): FieldMessages {
  const result: FieldMessages = {}
  if (!(error instanceof ApiError)) {
    return result
  }
  for (const item of error.errors) {
    if (item.field && !(item.field in result)) {
      result[item.field] = known[item.code] ?? item.message
    }
  }
  return result
}

export function problemCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined
}
