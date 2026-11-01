import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { Badge } from '@/features/shared/Badge'
import { ActionDialog } from '@/features/shared/ActionDialog'
import { fieldMessages } from '@/features/shared/fieldErrors'
import styles from '@/features/shared/admin.module.css'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { useUrlFilters } from '@/ui/table/urlFilters'
import {
  fetchRoles,
  fetchUsers,
  fetchZones,
  resetTotp,
  scopeParts,
  updateUser,
  type Person,
} from './api'
import { EditUserDialog } from './EditUserDialog'
import { InviteDialog } from './InviteDialog'

type Action =
  | { kind: 'invite' }
  | { kind: 'edit'; person: Person }
  | { kind: 'toggle'; person: Person }
  | { kind: 'reset'; person: Person }

const filterKeys = ['q', 'state', 'role'] as const

export function PeopleTab() {
  const { t } = useTranslation(['users', 'ui'])
  const { can } = usePermissions()
  const queryClient = useQueryClient()
  const { filters, setFilter, clear } = useUrlFilters(filterKeys)
  const [action, setAction] = useState<Action | null>(null)
  const canWrite = can('users.write')
  const reason = canWrite ? undefined : 'users.write'

  const users = useQuery({ queryKey: ['users'], queryFn: fetchUsers })
  const roles = useQuery({ queryKey: ['roles'], queryFn: fetchRoles })
  const zones = useQuery({ queryKey: ['zones'], queryFn: fetchZones, enabled: canWrite })

  const mutation = useMutation({
    mutationFn: async (request: Action) => {
      if (request.kind === 'toggle') {
        await updateUser(request.person.id, {
          state: request.person.state === 'disabled' ? 'active' : 'disabled',
        })
      } else if (request.kind === 'reset') {
        await resetTotp(request.person.id)
      }
    },
    onSuccess: (_data, request) => {
      void queryClient.invalidateQueries({ queryKey: ['users'] })
      if (request.kind === 'toggle') {
        pushToast(
          'ok',
          t(request.person.state === 'disabled' ? 'users:toast.enabled' : 'users:toast.disabled', {
            name: request.person.display_name,
          }),
        )
      } else if (request.kind === 'reset') {
        pushToast('ok', t('users:toast.reset', { name: request.person.display_name }))
      }
      close()
    },
  })

  function open(next: Action) {
    mutation.reset()
    setAction(next)
  }
  function close() {
    mutation.reset()
    setAction(null)
  }

  if (users.isPending) {
    return <LoadingSkeleton rows={6} />
  }
  if (users.isError) {
    return <ErrorState error={users.error} onRetry={() => void users.refetch()} />
  }

  const all = users.data
  const needle = filters.q.trim().toLowerCase()
  const rows = all.filter(
    (person) =>
      (!needle ||
        person.display_name.toLowerCase().includes(needle) ||
        person.email.toLowerCase().includes(needle)) &&
      (!filters.state || person.state === filters.state) &&
      (!filters.role || person.role === filters.role),
  )
  const filtering = Boolean(needle || filters.state || filters.role)
  const onlyOwner = all.length <= 1

  const mutationError = fieldMessages(
    mutation.error,
    t('users:errors', { returnObjects: true }) as Record<string, string>,
  )
  const dialogError = mutation.isError
    ? (mutationError.role ??
      Object.values(mutationError)[0] ??
      messageForError(mutation.error) ??
      t('users:errors.generic'))
    : null

  const scopeText = (scope: string) => {
    const parts = scopeParts(scope)
    return parts.kind === 'zone'
      ? t('users:scope.zone', { name: parts.zone })
      : t('users:scope.all')
  }

  return (
    <div className={styles.stack}>
      {!canWrite ? (
        <p className={styles.callout} role="note">
          {t('users:readOnlyHint')}
        </p>
      ) : null}
      <div className={styles.toolbar}>
        <label>
          <span className="sr-only">{t('users:filters.search')}</span>
          <Input
            type="search"
            aria-label={t('users:filters.search')}
            placeholder={t('users:filters.searchPlaceholder')}
            value={filters.q}
            onChange={(e) => setFilter('q', e.target.value)}
          />
        </label>
        <Select
          aria-label={t('users:filters.state')}
          value={filters.state}
          options={[
            { value: '', label: t('users:filters.allStates') },
            { value: 'active', label: t('users:state.active') },
            { value: 'invited', label: t('users:state.invited') },
            { value: 'disabled', label: t('users:state.disabled') },
          ]}
          onChange={(e) => setFilter('state', e.target.value)}
        />
        <Select
          aria-label={t('users:filters.role')}
          value={filters.role}
          options={[
            { value: '', label: t('users:filters.allRoles') },
            ...(roles.data ?? []).map((role) => ({ value: role.name, label: role.name })),
          ]}
          onChange={(e) => setFilter('role', e.target.value)}
        />
        <Button variant="primary" disabledReason={reason} onClick={() => open({ kind: 'invite' })}>
          {t('users:invite')}
        </Button>
      </div>

      {onlyOwner && !filtering ? (
        <EmptyState
          icon="user"
          title={t('users:empty.title')}
          text={t('users:empty.text')}
          action={
            <Button
              variant="primary"
              disabledReason={reason}
              onClick={() => open({ kind: 'invite' })}
            >
              {t('users:empty.action')}
            </Button>
          }
        />
      ) : null}

      {rows.length === 0 && filtering ? (
        <EmptyState
          icon="user"
          title={t('users:filtered.title')}
          text={t('users:filtered.text')}
          action={<Button onClick={clear}>{t('users:filtered.action')}</Button>}
        />
      ) : null}

      {rows.length > 0 && !(onlyOwner && !filtering) ? (
        <div className={styles.scroll}>
          <table className={styles.table}>
            <caption className="sr-only">{t('users:tabs.people')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('users:columns.name')}</th>
                <th scope="col">{t('users:columns.role')}</th>
                <th scope="col">{t('users:columns.scope')}</th>
                <th scope="col">{t('users:columns.state')}</th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('users:columns.totp')}
                </th>
                <th scope="col" className={styles.hideNarrow}>
                  {t('users:columns.lastSignIn')}
                </th>
                <th scope="col">
                  <span className="sr-only">{t('users:columns.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((person) => (
                <tr key={person.id}>
                  <td>
                    <strong>{person.display_name}</strong>
                    <div className={styles.muted}>{person.email}</div>
                  </td>
                  <td>
                    <Badge tone={person.role === 'Owner' ? 'info' : 'muted'}>{person.role}</Badge>
                  </td>
                  <td className={styles.nowrap}>{scopeText(person.scope)}</td>
                  <td>
                    <Badge
                      tone={
                        person.state === 'active'
                          ? 'ok'
                          : person.state === 'invited'
                            ? 'warn'
                            : 'muted'
                      }
                      icon={person.state === 'active' ? 'check' : undefined}
                    >
                      {t(`users:state.${person.state}`)}
                    </Badge>
                  </td>
                  <td className={styles.hideNarrow}>
                    {person.totp_enabled ? (
                      <Badge tone="ok" icon="check">
                        {t('users:totp.on')}
                      </Badge>
                    ) : (
                      <Badge tone="warn">{t('users:totp.off')}</Badge>
                    )}
                  </td>
                  <td className={`${styles.nowrap} ${styles.hideNarrow}`}>
                    {person.last_sign_in_at ? (
                      <TimeDisplay value={person.last_sign_in_at} />
                    ) : (
                      t('users:never')
                    )}
                  </td>
                  <td>
                    <div className={styles.cellActions}>
                      <Button
                        size="sm"
                        disabledReason={reason}
                        aria-label={t('users:row.editFor', { name: person.display_name })}
                        onClick={() => open({ kind: 'edit', person })}
                      >
                        {t('users:row.edit')}
                      </Button>
                      <Button
                        size="sm"
                        disabledReason={reason}
                        aria-label={t(
                          person.state === 'disabled'
                            ? 'users:row.enableFor'
                            : 'users:row.disableFor',
                          { name: person.display_name },
                        )}
                        onClick={() => open({ kind: 'toggle', person })}
                      >
                        {person.state === 'disabled'
                          ? t('users:row.enable')
                          : t('users:row.disable')}
                      </Button>
                      <Button
                        size="sm"
                        disabledReason={reason}
                        aria-label={t('users:row.resetTotpFor', { name: person.display_name })}
                        onClick={() => open({ kind: 'reset', person })}
                      >
                        {t('users:row.resetTotp')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {action?.kind === 'invite' && roles.data ? (
        <InviteDialog roles={roles.data} zones={zones.data ?? []} onClose={close} />
      ) : null}
      {action?.kind === 'edit' && roles.data ? (
        <EditUserDialog
          person={action.person}
          roles={roles.data}
          zones={zones.data ?? []}
          onClose={close}
        />
      ) : null}
      {action?.kind === 'toggle' ? (
        <ActionDialog
          title={t(
            action.person.state === 'disabled'
              ? 'users:enablePanel.title'
              : 'users:disablePanel.title',
            { name: action.person.display_name },
          )}
          text={t(
            action.person.state === 'disabled'
              ? 'users:enablePanel.text'
              : 'users:disablePanel.text',
          )}
          confirmLabel={t(
            action.person.state === 'disabled'
              ? 'users:enablePanel.confirm'
              : 'users:disablePanel.confirm',
          )}
          danger={action.person.state !== 'disabled'}
          pending={mutation.isPending}
          error={dialogError}
          onConfirm={() => mutation.mutate(action)}
          onClose={close}
        />
      ) : null}
      {action?.kind === 'reset' ? (
        <ActionDialog
          title={t('users:resetPanel.title', { name: action.person.display_name })}
          text={t('users:resetPanel.text')}
          confirmLabel={t('users:resetPanel.confirm')}
          danger
          typedConfirmation={action.person.email}
          pending={mutation.isPending}
          error={dialogError}
          onConfirm={() => mutation.mutate(action)}
          onClose={close}
        />
      ) : null}
    </div>
  )
}
