import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { NoPermission } from '@/ui/errors/pages'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { IconButton } from '@/ui/form/IconButton'
import { Drawer } from '@/ui/overlay/Drawer'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { VaultLockedBanner } from '@/ui/state/VaultLockedBanner'
import { UiIcon } from '@/ui/icons'
import type { CredentialMetadata, CredentialVersion } from './api'
import { kindNameKeys } from './api'
import {
  fetchCredentialVersions,
  fetchVaultNode,
  fetchNodeCredentials,
  isVaultLockedError,
  vaultKeys,
} from './api'
import { CredentialFormDialog } from './CredentialFormDialog'
import { RevealButton } from './reveal/RevealButton'
import styles from './vault.module.css'

type NodeCredentialResponse =
  CredentialMetadata[] | { credentials: CredentialMetadata[]; vaultLocked?: boolean }

function normalized(value: NodeCredentialResponse | undefined): CredentialMetadata[] {
  if (!value) return []
  return Array.isArray(value) ? value : value.credentials
}

function carriedLocked(value: NodeCredentialResponse | undefined): boolean {
  return Boolean(value && !Array.isArray(value) && value.vaultLocked)
}

function formattedDate(value: string | null, fallback: string): string {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? fallback
    : date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
}

export function NodeCredentials({
  nodeId,
  autoAdd = false,
}: {
  nodeId: string
  autoAdd?: boolean
}) {
  const { t } = useTranslation('vault')
  const { can, role } = usePermissions()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<'add' | 'edit' | 'rotate' | null>(() => (autoAdd ? 'add' : null))
  const [selected, setSelected] = useState<CredentialMetadata | undefined>()
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<CredentialMetadata | undefined>()
  const [lockedByResponse, setLockedByResponse] = useState(false)
  const query = useQuery({
    queryKey: vaultKeys.nodeCredentials(nodeId),
    queryFn: () => fetchNodeCredentials(nodeId) as Promise<NodeCredentialResponse>,
  })
  const node = useQuery({ queryKey: vaultKeys.node(nodeId), queryFn: () => fetchVaultNode(nodeId) })
  const versions = useQuery({
    queryKey: vaultKeys.versions(selected?.id ?? ''),
    queryFn: () => fetchCredentialVersions(selected?.id ?? ''),
    enabled: versionsOpen && Boolean(selected),
  })

  const writeAllowed = can('credential.write') || can('vault.write')
  const revealAllowed = can('credential.reveal') || can('vault.reveal')
  const viewer = role === 'Viewer'
  const locked = lockedByResponse || carriedLocked(query.data) || isVaultLockedError(query.error)
  const data = normalized(query.data)
  const services = node.data?.services ?? []

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: vaultKeys.nodeCredentials(nodeId) }),
      queryClient.invalidateQueries({ queryKey: vaultKeys.credentials({}) }),
      queryClient.invalidateQueries({ queryKey: vaultKeys.versions(selected?.id ?? '') }),
    ])
  }

  async function removeCredential() {
    if (!deleteTarget) return
    try {
      await api.request<void>(`/api/v1/credentials/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      })
      setDeleteTarget(undefined)
      pushToast('ok', t('deleteSuccess'))
      await refresh()
    } catch (error) {
      if (error instanceof ApiError && error.code === 'credential_in_use') {
        setDeleteTarget(undefined)
        pushToast('bad', t('credentialInUse', { name: error.profileName ?? t('profilesTitle') }))
      } else if (isVaultLockedError(error)) {
        setLockedByResponse(true)
      } else {
        pushToast('bad', t('errors.save'))
      }
    }
  }

  async function restoreVersion(version: CredentialVersion) {
    if (!selected) return
    try {
      await api.request(`/api/v1/credentials/${encodeURIComponent(selected.id)}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: version.version }),
      })
      pushToast('ok', t('restoreSuccess'))
      await refresh()
    } catch (error) {
      if (isVaultLockedError(error)) setLockedByResponse(true)
      else pushToast('bad', t('errors.save'))
    }
  }

  function openForm(mode: 'add' | 'edit' | 'rotate', item?: CredentialMetadata) {
    setSelected(item)
    setForm(mode)
  }

  if (!can('credential.read') && !can('vault.read_meta')) {
    return <NoPermission permission={t('permissionRead')} />
  }
  if (query.isPending) return <LoadingSkeleton rows={5} />
  if (query.isError && !locked) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />
  }

  return (
    <section className={styles.page} aria-labelledby="node-credentials-title">
      {locked ? <VaultLockedBanner /> : null}
      <div className={styles.sectionHeading}>
        <div className={styles.headingCopy}>
          <h2 id="node-credentials-title">{t('credentialsTitle')}</h2>
          <p>{t('nodeSubtitle')}</p>
        </div>
        <Button
          variant="primary"
          disabled={locked || !writeAllowed}
          disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
          onClick={() => openForm('add')}
        >
          <UiIcon name="key" size={16} />
          {t('addNodeCredential')}
        </Button>
      </div>

      {query.isError && locked ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : data.length === 0 ? (
        <div className={styles.empty}>
          <h3>{t('noNodeCredentialsTitle')}</h3>
          <p>{t('noNodeCredentialsBody')}</p>
          <Button
            variant="primary"
            disabled={locked || !writeAllowed}
            disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
            onClick={() => openForm('add')}
          >
            {t('addNodeCredential')}
          </Button>
        </div>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{t('label')}</th>
                <th scope="col">{t('kind')}</th>
                {!viewer ? (
                  <>
                    <th scope="col">{t('username')}</th>
                    <th scope="col">{t('version')}</th>
                    <th scope="col">{t('age')}</th>
                    <th scope="col">{t('lastReveal')}</th>
                    <th scope="col">{t('health')}</th>
                    <th scope="col">{t('actions')}</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {data.map((item) => (
                <tr key={item.id}>
                  <td data-label={t('label')}>
                    <span className={styles.rowLabel}>
                      <UiIcon name="key" size={15} />
                      {item.label}
                    </span>
                  </td>
                  <td data-label={t('kind')}>
                    <span className={styles.badge}>{t(kindNameKeys[item.kind])}</span>
                  </td>
                  {!viewer ? (
                    <>
                      <td data-label={t('username')}>{item.username}</td>
                      <td data-label={t('version')}>{item.version}</td>
                      <td data-label={t('age')}>
                        <span>
                          {item.age_days === 1
                            ? t('dayAgo', { count: item.age_days })
                            : t('daysAgo', { count: item.age_days })}
                          {item.rotation_overdue ? (
                            <span className={`${styles.badge} ${styles.badgeWarn}`}>
                              <UiIcon name="alert" size={13} />
                              {t('overdue')}
                            </span>
                          ) : null}
                        </span>
                      </td>
                      <td data-label={t('lastReveal')}>
                        {item.last_revealed_by ? (
                          <span>
                            {item.last_revealed_by}
                            <span className={styles.metadata}>
                              {t('separator')}
                              {formattedDate(item.last_revealed_at, t('lastRevealNever'))}
                            </span>
                          </span>
                        ) : (
                          t('lastRevealNever')
                        )}
                      </td>
                      <td data-label={t('health')}>
                        <HealthBadges health={item.health} />
                      </td>
                      <td data-label={t('actions')}>
                        <span className={styles.actions}>
                          {!locked ? (
                            <>
                              <RevealButton
                                credentialId={item.id}
                                field="secret"
                                mode="show"
                                locked={locked}
                                label={t('credentialActions.reveal')}
                                disabled={!revealAllowed}
                                onVaultLocked={() => setLockedByResponse(true)}
                              />
                              <RevealButton
                                credentialId={item.id}
                                field="secret"
                                mode="copy"
                                locked={locked}
                                label={t('credentialActions.copy')}
                                disabled={!revealAllowed}
                                onVaultLocked={() => setLockedByResponse(true)}
                              />
                            </>
                          ) : null}
                          <IconButton
                            label={t('credentialActions.edit')}
                            disabled={locked || !writeAllowed}
                            disabledReason={
                              !locked && !writeAllowed ? t('permissionWrite') : undefined
                            }
                            onClick={() => openForm('edit', item)}
                          >
                            <UiIcon name="settings" size={16} />
                          </IconButton>
                          <Button
                            size="sm"
                            disabled={locked || !writeAllowed}
                            disabledReason={
                              !locked && !writeAllowed ? t('permissionWrite') : undefined
                            }
                            onClick={() => openForm('rotate', item)}
                          >
                            {t('credentialActions.rotate')}
                          </Button>
                          <IconButton
                            label={t('credentialActions.versions')}
                            disabled={locked}
                            onClick={() => {
                              setSelected(item)
                              setVersionsOpen(true)
                            }}
                          >
                            <UiIcon name="history" size={16} />
                          </IconButton>
                          <IconButton
                            label={t('credentialActions.delete')}
                            variant="danger"
                            disabled={locked || !writeAllowed}
                            disabledReason={
                              !locked && !writeAllowed ? t('permissionWrite') : undefined
                            }
                            onClick={() => setDeleteTarget(item)}
                          >
                            <UiIcon name="x" size={16} />
                          </IconButton>
                        </span>
                      </td>
                    </>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <CredentialFormDialog
        key={`${form ?? 'closed'}-${selected?.id ?? 'new'}`}
        open={form !== null}
        mode={form ?? 'add'}
        nodeId={nodeId}
        services={services}
        credential={selected}
        locked={locked}
        canWrite={writeAllowed}
        onClose={() => setForm(null)}
        onSaved={() => void refresh()}
      />

      <VersionsDrawer
        open={versionsOpen}
        item={selected}
        versions={versions.data ?? []}
        loading={versions.isPending}
        error={versions.isError}
        isOwner={role === 'Owner'}
        locked={locked}
        onRetry={() => void versions.refetch()}
        onClose={() => setVersionsOpen(false)}
        onRestore={(version) => void restoreVersion(version)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('deleteTitle', { label: deleteTarget?.label ?? '' })}
        text={t('deleteBody')}
        detail={t('deleteTypeHint', { label: deleteTarget?.label ?? '' })}
        typedConfirmation={deleteTarget?.label}
        confirmLabel={t('deleteConfirm')}
        danger
        onConfirm={() => void removeCredential()}
        onClose={() => setDeleteTarget(undefined)}
      />
    </section>
  )
}

function HealthBadges({ health }: { health: CredentialMetadata['health'] }) {
  const { t } = useTranslation('vault')
  if (health.length === 0) return <span className={styles.badge}>{t('healthGood')}</span>
  return (
    <span className={styles.badgeRow}>
      {health.map((item) => (
        <span
          key={item}
          className={`${styles.badge} ${item === 'expired' ? styles.badgeBad : styles.badgeWarn}`}
        >
          {item === 'weak'
            ? t('healthWeak')
            : item === 'reused'
              ? t('healthReused')
              : t('healthExpired')}
        </span>
      ))}
    </span>
  )
}

function VersionsDrawer({
  open,
  item,
  versions,
  loading,
  error,
  isOwner,
  locked,
  onRetry,
  onClose,
  onRestore,
}: {
  open: boolean
  item?: CredentialMetadata
  versions: CredentialVersion[]
  loading: boolean
  error: boolean
  isOwner: boolean
  locked: boolean
  onRetry: () => void
  onClose: () => void
  onRestore: (version: CredentialVersion) => void
}) {
  const { t } = useTranslation('vault')
  return (
    <Drawer
      open={open}
      title={t('versionsTitle', { label: item?.label ?? '' })}
      onClose={onClose}
      size="md"
    >
      <p className={styles.subtle}>{t('versionMetaOnly')}</p>
      {loading ? <LoadingSkeleton rows={3} /> : null}
      {error ? <ErrorState onRetry={onRetry} /> : null}
      <div className={styles.versionList}>
        {versions.map((version) => (
          <div className={styles.versionItem} key={version.version}>
            <div>
              <strong>
                {t('versionCreated', {
                  version: version.version,
                  date: formattedDate(version.created_at, t('lastRevealNever')),
                })}
              </strong>
              <div className={styles.metadata}>{version.created_by}</div>
              {version.current ? (
                <span className={`${styles.badge} ${styles.badgeGood}`}>{t('currentVersion')}</span>
              ) : null}
            </div>
            {!version.current ? (
              isOwner ? (
                <Button disabled={locked} onClick={() => onRestore(version)}>
                  {t('credentialActions.restore')}
                </Button>
              ) : (
                <span className={styles.subtle} tabIndex={0} title={t('restoreOwnerHint')}>
                  <Button disabled aria-label={t('restoreVersion', { version: version.version })}>
                    {t('credentialActions.restore')}
                  </Button>
                  <span className="sr-only">{t('restoreOwnerHint')}</span>
                </span>
              )
            ) : null}
          </div>
        ))}
      </div>
    </Drawer>
  )
}

export function NodeCredentialsPage() {
  const { t } = useTranslation('vault')
  const { nodeId } = useParams({ from: '/_app/vault/node/$nodeId' })
  const search = useSearch({ from: '/_app/vault/node/$nodeId' })
  const node = useQuery({ queryKey: vaultKeys.node(nodeId), queryFn: () => fetchVaultNode(nodeId) })
  const nodeName = node.data?.name ?? nodeId
  return (
    <article className={styles.page}>
      <div className={styles.headingRow}>
        <div className={styles.headingCopy}>
          <h1>{t('nodeTitle')}</h1>
          <p>{nodeName}</p>
        </div>
        <Link to="/vault" className={styles.link}>
          {t('title')}
        </Link>
      </div>
      <NodeCredentials nodeId={nodeId} autoAdd={search.add} />
    </article>
  )
}
