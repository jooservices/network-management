import i18n from '@/i18n'
import { ApiError } from '@/api/client'

// User-facing sentences only. Problem codes, titles, details and stacks stay out of the UI.
export function messageForError(error: unknown): string | null {
  if (!(error instanceof ApiError)) {
    return null
  }
  if (error.status === 401) {
    return null
  }
  if (error.status === 403) {
    return i18n.t('errors:forbiddenBody')
  }
  if (error.status === 404) {
    return i18n.t('errors:notFoundBody')
  }
  if (error.status === 409) {
    return i18n.t('errors:conflict')
  }
  if (error.status === 422) {
    return i18n.t('errors:validation')
  }
  if (error.status === 429) {
    return i18n.t('errors:rateLimit')
  }
  if (error.status >= 500) {
    return error.requestId
      ? i18n.t('errors:server', { id: error.requestId })
      : i18n.t('errors:serverNoId')
  }
  return i18n.t('errors:generic')
}
