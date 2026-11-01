import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useSession } from './session'

export function usePermissions() {
  const session = useSession()
  const permissions = session.me?.permissions ?? []
  const allowed = new Set(permissions)
  return {
    permissions,
    role: session.me?.role ?? null,
    isLoading: session.isPending,
    can(permission: string) {
      return allowed.has(permission)
    },
  }
}

type ControlProps = {
  disabled?: boolean
  title?: string
  'aria-disabled'?: boolean | 'true' | 'false'
}

export function Can({
  permission,
  mode = 'disable',
  children,
}: {
  permission: string
  mode?: 'disable' | 'hide'
  children: ReactElement<ControlProps>
}) {
  const { t } = useTranslation('errors')
  const { can, isLoading } = usePermissions()
  if (!isValidElement(children)) {
    return children
  }
  if (isLoading) {
    if (mode === 'hide') {
      return null
    }
    return cloneElement(children, { disabled: true, 'aria-disabled': true })
  }
  if (can(permission)) {
    return children
  }
  if (mode === 'hide') {
    return null
  }
  return cloneElement(children, {
    disabled: true,
    'aria-disabled': true,
    title: t('requiresPermission', { name: permission }),
  })
}

export function PermissionHint({ permission }: { permission: string }): ReactNode {
  const { t } = useTranslation('errors')
  const { can, isLoading } = usePermissions()
  if (isLoading || can(permission)) {
    return null
  }
  return <span className="sr-only">{t('requiresPermission', { name: permission })}</span>
}
