import type { TFunction } from 'i18next'
import { ApiError } from '@/api/client'
import { messageForError } from '@/ui/errors/messages'

/** Plain-language text for a failed link action; problem codes never reach the screen. */
export function linkErrorText(t: TFunction<'topology'>, error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'link_exists':
        return t('error.linkExists')
      case 'link_locked':
        return t('error.linkLocked')
      case 'link_not_manual':
        return t('error.notManual')
      case 'link_self':
        return t('error.linkSelf')
      case 'node_unknown':
        return t('error.nodeUnknown')
      case 'forbidden':
        return t('error.forbidden')
      case 'name_taken':
      case 'node_name_taken':
        return t('error.nameTaken')
      default:
        break
    }
    if (error.status === 403) return t('error.forbidden')
  }
  return messageForError(error) ?? t('error.generic')
}
