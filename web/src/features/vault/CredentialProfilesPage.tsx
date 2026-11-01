import { useMemo, useState, type DragEvent, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { NoPermission } from '@/ui/errors/pages'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Textarea } from '@/ui/form/Textarea'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { VaultLockedBanner } from '@/ui/state/VaultLockedBanner'
import { UiIcon } from '@/ui/icons'
import { pushToast } from '@/ui/errors/toast'
import type { CredentialProfile, ProfileInput } from './api'
import {
  createProfile,
  fetchCredentialProfiles,
  isVaultLockedError,
  kindNameKeys,
  updateProfile as patchProfile,
  vaultKeys,
} from './api'
import styles from './vault.module.css'

const protocols = ['snmp-v3', 'snmp-v2c', 'ssh', 'hypervisor-api'] as const
// POST /api/v1/credential-profiles/{id}/test exists on the server (reachability of the profile's port).
const mockTestEndpointAvailable = true

function dateLabel(value: string | null, fallback: string): string {
  if (!value) return fallback
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? fallback
    : date.toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })
}

export function CredentialProfilesPage() {
  const { t } = useTranslation('vault')
  const { can, role } = usePermissions()
  const queryClient = useQueryClient()
  const profilesQuery = useQuery({ queryKey: vaultKeys.profiles, queryFn: fetchCredentialProfiles })
  const [formOpen, setFormOpen] = useState(false)
  const [selected, setSelected] = useState<CredentialProfile | undefined>()
  const [deleteTarget, setDeleteTarget] = useState<CredentialProfile | undefined>()
  const [testTarget, setTestTarget] = useState<CredentialProfile | undefined>()
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropId, setDropId] = useState<string | null>(null)
  const [lockedByResponse, setLockedByResponse] = useState(false)
  const [testResult, setTestResult] = useState<{
    passed: boolean
    text: string
    duration: number
  } | null>(null)
  const profiles = useMemo(() => profilesQuery.data ?? [], [profilesQuery.data])
  const locked = lockedByResponse || isVaultLockedError(profilesQuery.error)
  const writeAllowed = can('credential.write') || can('vault.write')
  const canRead = can('credential.read') || can('vault.read_meta')
  const groups = useMemo(
    () =>
      protocols.map((protocol) => ({
        protocol,
        rows: profiles
          .filter((profile) => profile.protocol === protocol)
          .sort((left, right) => left.priority - right.priority),
      })),
    [profiles],
  )

  if (!canRead || role === 'Viewer') return <NoPermission permission={t('permissionRead')} />

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: vaultKeys.profiles })
  }

  async function updateProfile(profile: CredentialProfile, update: Partial<CredentialProfile>) {
    // show the change at once; the server's answer replaces it, a failure puts the old state back
    queryClient.setQueryData<CredentialProfile[]>(vaultKeys.profiles, (current) =>
      current?.map((item) => (item.id === profile.id ? { ...item, ...update } : item)),
    )
    try {
      const result = await patchProfile(profile, update)
      queryClient.setQueryData<CredentialProfile[]>(vaultKeys.profiles, (current) =>
        current?.map((item) => (item.id === result.id ? result : item)),
      )
    } catch (error) {
      await refresh()
      if (isVaultLockedError(error)) setLockedByResponse(true)
      else pushToast('bad', t('errors.save'))
    }
  }

  async function reorder(protocol: string, fromId: string, toId: string) {
    if (!writeAllowed || locked || fromId === toId) return
    const group = [...profiles]
      .filter((profile) => profile.protocol === protocol)
      .sort((left, right) => left.priority - right.priority)
    const fromIndex = group.findIndex((item) => item.id === fromId)
    const toIndex = group.findIndex((item) => item.id === toId)
    if (fromIndex < 0 || toIndex < 0) return
    const [moving] = group.splice(fromIndex, 1)
    if (!moving) return
    group.splice(toIndex, 0, moving)
    const reordered = group.map((item, index) => ({ ...item, priority: index + 1 }))
    const merged = profiles.map((item) => reordered.find((next) => next.id === item.id) ?? item)
    queryClient.setQueryData(vaultKeys.profiles, merged)
    const allIds = protocols.flatMap((kind) =>
      merged
        .filter((profile) => profile.protocol === kind)
        .sort((left, right) => left.priority - right.priority)
        .map((profile) => profile.id),
    )
    try {
      await api.request('/api/v1/vault/profiles/reorder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: allIds }),
      })
      pushToast('ok', t('profiles.orderSaved'))
    } catch (error) {
      await refresh()
      if (isVaultLockedError(error)) setLockedByResponse(true)
      else pushToast('bad', t('errors.reorder'))
    }
  }

  function onDrop(event: DragEvent<HTMLElement>, protocol: string, targetId: string) {
    event.preventDefault()
    const sourceId = draggedId ?? event.dataTransfer.getData('text/plain')
    setDropId(null)
    setDraggedId(null)
    if (sourceId) void reorder(protocol, sourceId, targetId)
  }

  async function removeProfile() {
    if (!deleteTarget) return
    try {
      await api.request<void>(`/api/v1/vault/profiles/${encodeURIComponent(deleteTarget.id)}`, {
        method: 'DELETE',
      })
      setDeleteTarget(undefined)
      pushToast('ok', t('profiles.deleteSuccess'))
      await refresh()
    } catch (error) {
      if (isVaultLockedError(error)) setLockedByResponse(true)
      else pushToast('bad', t('errors.save'))
    }
  }

  async function runTest(event: FormEvent<HTMLFormElement>, address: string) {
    event.preventDefault()
    if (!testTarget) return
    setTestResult(null)
    try {
      const result = await api.request<{
        result: string
        reason?: string
        banner?: string
        sys_descr?: string
        duration_ms: number
      }>(`/api/v1/credential-profiles/${encodeURIComponent(testTarget.id)}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
      })
      const passed = result.result === 'passed'
      const reason = result.reason
        ? t(`profiles.reason.${result.reason}`, { defaultValue: result.reason })
        : ''
      const text = result.banner ?? result.sys_descr ?? reason
      setTestResult({ passed, text, duration: result.duration_ms })
      if (passed) pushToast('ok', t('profiles.testPassed', { duration: result.duration_ms }))
    } catch (error) {
      if (isVaultLockedError(error)) setLockedByResponse(true)
      else
        setTestResult({
          passed: false,
          text:
            error instanceof ApiError && error.errors[0]
              ? error.errors[0].message
              : t('reveal.genericError'),
          duration: 0,
        })
    }
  }

  function startEdit(profile?: CredentialProfile) {
    setSelected(profile)
    setFormOpen(true)
  }

  if (profilesQuery.isPending) {
    return (
      <article className={styles.page}>
        <PageHeading />
        <LoadingSkeleton rows={5} />
      </article>
    )
  }
  if (profilesQuery.isError && !locked) {
    return <ErrorState error={profilesQuery.error} onRetry={() => void profilesQuery.refetch()} />
  }

  return (
    <article className={styles.page}>
      {locked ? <VaultLockedBanner /> : null}
      <div className={styles.headingRow}>
        <div className={styles.headingCopy}>
          <h1>{t('profilesTitle')}</h1>
          <p>{t('profilesSubtitle')}</p>
        </div>
        <Button
          variant="primary"
          disabled={!writeAllowed || locked}
          disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
          onClick={() => startEdit()}
        >
          <UiIcon name="box" size={15} />
          {t('profiles.add')}
        </Button>
      </div>
      {profilesQuery.isError && locked ? (
        <ErrorState error={profilesQuery.error} onRetry={() => void profilesQuery.refetch()} />
      ) : profiles.length === 0 ? (
        <div className={styles.empty}>
          <h2>{t('profiles.emptyTitle')}</h2>
          <p>{t('profiles.emptyBody')}</p>
          <Button
            variant="primary"
            disabled={!writeAllowed || locked}
            disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
            onClick={() => startEdit()}
          >
            {t('profiles.add')}
          </Button>
        </div>
      ) : (
        <div className={styles.profileGroups}>
          {groups
            .filter((group) => group.rows.length > 0)
            .map((group) => (
              <section
                className={styles.profileGroup}
                key={group.protocol}
                aria-labelledby={`profile-group-${group.protocol}`}
              >
                <div className={styles.groupHeading}>
                  <h2 id={`profile-group-${group.protocol}`}>{t(kindNameKeys[group.protocol])}</h2>
                  <span className={styles.metadata}>{t('profiles.priority')}</span>
                </div>
                {group.rows.map((profile, index) => (
                  <div
                    className={`${styles.profileCard} ${dropId === profile.id ? styles.droppable : ''}`}
                    key={profile.id}
                    draggable={writeAllowed && !locked}
                    onDragStart={(event) => {
                      event.dataTransfer.setData('text/plain', profile.id)
                      setDraggedId(profile.id)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setDropId(profile.id)
                    }}
                    onDragLeave={() => setDropId(null)}
                    onDrop={(event) => onDrop(event, group.protocol, profile.id)}
                    onDragEnd={() => {
                      setDraggedId(null)
                      setDropId(null)
                    }}
                  >
                    <div className={styles.profileMain}>
                      <UiIcon name="key" size={17} />
                      <div>
                        <strong>{profile.name}</strong>
                        <div className={styles.metadata}>
                          {profile.username}
                          {profile.username ? t('separator') : null}
                          {profile.scope_summary || t('profiles.scopeAll')}
                        </div>
                      </div>
                    </div>
                    <div className={styles.profileActions}>
                      <Button
                        size="sm"
                        disabled={locked || !writeAllowed || index === 0}
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        aria-label={t('profiles.moveEarlier', { name: profile.name })}
                        onClick={() =>
                          void reorder(
                            group.protocol,
                            profile.id,
                            group.rows[index - 1]?.id ?? profile.id,
                          )
                        }
                      >
                        {t('profiles.moveEarlier', { name: profile.name })}
                      </Button>
                      <Button
                        size="sm"
                        disabled={locked || !writeAllowed || index === group.rows.length - 1}
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        aria-label={t('profiles.moveLater', { name: profile.name })}
                        onClick={() =>
                          void reorder(
                            group.protocol,
                            profile.id,
                            group.rows[index + 1]?.id ?? profile.id,
                          )
                        }
                      >
                        {t('profiles.moveLater', { name: profile.name })}
                      </Button>
                      <Checkbox
                        label={t('profiles.enabled')}
                        checked={profile.enabled}
                        disabled={locked || !writeAllowed}
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        onChange={(enabled) => void updateProfile(profile, { enabled })}
                      />
                      <Button
                        size="sm"
                        disabled={locked || !writeAllowed}
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        onClick={() => startEdit(profile)}
                      >
                        {t('profiles.edit')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={
                          locked ||
                          !writeAllowed ||
                          (!mockTestEndpointAvailable && profile.protocol !== 'hypervisor-api')
                        }
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        title={
                          !locked &&
                          writeAllowed &&
                          !mockTestEndpointAvailable &&
                          profile.protocol !== 'hypervisor-api'
                            ? t('profiles.testDisabled')
                            : undefined
                        }
                        onClick={() => {
                          setTestTarget(profile)
                          setTestResult(null)
                        }}
                      >
                        {t('profiles.tests')}
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        disabled={locked || !writeAllowed}
                        disabledReason={!locked && !writeAllowed ? t('permissionWrite') : undefined}
                        onClick={() => setDeleteTarget(profile)}
                      >
                        {t('profiles.delete')}
                      </Button>
                    </div>
                    <div className={styles.profileDetails}>
                      <span>
                        {t('profiles.scope')}
                        {t('labelSeparator')}
                        {profile.scope_summary || t('profiles.scopeAll')}
                      </span>
                      <span>
                        {t('profiles.lastSuccess')}
                        {t('labelSeparator')}
                        {dateLabel(profile.last_success_at, t('lastRevealNever'))}
                      </span>
                      <span>
                        {t('profiles.successCount')}
                        {t('labelSeparator')}
                        {profile.success_count}
                      </span>
                      <span>
                        {t('profiles.pinnedNodes')}
                        {t('labelSeparator')}
                        {profile.pinned_nodes.length}
                      </span>
                      <span
                        className={
                          profile.failing
                            ? `${styles.badge} ${styles.badgeBad}`
                            : profile.enabled
                              ? `${styles.badge} ${styles.badgeGood}`
                              : styles.badge
                        }
                      >
                        {profile.failing
                          ? t('profiles.failing')
                          : profile.enabled
                            ? t('profiles.enabled')
                            : t('profiles.disabled')}
                      </span>
                    </div>
                  </div>
                ))}
              </section>
            ))}
        </div>
      )}

      <ProfileFormDialog
        key={selected?.id ?? 'new-profile'}
        open={formOpen}
        profile={selected}
        locked={locked}
        canWrite={writeAllowed}
        onClose={() => setFormOpen(false)}
        onSaved={() => void refresh()}
      />
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t('profiles.deleteTitle', { name: deleteTarget?.name ?? '' })}
        text={t('profiles.deleteBody')}
        typedConfirmation={deleteTarget?.name}
        confirmLabel={t('profiles.deleteConfirm')}
        danger
        onConfirm={() => void removeProfile()}
        onClose={() => setDeleteTarget(undefined)}
      />
      <ProfileTestDialog
        profile={testTarget}
        open={Boolean(testTarget)}
        result={testResult}
        enabled={mockTestEndpointAvailable}
        onClose={() => setTestTarget(undefined)}
        onRun={runTest}
      />
    </article>
  )
}

function PageHeading() {
  const { t } = useTranslation('vault')
  return (
    <div className={styles.headingRow}>
      <div className={styles.headingCopy}>
        <h1>{t('profilesTitle')}</h1>
        <p>{t('profilesSubtitle')}</p>
      </div>
    </div>
  )
}

function ProfileFormDialog({
  open,
  profile,
  locked,
  canWrite,
  onClose,
  onSaved,
}: {
  open: boolean
  profile?: CredentialProfile
  locked: boolean
  canWrite: boolean
  onClose: () => void
  onSaved: () => void
}) {
  if (!open) return null
  return (
    <ProfileFormOpen
      profile={profile}
      locked={locked}
      canWrite={canWrite}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function ProfileFormOpen({
  profile,
  locked,
  canWrite,
  onClose,
  onSaved,
}: Omit<Parameters<typeof ProfileFormDialog>[0], 'open'>) {
  const { t } = useTranslation('vault')
  const [protocol, setProtocol] = useState(profile?.protocol ?? 'snmp-v3')
  const [name, setName] = useState(profile?.name ?? '')
  const [username, setUsername] = useState(profile?.username ?? '')
  const [secret, setSecret] = useState('')
  const [authSecret, setAuthSecret] = useState('')
  const [privacySecret, setPrivacySecret] = useState('')
  const [authMethod, setAuthMethod] = useState<'password' | 'key'>(
    profile?.auth_protocol === 'Key' ? 'key' : 'password',
  )
  const [authProtocol, setAuthProtocol] = useState(
    profile?.protocol === 'snmp-v3' ? profile.auth_protocol : 'SHA-256',
  )
  const [privacyProtocol, setPrivacyProtocol] = useState(
    profile?.protocol === 'snmp-v3' ? profile.privacy_protocol : 'AES-128',
  )
  const [subnets, setSubnets] = useState(profile?.scope.subnets.join('\n') ?? '')
  const [zones, setZones] = useState(profile?.scope.zones.join('\n') ?? '')
  const [tags, setTags] = useState(profile?.scope.tags.join('\n') ?? '')
  const [enabled, setEnabled] = useState(profile?.enabled ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isPublicCommunity = protocol === 'snmp-v2c' && secret.trim().toLowerCase() === 'public'

  function closeForm() {
    setSecret('')
    setAuthSecret('')
    setPrivacySecret('')
    onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim()) {
      setError(t('profileForm.nameRequired'))
      return
    }
    const missingSecret =
      protocol === 'snmp-v3' ? !authSecret.trim() || !privacySecret.trim() : !secret.trim()
    if (!profile && missingSecret) {
      setError(t('profileForm.secretRequired'))
      return
    }
    setError('')
    setBusy(true)
    const input: ProfileInput = {
      name: name.trim(),
      protocol,
      username: username.trim(),
      auth_protocol:
        protocol === 'snmp-v3'
          ? authProtocol
          : protocol === 'ssh' && authMethod === 'key'
            ? 'Key'
            : 'Password',
      privacy_protocol: protocol === 'snmp-v3' ? privacyProtocol : '—',
      scope: {
        subnets: subnets
          .split('\n')
          .map((value) => value.trim())
          .filter(Boolean),
        zones: zones
          .split('\n')
          .map((value) => value.trim())
          .filter(Boolean),
        tags: tags
          .split('\n')
          .map((value) => value.trim())
          .filter(Boolean),
      },
      enabled,
      // One secret is stored per profile; SNMP v3 packs both passphrases into one JSON document.
      secret:
        protocol !== 'snmp-v3'
          ? secret || undefined
          : authSecret || privacySecret
            ? JSON.stringify({
                auth_protocol: authProtocol,
                auth_secret: authSecret,
                privacy_protocol: privacyProtocol,
                privacy_secret: privacySecret,
              })
            : undefined,
    }
    try {
      if (profile) await patchProfile(profile, input)
      else await createProfile(input)
      pushToast('ok', t('profiles.saveSuccess'))
      setSecret('')
      onSaved()
      onClose()
    } catch (caught) {
      if (isVaultLockedError(caught)) setError(t('vaultMissingKey'))
      else if (caught instanceof ApiError && caught.status === 422)
        setError(t('profileForm.secretRequired'))
      else setError(t('profileForm.saveError'))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      title={profile ? t('profileForm.editTitle') : t('profileForm.addTitle')}
      onClose={closeForm}
      size="lg"
      footer={
        <>
          <Button onClick={closeForm}>{t('cancel')}</Button>
          <Button
            type="submit"
            form="profile-form"
            variant="primary"
            loading={busy}
            disabled={locked || !canWrite}
          >
            {t('profileForm.save')}
          </Button>
        </>
      }
    >
      <form id="profile-form" onSubmit={submit} autoComplete="off" noValidate>
        {error ? (
          <div className={styles.formError} role="alert">
            {error}
          </div>
        ) : null}
        <div className={styles.formGrid}>
          <Field label={t('profileForm.protocol')}>
            <Select
              value={protocol}
              options={protocols.map((value) => ({ value, label: t(kindNameKeys[value]) }))}
              onChange={(event) => setProtocol(event.target.value)}
              disabled={Boolean(profile) || locked || busy}
            />
          </Field>
          <Field label={t('profileForm.name')}>
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              disabled={locked || busy}
            />
          </Field>
          <Field label={t('profileForm.username')}>
            <Input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              disabled={locked || busy}
            />
          </Field>
          {protocol === 'snmp-v3' ? (
            <>
              <Field label={t('profileForm.authProtocol')}>
                <Select
                  value={authProtocol}
                  options={['SHA-256', 'SHA-1', 'MD5'].map((value) => ({
                    value,
                    label: value,
                  }))}
                  onChange={(event) => setAuthProtocol(event.target.value)}
                  disabled={locked || busy}
                />
              </Field>
              <Field label={t('profileForm.privacyProtocol')}>
                <Select
                  value={privacyProtocol}
                  options={['AES-128', 'AES-256', 'DES'].map((value) => ({
                    value,
                    label: value,
                  }))}
                  onChange={(event) => setPrivacyProtocol(event.target.value)}
                  disabled={locked || busy}
                />
              </Field>
              <Field
                label={t('profileForm.authSecret')}
                hint={profile ? t('profileForm.secretKeepHint') : undefined}
              >
                <Input
                  type="password"
                  value={authSecret}
                  onChange={(event) => setAuthSecret(event.target.value)}
                  autoComplete="new-password"
                  disabled={locked || busy}
                />
              </Field>
              <Field
                label={t('profileForm.privacySecret')}
                hint={profile ? t('profileForm.secretKeepHint') : undefined}
              >
                <Input
                  type="password"
                  value={privacySecret}
                  onChange={(event) => setPrivacySecret(event.target.value)}
                  autoComplete="new-password"
                  disabled={locked || busy}
                />
              </Field>
            </>
          ) : protocol === 'ssh' ? (
            <>
              <Field label={t('profileForm.authMethod')}>
                <Select
                  value={authMethod}
                  options={[
                    { value: 'password', label: t('profileForm.passwordMethod') },
                    { value: 'key', label: t('profileForm.keyMethod') },
                  ]}
                  onChange={(event) => setAuthMethod(event.target.value as 'password' | 'key')}
                  disabled={locked || busy}
                />
              </Field>
              <Field
                label={t(authMethod === 'key' ? 'profileForm.privateKey' : 'profileForm.password')}
                hint={profile ? t('profileForm.secretKeepHint') : undefined}
              >
                {authMethod === 'key' ? (
                  <Textarea
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    autoComplete="off"
                    disabled={locked || busy}
                  />
                ) : (
                  <Input
                    type="password"
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    autoComplete="new-password"
                    disabled={locked || busy}
                  />
                )}
              </Field>
            </>
          ) : (
            <Field
              label={t(
                protocol === 'snmp-v2c' || protocol === 'snmp-v1'
                  ? 'profileForm.community'
                  : 'profileForm.password',
              )}
              hint={profile ? t('profileForm.secretKeepHint') : undefined}
            >
              <Input
                type="password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                autoComplete="new-password"
                disabled={locked || busy}
              />
            </Field>
          )}
          <div className={styles.formWide}>
            <Field label={t('profileForm.scopeSubnets')} hint={t('profileForm.scopeSubnetsHint')}>
              <Textarea
                value={subnets}
                onChange={(event) => setSubnets(event.target.value)}
                autoComplete="off"
                disabled={locked || busy}
              />
            </Field>
          </div>
          <Field label={t('profileForm.scopeZones')}>
            <Textarea
              value={zones}
              onChange={(event) => setZones(event.target.value)}
              autoComplete="off"
              disabled={locked || busy}
            />
          </Field>
          <Field label={t('profileForm.scopeTags')}>
            <Textarea
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              autoComplete="off"
              disabled={locked || busy}
            />
          </Field>
        </div>
        {isPublicCommunity ? <p className={styles.callout}>{t('profiles.publicWarning')}</p> : null}
        <Checkbox
          label={t('profileForm.enabled')}
          checked={enabled}
          onChange={setEnabled}
          disabled={locked || busy}
        />
      </form>
    </Dialog>
  )
}

function ProfileTestDialog({
  profile,
  open,
  result,
  enabled,
  onClose,
  onRun,
}: {
  profile?: CredentialProfile
  open: boolean
  result: { passed: boolean; text: string; duration: number } | null
  enabled: boolean
  onClose: () => void
  onRun: (event: FormEvent<HTMLFormElement>, address: string) => void
}) {
  const { t } = useTranslation('vault')
  const [address, setAddress] = useState('')
  if (!open || !profile) return null
  const hypervisor = profile.protocol === 'hypervisor-api'
  return (
    <Dialog
      open
      title={t('profiles.tests')}
      onClose={() => {
        setAddress('')
        onClose()
      }}
      size="sm"
      footer={
        <>
          <Button onClick={onClose}>{t('cancel')}</Button>
          {!hypervisor ? (
            <Button
              type="submit"
              form="profile-test-form"
              variant="primary"
              disabled={!enabled || !address.trim()}
            >
              {t('profiles.testRun')}
            </Button>
          ) : null}
        </>
      }
    >
      {hypervisor ? (
        <p className={styles.subtle}>{t('profiles.hypervisorTest')}</p>
      ) : enabled ? (
        <form
          id="profile-test-form"
          onSubmit={(event) => {
            onRun(event, address.trim())
          }}
        >
          <Field label={t('profiles.testInput')}>
            <Input
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              autoComplete="off"
            />
          </Field>
          {result ? (
            <p className={result.passed ? styles.badgeGood : styles.badgeBad} role="status">
              {result.passed
                ? `${t('profiles.testPassed', { duration: result.duration })}${t('separator')}${result.text}`
                : t('profiles.testFailed', { reason: result.text })}
            </p>
          ) : null}
        </form>
      ) : (
        <p className={styles.subtle}>{t('profiles.testDisabled')}</p>
      )}
    </Dialog>
  )
}
