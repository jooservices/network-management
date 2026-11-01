import { useState, type FormEvent, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Dialog } from '@/ui/overlay/Dialog'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { VaultLockedBanner } from '@/ui/state/VaultLockedBanner'
import { UiIcon } from '@/ui/icons'
import { pushToast } from '@/ui/errors/toast'
import { NoPermission } from '@/ui/errors/pages'
import {
  fetchCredentialProfiles,
  fetchVaultCredentials,
  fetchVaultNodes,
  fetchVaultStatus,
  isVaultLockedError,
  isVaultSessionLocked,
  kindNameKeys,
  type CredentialMetadata,
  type VaultFilters,
  type VaultNode,
  vaultKeys,
} from './api'
import { CredentialFormDialog } from './CredentialFormDialog'
import { RevealButton } from './reveal/RevealButton'
import styles from './vault.module.css'

function formattedDate(value: string | null, fallback: string): string {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? fallback
    : date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
}

export function VaultPage() {
  const { t } = useTranslation('vault')
  const { can, role } = usePermissions()
  const navigate = useNavigate()
  const filters = useSearch({ from: '/_app/vault' }) as VaultFilters
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [unlockError, setUnlockError] = useState('')
  const [unlockBusy, setUnlockBusy] = useState(false)
  const [keyMissing, setKeyMissing] = useState(false)
  const [lockedByResponse, setLockedByResponse] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [chosenNode, setChosenNode] = useState('')
  const [formOpen, setFormOpen] = useState(false)
  const [formCredential, setFormCredential] = useState<CredentialMetadata | undefined>()

  const status = useQuery({ queryKey: vaultKeys.status, queryFn: fetchVaultStatus })
  const locked =
    keyMissing ||
    lockedByResponse ||
    Boolean(status.data?.vaultLocked) ||
    isVaultLockedError(status.error)
  const sessionLocked = !status.data?.unlocked
  const credentials = useQuery({
    queryKey: vaultKeys.credentials(filters),
    queryFn: () => fetchVaultCredentials(filters),
    enabled: status.data?.unlocked === true && !locked,
  })
  const profiles = useQuery({
    queryKey: vaultKeys.profiles,
    queryFn: fetchCredentialProfiles,
    enabled: status.data?.unlocked === true && !locked,
  })
  const nodes = useQuery({ queryKey: vaultKeys.nodes, queryFn: fetchVaultNodes })

  const writeAllowed = can('credential.write') || can('vault.write')
  const revealAllowed = can('credential.reveal') || can('vault.reveal')

  if (role === 'Viewer' || (!can('credential.read') && !can('vault.read_meta'))) {
    return <NoPermission permission={t('permissionRead')} />
  }

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setUnlockError('')
    if (!/^\d{6}$/.test(code)) {
      setUnlockError(t('totpHint'))
      return
    }
    setUnlockBusy(true)
    try {
      await api.request('/api/v1/vault/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      setCode('')
      pushToast('ok', t('unlockSuccess'))
      await queryClient.invalidateQueries({ queryKey: vaultKeys.status })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['vault', 'credentials'] }),
        queryClient.invalidateQueries({ queryKey: vaultKeys.profiles }),
      ])
    } catch (error) {
      if (isVaultLockedError(error)) setKeyMissing(true)
      else if (error instanceof ApiError && error.code === 'totp_invalid')
        setUnlockError(t('totpInvalid'))
      else setUnlockError(t('vaultError'))
      setUnlockBusy(false)
    }
  }

  async function lock() {
    await api.request<void>('/api/v1/vault/lock', { method: 'POST' })
    setCode('')
    await queryClient.cancelQueries({ queryKey: ['vault', 'credentials'] })
    queryClient.removeQueries({ queryKey: ['vault', 'credentials'] })
    queryClient.setQueryData(vaultKeys.status, { unlocked: false })
    pushToast('info', t('lockSuccess'))
  }

  async function updateFilter(key: keyof VaultFilters, value: string) {
    await navigate({
      to: '/vault',
      search: (previous) => ({ ...previous, [key]: value || undefined }),
      replace: false,
    })
  }

  function clearFilters() {
    void navigate({ to: '/vault', search: {} })
  }

  function openAddCredential() {
    setChosenNode('')
    setPickerOpen(true)
  }

  function chooseNode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPickerOpen(false)
    void navigate({
      to: '/vault/node/$nodeId',
      params: { nodeId: chosenNode },
      search: { add: true },
    })
  }

  if (status.isPending) {
    return (
      <article className={styles.page}>
        <PageHeading onLock={undefined} />
        <LoadingSkeleton rows={6} />
      </article>
    )
  }
  if (status.isError && !locked) {
    return <ErrorState error={status.error} onRetry={() => void status.refetch()} />
  }

  if (sessionLocked && !locked) {
    return (
      <article className={styles.page}>
        <PageHeading onLock={undefined} />
        <div className={`${styles.card} ${styles.lockedCard}`}>
          <form className={styles.lockedContent} onSubmit={unlock} autoComplete="off" noValidate>
            <UiIcon name="lock" size={34} />
            <h2>{t('lockedTitle')}</h2>
            <p className={styles.subtle}>{t('lockedDescription')}</p>
            <Field label={t('totpLabel')} hint={t('totpHint')} error={unlockError}>
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                autoComplete="one-time-code"
                disabled={unlockBusy}
              />
            </Field>
            <Button type="submit" variant="primary" loading={unlockBusy}>
              <UiIcon name="lock" size={15} />
              {t('unlock')}
            </Button>
          </form>
        </div>
      </article>
    )
  }

  const data = credentials.data ?? []
  const filterActive = Boolean(filters.kind || filters.zoneId || filters.nodeId || filters.health)
  const zoneOptions = Array.from(new Set((credentials.data ?? []).map((item) => item.zone_id)))
  const nodeOptions = nodes.data ?? []
  const serviceMap = new Map(nodeOptions.map((node) => [node.id, node.services]))
  const keyLocked =
    locked || isVaultLockedError(credentials.error) || isVaultLockedError(profiles.error)

  return (
    <article className={styles.page}>
      {keyLocked ? <VaultLockedBanner /> : null}
      <PageHeading onLock={status.data?.unlocked ? () => void lock() : undefined} />
      {isVaultSessionLocked(credentials.error) ? (
        <div className={`${styles.card} ${styles.lockedCard}`}>
          <form className={styles.lockedContent} onSubmit={unlock} autoComplete="off" noValidate>
            <UiIcon name="lock" size={34} />
            <h2>{t('lockedTitle')}</h2>
            <p className={styles.subtle}>{t('lockedDescription')}</p>
            <Field label={t('totpLabel')} hint={t('totpHint')} error={unlockError}>
              <Input
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
                maxLength={6}
                autoComplete="one-time-code"
              />
            </Field>
            <Button type="submit" variant="primary" loading={unlockBusy}>
              {t('unlock')}
            </Button>
          </form>
        </div>
      ) : keyLocked ? (
        <ErrorState
          error={credentials.error ?? profiles.error ?? status.error}
          onRetry={() => void status.refetch()}
        />
      ) : credentials.isPending ? (
        <LoadingSkeleton rows={7} />
      ) : credentials.isError ? (
        <ErrorState error={credentials.error} onRetry={() => void credentials.refetch()} />
      ) : (
        <>
          <div className={styles.profileGrid}>
            <Stat label={t('credentialsTitle')} value={String(data.length)} />
            <Stat
              label={t('overdue')}
              value={String(data.filter((item) => item.rotation_overdue).length)}
            />
            <Stat
              label={t('lastReveal')}
              value={formattedDate(
                data
                  .map((item) => item.last_revealed_at)
                  .filter((item): item is string => Boolean(item))
                  .sort()
                  .at(-1) ?? null,
                t('lastRevealNever'),
              )}
            />
          </div>

          <div className={styles.toolbar} aria-label={t('filterLabel')}>
            <Filter label={t('kind')}>
              <Select
                value={filters.kind ?? ''}
                options={[
                  { value: '', label: t('allKinds') },
                  ...(['ssh', 'web', 'snmp-v3', 'snmp-v2c', 'snmp-v1', 'api'] as const).map(
                    (kind) => ({
                      value: kind,
                      label: t(kindNameKeys[kind]),
                    }),
                  ),
                ]}
                onChange={(event) => void updateFilter('kind', event.target.value)}
              />
            </Filter>
            <Filter label={t('zone')}>
              <Select
                value={filters.zoneId ?? ''}
                options={[
                  { value: '', label: t('allZones') },
                  ...zoneOptions.map((zone) => ({ value: zone, label: zone })),
                ]}
                onChange={(event) => void updateFilter('zoneId', event.target.value)}
              />
            </Filter>
            <Filter label={t('health')}>
              <Select
                value={filters.health ?? ''}
                options={[
                  { value: '', label: t('allHealth') },
                  { value: 'weak', label: t('healthWeak') },
                  { value: 'reused', label: t('healthReused') },
                  { value: 'expired', label: t('healthExpired') },
                ]}
                onChange={(event) => void updateFilter('health', event.target.value)}
              />
            </Filter>
            <Filter label={t('device')}>
              <Select
                value={filters.nodeId ?? ''}
                options={[
                  { value: '', label: t('allNodes') },
                  ...nodeOptions.map((node: VaultNode) => ({ value: node.id, label: node.name })),
                ]}
                onChange={(event) => void updateFilter('nodeId', event.target.value)}
              />
            </Filter>
            {filterActive ? <Button onClick={clearFilters}>{t('clearFilters')}</Button> : null}
            <Button
              variant="primary"
              disabled={!writeAllowed || keyLocked}
              disabledReason={!keyLocked && !writeAllowed ? t('permissionWrite') : undefined}
              onClick={openAddCredential}
            >
              <UiIcon name="key" size={15} />
              {t('addCredential')}
            </Button>
          </div>

          {data.length === 0 ? (
            <div className={styles.empty}>
              <h2>{filterActive ? t('filteredEmptyTitle') : t('noVaultCredentialsTitle')}</h2>
              <p>{filterActive ? null : t('noVaultCredentialsBody')}</p>
              {filterActive ? (
                <Button onClick={clearFilters}>{t('clearFilters')}</Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={!writeAllowed || keyLocked}
                  disabledReason={!keyLocked && !writeAllowed ? t('permissionWrite') : undefined}
                  onClick={openAddCredential}
                >
                  {t('addCredential')}
                </Button>
              )}
            </div>
          ) : (
            <CredentialTable
              data={data}
              revealAllowed={revealAllowed}
              writeAllowed={writeAllowed}
              locked={keyLocked}
              onVaultLocked={() => setLockedByResponse(true)}
              onRotate={(item) => {
                setFormCredential(item)
                setFormOpen(true)
              }}
            />
          )}

          {profiles.isPending ? <LoadingSkeleton rows={2} /> : null}
          {profiles.isError && !keyLocked ? (
            <ErrorState error={profiles.error} onRetry={() => void profiles.refetch()} />
          ) : null}
          {!profiles.isError && profiles.data ? (
            <section className={styles.card} aria-labelledby="vault-profiles-heading">
              <div className={styles.sectionHeading}>
                <div>
                  <h2 id="vault-profiles-heading">{t('profilesSectionTitle')}</h2>
                  <p className={styles.subtle}>{t('profilesSectionDescription')}</p>
                </div>
                <Link to="/vault/profiles" className={styles.link}>
                  {t('profilesTitle')}
                </Link>
              </div>
              <div className={styles.profileGrid}>
                {profiles.data.map((profile) => (
                  <div className={styles.stat} key={profile.id}>
                    <strong>{profile.name}</strong>
                    <span className={styles.statLabel}>
                      {t(kindNameKeys[profile.protocol as keyof typeof kindNameKeys])}
                    </span>
                    <span className={styles.metadata}>{profile.scope_summary}</span>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      <NodePicker
        open={pickerOpen}
        nodes={nodeOptions}
        value={chosenNode}
        onChange={setChosenNode}
        onClose={() => setPickerOpen(false)}
        onSubmit={chooseNode}
      />
      <CredentialFormDialog
        key={formCredential?.id ?? 'vault-new'}
        open={formOpen}
        mode="rotate"
        nodeId={formCredential?.node_id ?? ''}
        services={serviceMap.get(formCredential?.node_id ?? '') ?? []}
        credential={formCredential}
        canWrite={writeAllowed}
        locked={keyLocked}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          void queryClient.invalidateQueries({ queryKey: ['vault', 'credentials'] })
          void queryClient.invalidateQueries({
            queryKey: vaultKeys.nodeCredentials(formCredential?.node_id ?? ''),
          })
        }}
      />
    </article>
  )
}

function PageHeading({ onLock }: { onLock?: () => void }) {
  const { t } = useTranslation('vault')
  return (
    <div className={styles.headingRow}>
      <div className={styles.headingCopy}>
        <h1>{t('title')}</h1>
        <p>{t('description')}</p>
      </div>
      {onLock ? <Button onClick={onLock}>{t('lock')}</Button> : null}
    </div>
  )
}

function Filter({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={styles.filter}>
      <span className={styles.filterLabel}>{label}</span>
      {children}
    </label>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <span className={styles.statValue}>{value}</span>
    </div>
  )
}

function CredentialTable({
  data,
  revealAllowed,
  writeAllowed,
  locked,
  onVaultLocked,
  onRotate,
}: {
  data: CredentialMetadata[]
  revealAllowed: boolean
  writeAllowed: boolean
  locked: boolean
  onVaultLocked: () => void
  onRotate: (item: CredentialMetadata) => void
}) {
  const { t } = useTranslation('vault')
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <thead>
          <tr>
            {[
              t('device'),
              t('service'),
              t('label'),
              t('username'),
              t('kind'),
              t('version'),
              t('secret'),
              t('age'),
              t('lastReveal'),
              t('health'),
              t('actions'),
            ].map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.map((item) => (
            <tr key={item.id}>
              <td data-label={t('device')}>
                <Link
                  className={styles.link}
                  to="/vault/node/$nodeId"
                  params={{ nodeId: item.node_id }}
                  search={{ add: false }}
                >
                  {item.node_name}
                </Link>
              </td>
              <td data-label={t('service')}>
                <span className={styles.serviceText}>{item.service}</span>
              </td>
              <td data-label={t('label')}>
                <strong>{item.label}</strong>
              </td>
              <td data-label={t('username')}>{item.username}</td>
              <td data-label={t('kind')}>
                <span className={styles.badge}>{t(kindNameKeys[item.kind])}</span>
              </td>
              <td data-label={t('version')}>{item.version}</td>
              <td data-label={t('secret')}>
                <span className={styles.masked}>
                  <UiIcon name="lock" size={14} />
                  {t('secretMask')}
                </span>
              </td>
              <td data-label={t('age')}>
                <span>
                  {item.age_days === 1
                    ? t('dayAgo', { count: 1 })
                    : t('daysAgo', { count: item.age_days })}
                  {item.rotation_overdue ? (
                    <span className={`${styles.badge} ${styles.badgeWarn}`}>{t('overdue')}</span>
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
                  <RevealButton
                    credentialId={item.id}
                    field="secret"
                    mode="show"
                    label={t('credentialActions.reveal')}
                    disabled={!revealAllowed}
                    disabledHint={t('permissionReveal')}
                    locked={locked}
                    onVaultLocked={onVaultLocked}
                  />
                  <RevealButton
                    credentialId={item.id}
                    field="secret"
                    mode="copy"
                    label={t('credentialActions.copy')}
                    disabled={!revealAllowed}
                    disabledHint={t('permissionReveal')}
                    locked={locked}
                    onVaultLocked={onVaultLocked}
                  />
                  <Button
                    size="sm"
                    disabled={!writeAllowed || locked}
                    disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                    onClick={() => onRotate(item)}
                  >
                    {t('credentialActions.rotate')}
                  </Button>
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function HealthBadges({ health }: { health: CredentialMetadata['health'] }) {
  const { t } = useTranslation('vault')
  if (health.length === 0)
    return <span className={`${styles.badge} ${styles.badgeGood}`}>{t('healthGood')}</span>
  return (
    <span className={styles.badgeRow}>
      {health.map((item) => (
        <span
          className={`${styles.badge} ${item === 'expired' ? styles.badgeBad : styles.badgeWarn}`}
          key={item}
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

function NodePicker({
  open,
  nodes,
  value,
  onChange,
  onClose,
  onSubmit,
}: {
  open: boolean
  nodes: VaultNode[]
  value: string
  onChange: (value: string) => void
  onClose: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  const { t } = useTranslation('vault')
  return (
    <Dialog
      open={open}
      title={t('addCredential')}
      onClose={onClose}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          <Button variant="primary" type="submit" form="vault-node-picker" disabled={!value}>
            {t('continue')}
          </Button>
        </>
      }
    >
      <form id="vault-node-picker" onSubmit={onSubmit}>
        <Field label={t('device')}>
          <Select
            value={value}
            options={nodes.map((node) => ({ value: node.id, label: node.name }))}
            onChange={(event) => onChange(event.target.value)}
            placeholder={t('chooseDevice')}
          />
        </Field>
      </form>
    </Dialog>
  )
}
