import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import type { Me } from '@/api/me'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { CopyButton } from '@/ui/form/CopyButton'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { useTheme } from '@/ui/theme/ThemeProvider'
import { useSession } from '@/app/session'
import { PasswordStrength } from '@/features/shared/PasswordStrength'
import { RecoveryCodes } from '@/features/shared/RecoveryCodes'
import { TotpQr } from '@/features/shared/TotpQr'
import styles from './account.module.css'

type Session = {
  id: string
  user_agent: string
  ip: string
  created_at: string
  last_seen_at: string
  current: boolean
}
type SessionsResponse = { items: Session[] }
type TotpBegin = { totp_secret?: string; otpauth_uri: string }
type RecoveryCodesResponse = { recovery_codes: string[] }
type PreferenceState = { theme: string; timeZone: string }

const timeZones = [
  'UTC',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'Asia/Ho_Chi_Minh',
  'Asia/Bangkok',
  'Asia/Tokyo',
]

function groupedSecret(value: string): string {
  return (
    value
      .replace(/\s/g, '')
      .match(/.{1,4}/g)
      ?.join(' ') ?? value
  )
}

function secretFromUri(uri: string): string {
  try {
    return new URL(uri).searchParams.get('secret') ?? ''
  } catch {
    return ''
  }
}

function formatDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

export function AccountPage() {
  const { t } = useTranslation('account')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const session = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => api.request<SessionsResponse>('/api/v1/auth/sessions'),
  })
  const me = useSession().me
  const [revoke, setRevoke] = useState<Session | null>(null)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordError, setPasswordError] = useState<{
    current?: string
    next?: string
    confirm?: string
    general?: string
  }>({})
  const [recoveryCode, setRecoveryCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [codesSaved, setCodesSaved] = useState(false)
  const [preferences, setPreferences] = useState<PreferenceState>({
    theme: me?.preferences.theme ?? 'system',
    timeZone: me?.preferences.time_zone ?? '',
  })
  const { choose } = useTheme()

  const signOut = useMutation({
    mutationFn: () => api.request<void>('/api/v1/auth/logout', { method: 'POST' }),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: ['me'] })
      await navigate({ to: '/sign-in' })
    },
  })

  const revokeMutation = useMutation({
    mutationFn: (id: string) =>
      api.request<void>(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setRevoke(null)
      await queryClient.invalidateQueries({ queryKey: ['auth-sessions'] })
      pushToast('ok', t('sessionRevoked'))
    },
  })

  const passwordMutation = useMutation({
    mutationFn: () =>
      api.request<void>('/api/v1/me/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
      }),
    onSuccess: () => {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordError({})
      pushToast('ok', t('passwordChanged'))
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'current_password_invalid') {
        setPasswordError({ current: t('currentPasswordInvalid') })
      } else if (error instanceof ApiError && error.code === 'password_weak') {
        setPasswordError({ next: t('passwordWeak') })
      } else {
        setPasswordError({
          general:
            error instanceof ApiError && error.status >= 500 ? t('serverError') : t('networkError'),
        })
      }
    },
  })

  const recoveryMutation = useMutation({
    mutationFn: () =>
      api.request<RecoveryCodesResponse>('/api/v1/me/recovery-codes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totp_code: recoveryCode.trim() }),
      }),
    onSuccess: (result) => {
      setRecoveryCodes(result.recovery_codes)
      setCodesSaved(false)
      setRecoveryCode('')
      pushToast('ok', t('codesGenerated'))
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'totp_invalid') {
        pushToast('bad', t('totpInvalid'))
      } else {
        pushToast(
          'bad',
          error instanceof ApiError && error.status >= 500 ? t('serverError') : t('networkError'),
        )
      }
    },
  })

  const preferenceMutation = useMutation({
    mutationFn: () =>
      api.request<Me['preferences']>('/api/v1/me/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: preferences.theme, time_zone: preferences.timeZone || null }),
      }),
    onSuccess: async (value) => {
      queryClient.setQueryData<Me>(['me'], (current) =>
        current ? { ...current, preferences: value } : current,
      )
      if (value.theme === 'system' || value.theme === 'light' || value.theme === 'dark')
        choose(value.theme)
      await queryClient.invalidateQueries({ queryKey: ['me'] })
      pushToast('ok', t('preferencesSaved'))
    },
    onError: (error) =>
      pushToast(
        'bad',
        error instanceof ApiError && error.status >= 500 ? t('serverError') : t('networkError'),
      ),
  })

  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (passwordMutation.isPending) return
    const errors: typeof passwordError = {}
    if (!currentPassword) errors.current = t('currentPasswordInvalid')
    if (newPassword.length < 12) errors.next = t('passwordWeak')
    if (newPassword !== confirmPassword) errors.confirm = t('passwordMismatch')
    if (Object.keys(errors).length > 0) {
      setPasswordError(errors)
      return
    }
    setPasswordError({})
    passwordMutation.mutate()
  }

  function generateRecoveryCodes(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (recoveryMutation.isPending) return
    if (!/^\d{6}$/.test(recoveryCode.trim())) {
      pushToast('bad', t('totpInvalid'))
      return
    }
    recoveryMutation.mutate()
  }

  if (!me) {
    return <LoadingSkeleton rows={7} />
  }

  const sessions = session.data?.items ?? []
  const theme = ['system', 'light', 'dark'].includes(preferences.theme)
    ? preferences.theme
    : 'system'
  const timezoneOptions = [
    { value: '', label: t('timeZoneDefault') },
    ...timeZones.map((zone) => ({ value: zone, label: zone })),
  ]

  return (
    <Dialog
      open
      size="lg"
      title={t('title')}
      onClose={() => void navigate({ to: '/' })}
      footer={
        <>
          <Button onClick={() => void navigate({ to: '/' })}>{t('close')}</Button>
          <Button variant="danger" loading={signOut.isPending} onClick={() => signOut.mutate()}>
            {t('signOut')}
          </Button>
        </>
      }
    >
      <article className={styles.page}>
        <div className={styles.profile}>
          <div>
            <div className={styles.profileName}>{me.display_name}</div>
            <div className={styles.muted}>
              {t('profileSummary', { email: me.email, role: me.role })}
            </div>
          </div>
        </div>
        <div className={styles.columns}>
          <section className={styles.section} aria-labelledby="account-password-title">
            <h2 id="account-password-title">{t('passwordTitle')}</h2>
            {passwordError.general ? (
              <p className={styles.error} role="alert">
                {passwordError.general}
              </p>
            ) : null}
            <form onSubmit={changePassword} noValidate>
              <Field label={t('currentPassword')} error={passwordError.current}>
                <Input
                  type="password"
                  value={currentPassword}
                  autoComplete="current-password"
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </Field>
              <Field
                label={t('newPassword')}
                hint={t('newPasswordHint')}
                error={passwordError.next}
              >
                <Input
                  type="password"
                  value={newPassword}
                  autoComplete="new-password"
                  onChange={(event) => setNewPassword(event.target.value)}
                />
              </Field>
              <PasswordStrength
                value={newPassword}
                labels={t('strengthLabels', { returnObjects: true })}
                title={t('strength')}
              />
              <Field label={t('repeatPassword')} error={passwordError.confirm}>
                <Input
                  type="password"
                  value={confirmPassword}
                  autoComplete="new-password"
                  onChange={(event) => setConfirmPassword(event.target.value)}
                />
              </Field>
              <div className={styles.actions}>
                <Button variant="primary" type="submit" loading={passwordMutation.isPending}>
                  {t('changePassword')}
                </Button>
              </div>
            </form>
          </section>
          <section className={styles.section} aria-labelledby="account-recovery-title">
            <h2 id="account-recovery-title">{t('recoveryTitle')}</h2>
            <p>{t('recoveryText')}</p>
            <form onSubmit={generateRecoveryCodes} noValidate>
              <Field label={t('totpCode')} hint={t('totpCodeHint')}>
                <Input
                  value={recoveryCode}
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) =>
                    setRecoveryCode(event.target.value.replace(/\D/g, '').slice(0, 6))
                  }
                />
              </Field>
              <div className={styles.actions}>
                <Button type="submit" loading={recoveryMutation.isPending}>
                  {t('generateCodes')}
                </Button>
              </div>
            </form>
            {recoveryCodes ? (
              <div>
                <RecoveryCodes codes={recoveryCodes} namespace="account" />
                <Checkbox label={t('codesSaved')} checked={codesSaved} onChange={setCodesSaved} />
              </div>
            ) : null}
          </section>
        </div>
        <TotpEnrollment me={me} />
        <section className={styles.section} aria-labelledby="account-preferences-title">
          <h2 id="account-preferences-title">{t('preferences')}</h2>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              preferenceMutation.mutate()
            }}
          >
            <div className={styles.formGrid}>
              <Field label={t('theme')}>
                <Select
                  options={[
                    { value: 'system', label: t('themeSystem') },
                    { value: 'light', label: t('themeLight') },
                    { value: 'dark', label: t('themeDark') },
                  ]}
                  value={theme}
                  onChange={(event) =>
                    setPreferences((current) => ({ ...current, theme: event.target.value }))
                  }
                />
              </Field>
              <Field label={t('timeZone')}>
                <Select
                  options={timezoneOptions}
                  value={preferences.timeZone}
                  onChange={(event) =>
                    setPreferences((current) => ({ ...current, timeZone: event.target.value }))
                  }
                />
              </Field>
            </div>
            <div className={styles.actions}>
              <Button variant="primary" type="submit" loading={preferenceMutation.isPending}>
                {t('savePreferences')}
              </Button>
            </div>
          </form>
        </section>
        <section className={styles.section} aria-labelledby="account-sessions-title">
          <h2 id="account-sessions-title">{t('sessions')}</h2>
          {session.isPending ? <LoadingSkeleton rows={4} /> : null}
          {session.isError ? (
            <ErrorState error={session.error} onRetry={() => void session.refetch()} />
          ) : null}
          {session.data ? (
            <div className={styles.tableScroll}>
              <table className={styles.table}>
                <caption className="sr-only">{t('sessionsCaption')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('device')}</th>
                    <th scope="col">{t('ip')}</th>
                    <th scope="col">{t('created')}</th>
                    <th scope="col">{t('lastSeen')}</th>
                    <th scope="col">
                      <span className="sr-only">{t('revoke')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((item) => (
                    <tr key={item.id}>
                      <td className={styles.device}>
                        {item.user_agent}
                        {item.current ? (
                          <span className={styles.currentBadge}>{t('thisSession')}</span>
                        ) : null}
                      </td>
                      <td>{item.ip}</td>
                      <td>{formatDate(item.created_at)}</td>
                      <td>{formatDate(item.last_seen_at)}</td>
                      <td>
                        {!item.current ? (
                          <Button size="sm" onClick={() => setRevoke(item)}>
                            {t('revoke')}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>
      </article>
      <ConfirmDialog
        open={revoke !== null}
        title={t('revokeTitle')}
        text={t('revokeText')}
        confirmLabel={t('revokeConfirm')}
        danger
        onClose={() => setRevoke(null)}
        onConfirm={() => {
          if (revoke && !revokeMutation.isPending) revokeMutation.mutate(revoke.id)
        }}
      />
    </Dialog>
  )
}

function TotpEnrollment({ me }: { me: Me }) {
  const { t } = useTranslation('account')
  const queryClient = useQueryClient()
  const [started, setStarted] = useState(false)
  const [totp, setTotp] = useState<TotpBegin | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const begin = useMutation({
    mutationFn: () => api.request<TotpBegin>('/api/v1/me/totp/begin', { method: 'POST' }),
    onSuccess: (result) => {
      setTotp(result)
      setError(null)
    },
    onError: (cause) =>
      setError(
        cause instanceof ApiError && cause.status >= 500 ? t('serverError') : t('networkError'),
      ),
  })
  const enable = useMutation({
    mutationFn: () =>
      api.request<RecoveryCodesResponse>('/api/v1/me/totp/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totp_code: code.trim() }),
      }),
    onSuccess: (result) => {
      setCodes(result.recovery_codes)
      setError(null)
      queryClient.setQueryData<Me>(['me'], (current) =>
        current ? { ...current, totp_enabled: true, totp_enrolment_required: false } : current,
      )
    },
    onError: (cause) =>
      setError(
        cause instanceof ApiError && cause.code === 'totp_invalid'
          ? t('totpInvalid')
          : cause instanceof ApiError && cause.status >= 500
            ? t('serverError')
            : t('networkError'),
      ),
  })

  function start() {
    setStarted(true)
    begin.mutate()
  }

  const secret = totp?.totp_secret ?? (totp ? secretFromUri(totp.otpauth_uri) : '')

  return (
    <section className={styles.section} aria-labelledby="account-totp-title">
      <h2 id="account-totp-title">{t('totpTitle')}</h2>
      <p>{me.totp_enabled ? t('totpEnabled') : t('totpDisabled')}</p>
      {!me.totp_enabled && !started ? <Button onClick={start}>{t('enrolTotp')}</Button> : null}
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : null}
      {started && begin.isPending ? <LoadingSkeleton rows={3} /> : null}
      {totp && !codes ? (
        <>
          <div className={styles.totp}>
            <TotpQr uri={totp.otpauth_uri} />
            <div>
              <p>{t('totpLead')}</p>
              <div className={styles.keyLine}>
                <code className={styles.key}>{groupedSecret(secret)}</code>
                <CopyButton value={secret.replace(/\s/g, '')} label={t('copyKey')} />
              </div>
            </div>
          </div>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              setError(null)
              enable.mutate()
            }}
          >
            <Field label={t('totpCode')} hint={t('totpCodeHint')}>
              <Input
                value={code}
                autoComplete="one-time-code"
                inputMode="numeric"
                maxLength={6}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </Field>
            <div className={styles.actions}>
              <Button
                variant="primary"
                type="submit"
                disabled={code.length !== 6}
                loading={enable.isPending}
              >
                {t('confirmTotp')}
              </Button>
            </div>
          </form>
        </>
      ) : null}
      {codes ? (
        <div>
          <RecoveryCodes codes={codes} namespace="account" />
          <Checkbox label={t('codesSaved')} checked={saved} onChange={setSaved} />
        </div>
      ) : null}
    </section>
  )
}

export function ForcedTotpPage() {
  const { t } = useTranslation('account')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { next } = useSearch({ from: '/account/enrol-totp' })
  const started = useRef(false)
  const [totp, setTotp] = useState<TotpBegin | null>(null)
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const begin = useMutation({
    mutationFn: () => api.request<TotpBegin>('/api/v1/me/totp/begin', { method: 'POST' }),
    onSuccess: setTotp,
    onError: () => setError(t('networkError')),
  })
  const enable = useMutation({
    mutationFn: () =>
      api.request<RecoveryCodesResponse>('/api/v1/me/totp/enable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ totp_code: code.trim() }),
      }),
    onSuccess: (result) => {
      setCodes(result.recovery_codes)
      queryClient.setQueryData<Me>(['me'], (current) =>
        current ? { ...current, totp_enabled: true, totp_enrolment_required: false } : current,
      )
      setError(null)
    },
    onError: (cause) =>
      setError(
        cause instanceof ApiError && cause.code === 'totp_invalid'
          ? t('totpInvalid')
          : t('networkError'),
      ),
  })

  useEffect(() => {
    if (!started.current) {
      started.current = true
      begin.mutate()
    }
  }, [begin])

  const secret = totp?.totp_secret ?? (totp ? secretFromUri(totp.otpauth_uri) : '')
  const target =
    next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/'

  return (
    <main className={styles.forcedPage}>
      <section className={styles.section}>
        <h1>{t('enrolRequiredTitle')}</h1>
        <p>{t('enrolRequiredLead')}</p>
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        {!totp ? (
          <>
            <LoadingSkeleton rows={3} />
            {begin.isError ? <Button onClick={() => begin.mutate()}>{t('retry')}</Button> : null}
          </>
        ) : null}
        {totp && !codes ? (
          <>
            <div className={styles.totp}>
              <TotpQr uri={totp.otpauth_uri} />
              <div>
                <p>{t('totpLead')}</p>
                <div className={styles.keyLine}>
                  <code className={styles.key}>{groupedSecret(secret)}</code>
                  <CopyButton value={secret.replace(/\s/g, '')} label={t('copyKey')} />
                </div>
              </div>
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault()
                setError(null)
                enable.mutate()
              }}
            >
              <Field label={t('totpCode')} hint={t('totpCodeHint')}>
                <Input
                  value={code}
                  autoFocus
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                />
              </Field>
              <div className={styles.actions}>
                <Button
                  variant="primary"
                  type="submit"
                  disabled={code.length !== 6}
                  loading={enable.isPending}
                >
                  {t('confirmTotp')}
                </Button>
              </div>
            </form>
          </>
        ) : null}
        {codes ? (
          <>
            <p>{t('forcedSuccess')}</p>
            <RecoveryCodes codes={codes} namespace="account" />
            <Checkbox label={t('codesSaved')} checked={saved} onChange={setSaved} />
            <div className={styles.actions}>
              <Button
                variant="primary"
                disabled={!saved}
                onClick={() => {
                  void queryClient.invalidateQueries({ queryKey: ['me'] })
                  void navigate({ to: target as '/' })
                }}
              >
                {t('continue')}
              </Button>
            </div>
          </>
        ) : null}
      </section>
    </main>
  )
}
