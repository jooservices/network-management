import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { ActionDialog } from '@/features/shared/ActionDialog'
import { Badge } from '@/features/shared/Badge'
import styles from '@/features/shared/admin.module.css'
import { fetchZones } from '@/features/users/api'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { messageForError } from '@/ui/errors/messages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { NoPermission } from '@/ui/state/NoPermission'
import { fetchTokens, revokeToken, type ApiToken, type CreatedToken } from './api'
import { CreateTokenDialog } from './CreateTokenDialog'
import { TokenResultDialog } from './TokenResultDialog'

const VISIBLE_CHIPS = 3

function shownPrefix(prefix: string): string {
  return `${prefix}\u2026`
}

export function TokensTab() {
  const { t } = useTranslation('tokens')
  const { can, role, permissions } = usePermissions()
  const queryClient = useQueryClient()
  const [all, setAll] = useState(false)
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreatedToken | null>(null)
  const [revoking, setRevoking] = useState<ApiToken | null>(null)
  const allowed = can('tokens.manage')
  const reason = allowed ? undefined : 'tokens.manage'
  const showAll = all && can('users.write')

  const tokens = useQuery({
    queryKey: ['tokens', showAll],
    queryFn: () => fetchTokens(showAll),
    enabled: allowed,
  })
  const zones = useQuery({
    queryKey: ['zones'],
    queryFn: fetchZones,
    enabled: creating && can('node.read'),
  })

  const revoke = useMutation({
    mutationFn: (token: ApiToken) => revokeToken(token.id),
    onSuccess: (_data, token) => {
      void queryClient.invalidateQueries({ queryKey: ['tokens'] })
      pushToast('ok', t('toast.revoked', { name: token.name }))
      setRevoking(null)
    },
  })

  if (!allowed) {
    return (
      <div>
        <NoPermission permission="tokens.manage" />
        <p className="sr-only">{t('noPermission')}</p>
        <Button variant="primary" disabledReason={reason}>
          {t('create')}
        </Button>
      </div>
    )
  }

  const rows = tokens.data ?? []
  const header = (
    <div className={styles.toolbar}>
      <Button variant="primary" onClick={() => setCreating(true)}>
        {t('create')}
      </Button>
      {can('users.write') ? (
        <Checkbox label={t('allUsers')} checked={all} onChange={setAll} />
      ) : null}
    </div>
  )

  let body
  if (tokens.isPending) {
    body = <LoadingSkeleton rows={5} />
  } else if (tokens.isError) {
    body = <ErrorState error={tokens.error} onRetry={() => void tokens.refetch()} />
  } else if (rows.length === 0) {
    body = (
      <EmptyState
        icon="lock"
        title={t('empty.title')}
        text={t('empty.text')}
        action={
          <Button variant="primary" onClick={() => setCreating(true)}>
            {t('empty.action')}
          </Button>
        }
      />
    )
  } else {
    body = (
      <div className={styles.scroll}>
        <table className={styles.table}>
          <caption className="sr-only">{t('title')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('columns.name')}</th>
              {showAll ? <th scope="col">{t('columns.owner')}</th> : null}
              <th scope="col">{t('columns.permissions')}</th>
              <th scope="col">{t('columns.scope')}</th>
              <th scope="col" className={styles.hideNarrow}>
                {t('columns.created')}
              </th>
              <th scope="col" className={styles.hideNarrow}>
                {t('columns.lastUsed')}
              </th>
              <th scope="col">{t('columns.expires')}</th>
              <th scope="col">
                <span className="sr-only">{t('columns.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((token) => (
              <tr key={token.id}>
                <td>
                  <strong>{token.name}</strong>
                  <div className={`${styles.muted} ${styles.mono}`}>
                    {shownPrefix(token.prefix)}
                  </div>
                </td>
                {showAll ? <td>{token.owner}</td> : null}
                <td>
                  <ul className={styles.chips} style={{ margin: 0, padding: 0 }}>
                    {token.permissions.slice(0, VISIBLE_CHIPS).map((permission) => (
                      <li key={permission} style={{ listStyle: 'none' }}>
                        <span className={`${styles.badge} ${styles.muted} ${styles.mono}`}>
                          {permission}
                        </span>
                      </li>
                    ))}
                    {token.permissions.length > VISIBLE_CHIPS ? (
                      <li style={{ listStyle: 'none' }}>
                        <span className={`${styles.badge} ${styles.muted}`}>
                          {t('more', { count: token.permissions.length - VISIBLE_CHIPS })}
                        </span>
                      </li>
                    ) : null}
                  </ul>
                </td>
                <td className={styles.nowrap}>
                  {token.zone ? t('scopeZone', { name: token.zone }) : t('scopeAll')}
                </td>
                <td className={`${styles.nowrap} ${styles.hideNarrow}`}>
                  <TimeDisplay value={token.created_at} />
                </td>
                <td className={`${styles.nowrap} ${styles.hideNarrow}`}>
                  {token.last_used_at ? (
                    <>
                      <TimeDisplay value={token.last_used_at} />
                      {token.last_used_ip ? (
                        <div className={`${styles.muted} ${styles.mono}`}>{token.last_used_ip}</div>
                      ) : null}
                    </>
                  ) : (
                    t('neverUsed')
                  )}
                </td>
                <td className={styles.nowrap}>
                  {token.state === 'revoked' ? (
                    <Badge tone="bad" icon="x">
                      {t('revokedBadge')}
                    </Badge>
                  ) : token.state === 'expired' ? (
                    <Badge tone="warn" icon="alert">
                      {t('expired')}
                    </Badge>
                  ) : token.expires_at ? (
                    <TimeDisplay value={token.expires_at} mode="absolute" />
                  ) : (
                    t('never')
                  )}
                </td>
                <td>
                  {token.state === 'revoked' ? null : (
                    <div className={styles.cellActions}>
                      <Button
                        size="sm"
                        aria-label={t('revokeFor', { name: token.name })}
                        onClick={() => {
                          revoke.reset()
                          setRevoking(token)
                        }}
                      >
                        {t('revoke')}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <div className={styles.stack}>
      <p className={styles.muted}>{t('intro')}</p>
      {header}
      {body}
      {creating ? (
        <CreateTokenDialog
          held={permissions}
          isOwner={role === 'Owner'}
          zones={(zones.data ?? []).map((zone) => zone.name)}
          onCreated={(result) => {
            setCreating(false)
            setCreated(result)
            pushToast('ok', t('toast.created', { name: result.details.name }))
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {created ? (
        <TokenResultDialog value={created.token} onClose={() => setCreated(null)} />
      ) : null}
      {revoking ? (
        <ActionDialog
          danger
          title={t('revokePanel.title', { name: revoking.name })}
          text={t('revokePanel.text')}
          confirmLabel={t('revokePanel.confirm')}
          pending={revoke.isPending}
          error={revoke.isError ? (messageForError(revoke.error) ?? t('errors.generic')) : null}
          onConfirm={() => revoke.mutate(revoking)}
          onClose={() => setRevoking(null)}
        />
      ) : null}
    </div>
  )
}
