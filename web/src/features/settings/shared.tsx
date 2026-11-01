import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { useSession } from '@/app/session'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { messageForError } from '@/ui/errors/messages'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { NoPermission } from '@/ui/state/NoPermission'

// Every time on these pages goes through the shared time component in the person's time zone.
export function Time({
  value,
  mode = 'absolute',
}: {
  value: string
  mode?: 'relative' | 'absolute'
}) {
  const { me } = useSession()
  return <TimeDisplay value={value} mode={mode} timeZone={me?.preferences.time_zone ?? null} />
}

export function useErrorText() {
  const { t } = useTranslation('settings')
  return (error: unknown): string => {
    if (error instanceof ApiError) {
      if (error.code === 'setting_set_by_server') return t('errors.serverConfig')
      if (error.code === 'job_in_progress') return t('errors.inProgress')
      if (error.code === 'job_not_retryable') return t('errors.notRetryable')
    }
    return messageForError(error) ?? t('generic', { ns: 'errors' })
  }
}

// System, Vault status and Jobs are Owner pages (settings.write); everyone else sees the no-permission state.
export function OwnerOnly({ children }: { children: ReactNode }) {
  const { can, isLoading } = usePermissions()
  if (isLoading) return <LoadingSkeleton rows={4} />
  if (!can('settings.write')) return <NoPermission permission="settings.write" />
  return children
}
