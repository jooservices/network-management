import { looksLikeEmail } from '@/features/auth/email'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { Icon } from '@/app/icons'
import { pushToast } from '@/ui/errors/toast'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { CopyButton } from '@/ui/form/CopyButton'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { ThemeSwitch } from '@/ui/theme/ThemeSwitch'
import { PasswordStrength } from '@/features/shared/PasswordStrength'
import { RecoveryCodes } from '@/features/shared/RecoveryCodes'
import { TotpQr } from '@/features/shared/TotpQr'
import styles from './setup.module.css'

type SetupBegin = { pending_id: string; secret?: string; otpauth_uri: string }
type SetupComplete = { recovery_codes: string[] }
type SetupForm = {
  setupToken: string
  organisation: string
  timeZone: string
  name: string
  email: string
  password: string
  confirmPassword: string
}

const initialForm: SetupForm = {
  setupToken: '',
  organisation: 'JOO Lab',
  timeZone: 'UTC',
  name: '',
  email: '',
  password: '',
  confirmPassword: '',
}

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

export function SetupPage() {
  const { t } = useTranslation('setup')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<SetupForm>(initialForm)
  const [pending, setPending] = useState<SetupBegin | null>(null)
  const [code, setCode] = useState('')
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null)
  const [savedCodes, setSavedCodes] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<{
    token?: string
    name?: string
    email?: string
    password?: string
    confirm?: string
    code?: string
  }>({})
  const [fatal, setFatal] = useState<string | null>(null)
  const [failedAction, setFailedAction] = useState<'begin' | 'complete' | null>(null)

  const begin = useMutation({
    mutationFn: () =>
      api.request<SetupBegin>('/api/v1/setup/begin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setup_token: form.setupToken.trim(),
          organization_name: form.organisation.trim(),
          time_zone: form.timeZone,
          owner: {
            display_name: form.name.trim(),
            email: form.email.trim(),
            password: form.password,
          },
        }),
      }),
    onSuccess: (result) => {
      setPending(result)
      setCode('')
      setFieldError({})
      setBanner(null)
      setFatal(null)
      setFailedAction(null)
      setStep(3)
    },
    onError: (error) => handleSetupError(error, 'begin'),
  })

  const complete = useMutation({
    mutationFn: () =>
      api.request<SetupComplete>('/api/v1/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pending_id: pending?.pending_id, code: code.trim() }),
      }),
    onSuccess: (result) => {
      setRecoveryCodes(result.recovery_codes)
      setSavedCodes(false)
      setFieldError({})
      setFatal(null)
      setFailedAction(null)
      setStep(4)
    },
    onError: (error) => handleSetupError(error, 'complete'),
  })

  function handleSetupError(error: unknown, action: 'begin' | 'complete') {
    setFatal(null)
    setFailedAction(null)
    if (error instanceof ApiError && error.status === 401 && error.code === 'setup_token_invalid') {
      setFieldError((current) => ({ ...current, token: t('tokenInvalid') }))
      setStep(0)
      return
    }
    if (error instanceof ApiError && error.status === 409 && error.code === 'setup_completed') {
      setBanner(t('setupCompleted'))
      return
    }
    if (
      error instanceof ApiError &&
      (error.code === 'password_weak' || (error.status === 422 && action === 'begin'))
    ) {
      setFieldError((current) => ({ ...current, password: t('passwordWeak') }))
      setStep(2)
      return
    }
    if (
      error instanceof ApiError &&
      error.status === 410 &&
      error.code === 'setup_pending_expired'
    ) {
      setBanner(t('setupExpired'))
      setPending(null)
      setStep(2)
      return
    }
    if (error instanceof ApiError && error.status === 422 && error.code === 'totp_invalid') {
      setFieldError((current) => ({ ...current, code: t('totpInvalid') }))
      return
    }
    setFatal(
      error instanceof ApiError && error.status >= 500 ? t('serverError') : t('networkError'),
    )
    setFailedAction(action)
  }

  function update<K extends keyof SetupForm>(key: K, value: SetupForm[K]) {
    setForm((current) => ({ ...current, [key]: value }))
    setFieldError((current) => ({
      ...current,
      [key === 'setupToken' ? 'token' : key === 'confirmPassword' ? 'confirm' : key]: undefined,
    }))
    setFatal(null)
    setBanner(null)
  }

  function submitToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form.setupToken.trim()) {
      setFieldError({ token: t('tokenInvalid') })
      return
    }
    setFieldError({})
    setStep(1)
  }

  function submitOrganisation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!form.organisation.trim()) {
      setFieldError({ name: t('organisationNameRequired') })
      return
    }
    setStep(2)
    setFieldError({})
  }

  function submitOwner(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const errors: typeof fieldError = {}
    if (!form.name.trim()) errors.name = t('nameRequired')
    if (!looksLikeEmail(form.email)) errors.email = t('emailInvalid')
    if (form.password.length < 12) errors.password = t('passwordWeak')
    if (form.password !== form.confirmPassword) errors.confirm = t('passwordMismatch')
    if (Object.keys(errors).length > 0) {
      setFieldError(errors)
      return
    }
    setFieldError({})
    begin.mutate()
  }

  function submitCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!/^\d{6}$/.test(code.trim())) {
      setFieldError({ code: t('totpInvalid') })
      return
    }
    setFieldError({})
    complete.mutate()
  }

  function finish() {
    pushToast('ok', t('success', { name: form.name.trim() }))
    void queryClient.setQueryData(['setup-status'], { setup_required: false })
    void navigate({ to: '/getting-started' })
  }

  const steps = [
    t('steps.token'),
    t('steps.organisation'),
    t('steps.owner'),
    t('steps.totp'),
    t('steps.recovery'),
    t('steps.finish'),
  ]
  const isBusy = begin.isPending || complete.isPending
  const retry = () => {
    setFatal(null)
    if (failedAction === 'begin') begin.mutate()
    if (failedAction === 'complete') complete.mutate()
  }

  return (
    <main className={styles.wrap}>
      <div className={styles.top}>
        <span className={styles.brand}>
          <span className={styles.brandIcon}>
            <Icon name="map" size={22} />
          </span>
          {t('brand')}
        </span>
        <ThemeSwitch />
      </div>
      <section className={styles.card} data-testid="setup" aria-label={t('stepsLabel')}>
        <ol className={styles.steps} aria-label={t('stepsLabel')}>
          {steps.map((label, index) => (
            <li
              key={label}
              className={`${styles.step} ${index === step ? styles.current : ''} ${index < step ? styles.done : ''}`}
              aria-current={index === step ? 'step' : undefined}
            >
              <span className={styles.number}>{index < step ? '✓' : index + 1}</span>
              <span>{label}</span>
              {index < steps.length - 1 ? (
                <span className={styles.separator} aria-hidden="true" />
              ) : null}
            </li>
          ))}
        </ol>
        {banner ? (
          <div
            className={`${styles.banner} ${banner === t('setupExpired') || banner === t('setupCompleted') ? styles.bannerError : ''}`}
            role="alert"
          >
            <span>{banner}</span>
            {banner === t('setupCompleted') ? (
              <Link to="/sign-in" className={styles.conflictLink}>
                {t('signIn')}
              </Link>
            ) : null}
          </div>
        ) : null}
        {fatal ? (
          <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
            <p>{fatal}</p>
            <Button onClick={retry} loading={isBusy}>
              {t('retry')}
            </Button>
          </div>
        ) : null}
        {step === 0 ? (
          <form onSubmit={submitToken} noValidate>
            <h1>{t('welcomeTitle')}</h1>
            <p className={styles.lead}>{t('welcomeLead')}</p>
            <Field label={t('token')} hint={t('tokenHint')} error={fieldError.token}>
              <Input
                value={form.setupToken}
                autoComplete="off"
                onChange={(event) => update('setupToken', event.target.value)}
              />
            </Field>
            <div className={styles.actions}>
              <span />
              <Button variant="primary" type="submit">
                {t('start')}
              </Button>
            </div>
          </form>
        ) : null}
        {step === 1 ? (
          <form onSubmit={submitOrganisation} noValidate>
            <h1>{t('organisationTitle')}</h1>
            <Field label={t('organisationName')} error={fieldError.name}>
              <Input
                value={form.organisation}
                autoComplete="organization"
                onChange={(event) => update('organisation', event.target.value)}
              />
            </Field>
            <Field label={t('timeZone')} hint={t('timeZoneHint')}>
              <Select
                options={timeZones.map((zone) => ({ value: zone, label: zone }))}
                value={form.timeZone}
                onChange={(event) => update('timeZone', event.target.value)}
              />
            </Field>
            <div className={styles.actions}>
              <Button onClick={() => setStep(0)}>{t('back')}</Button>
              <Button variant="primary" type="submit">
                {t('next')}
              </Button>
            </div>
          </form>
        ) : null}
        {step === 2 ? (
          <form onSubmit={submitOwner} noValidate>
            <h1>{t('ownerTitle')}</h1>
            <p className={styles.lead}>{t('ownerLead')}</p>
            <Field label={t('name')} error={fieldError.name}>
              <Input
                value={form.name}
                autoComplete="name"
                onChange={(event) => update('name', event.target.value)}
              />
            </Field>
            <Field label={t('email')} error={fieldError.email}>
              <Input
                type="email"
                value={form.email}
                autoComplete="email"
                onChange={(event) => update('email', event.target.value)}
              />
            </Field>
            <Field label={t('password')} hint={t('passwordHint')} error={fieldError.password}>
              <Input
                type="password"
                value={form.password}
                autoComplete="new-password"
                onChange={(event) => update('password', event.target.value)}
              />
            </Field>
            <PasswordStrength
              value={form.password}
              labels={t('strengthLabels', { returnObjects: true })}
              title={t('strength')}
            />
            <Field label={t('repeatPassword')} error={fieldError.confirm}>
              <Input
                type="password"
                value={form.confirmPassword}
                autoComplete="new-password"
                onChange={(event) => update('confirmPassword', event.target.value)}
              />
            </Field>
            <div className={styles.actions}>
              <Button onClick={() => setStep(1)}>{t('back')}</Button>
              <Button variant="primary" type="submit" loading={begin.isPending}>
                {t('next')}
              </Button>
            </div>
          </form>
        ) : null}
        {step === 3 && pending ? (
          <form onSubmit={submitCode} noValidate>
            <h1>{t('totpTitle')}</h1>
            <div className={styles.totp}>
              <TotpQr uri={pending.otpauth_uri} />
              <div>
                <p>{t('totpLead')}</p>
                <div className={styles.keyLine}>
                  <code className={styles.key}>
                    {groupedSecret(pending.secret ?? secretFromUri(pending.otpauth_uri))}
                  </code>
                  <CopyButton
                    value={(pending.secret ?? secretFromUri(pending.otpauth_uri)).replace(
                      /\s/g,
                      '',
                    )}
                    label={t('copyKey')}
                  />
                </div>
              </div>
            </div>
            <Field label={t('code')} hint={t('codeHint')} error={fieldError.code}>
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
                onClick={() => {
                  setStep(2)
                  setPending(null)
                }}
              >
                {t('back')}
              </Button>
              <Button variant="primary" type="submit" loading={complete.isPending}>
                {t('verify')}
              </Button>
            </div>
          </form>
        ) : null}
        {step === 4 && recoveryCodes ? (
          <div>
            <h1>{t('recoveryTitle')}</h1>
            <p className={styles.lead}>{t('recoveryLead')}</p>
            <RecoveryCodes codes={recoveryCodes} namespace="setup" />
            <Checkbox label={t('saved')} checked={savedCodes} onChange={setSavedCodes} />
            <div className={styles.actions}>
              <Button
                onClick={() => {
                  setStep(3)
                  setRecoveryCodes(null)
                  setPending(null)
                }}
              >
                {t('back')}
              </Button>
              <Button variant="primary" disabled={!savedCodes} onClick={finish}>
                {t('finishAction')}
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  )
}
