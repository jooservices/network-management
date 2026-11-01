import { useCallback } from 'react'
import { usePermissions } from '@/app/permissions'
import { useSession } from '@/app/session'

// The permission name to pass as `disabledReason`, or undefined when the person holds it.
export function useReason() {
  const { can, isLoading } = usePermissions()
  return useCallback(
    (permission: string): string | undefined =>
      isLoading || !can(permission) ? permission : undefined,
    [can, isLoading],
  )
}

export function useTimeZone(): string | null {
  return useSession().me?.preferences.time_zone ?? null
}
