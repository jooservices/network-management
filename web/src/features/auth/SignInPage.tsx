import { looksLikeEmail } from './email'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { Icon } from '@/app/icons'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Dialog } from '@/ui/overlay/Dialog'
import { ThemeSwitch } from '@/ui/theme/ThemeSwitch'
import styles from './auth.module.css'

type LoginResponse = { totp_required?: boolean; login_challenge?: string }

function returnPath(value: string | undefined): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) {
    return '/'
  }
  try {
    const resolved = new URL(value, window.location.origin)
    return resolved.origin === window.location.origin
      ? `${resolved.pathname}${resolved.search}${resolved.hash}`
      : '/'
  } catch {
    return '/'
  }
}

export function SignInPage() {
  const { t } = useTranslation('auth')
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { next } = useSearch({ from: '/sign-in' })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [challenge, setChallenge] = useState<string | null>(null)
  const [recovery, setRecovery] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [forgotOpen, setForgotOpen] = useState(false)
  const codeRef = useRef<HTMLInputElement>(null)

  const mutation = useMutation({
    mutationFn: async () => {
      if (challenge) {
        return api.request<LoginResponse>('/api/v1/auth/login/totp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            recovery
              ? { login_challenge: challenge, recovery_code: code.trim() }
              : { login_challenge: challenge, totp_code: code.trim() },
          ),
        })
      }
      return api.request<LoginResponse>('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password }),
      })
    },
    onSuccess: async (result) => {
      if (!challenge && result.totp_required) {
        setChallenge(result.login_challenge ?? 'pending')
        setError(null)
        setCode('')
        return
      }
      await queryClient.invalidateQueries({ queryKey: ['me'] })
      await navigate({ to: returnPath(next) as '/' })
    },
    onError: (cause) => {
      if (cause instanceof ApiError && cause.status === 429) {
        const retry = Number.parseInt(cause.retryAfter ?? '0', 10)
        setError(t('rateLimit', { seconds: Number.isFinite(retry) && retry >= 0 ? retry : 0 }))
        return
      }
      if (cause instanceof ApiError && cause.status === 401) {
        setError(t('invalidCredentials'))
        return
      }
      setError(
        cause instanceof ApiError && cause.status >= 500 ? t('serverError') : t('networkError'),
      )
    },
  })

  useEffect(() => {
    if (challenge) {
      codeRef.current?.focus()
    }
  }, [challenge, recovery])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError(null)
    if (!challenge) {
      if (!email.trim()) {
        setError(t('emailRequired'))
        return
      }
      if (!looksLikeEmail(email)) {
        setError(t('emailInvalid'))
        return
      }
      if (!password) {
        setError(t('passwordRequired'))
        return
      }
    } else if (!code.trim()) {
      setError(t('codeRequired'))
      return
    }
    mutation.mutate()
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
      <section className={styles.card} aria-labelledby="sign-in-title">
        <h1 id="sign-in-title">{t('title')}</h1>
        <p className={styles.lead}>{t('subtitle')}</p>
        {error && !challenge ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <form onSubmit={submit} noValidate>
          {challenge ? (
            <>
              <p className={styles.challengeEmail}>
                <span>{email}</span>
                <button
                  type="button"
                  className={styles.link}
                  onClick={() => {
                    setChallenge(null)
                    setCode('')
                    setError(null)
                  }}
                >
                  {t('backToPassword')}
                </button>
              </p>
              <Field
                label={recovery ? t('recoveryCode') : t('authenticatorCode')}
                hint={recovery ? t('recoveryHint') : t('codeHint')}
              >
                <Input
                  ref={codeRef}
                  className={styles.codeInput}
                  value={code}
                  autoComplete="one-time-code"
                  inputMode={recovery ? 'text' : 'numeric'}
                  maxLength={recovery ? 16 : 6}
                  onChange={(event) =>
                    setCode(
                      recovery
                        ? event.target.value
                        : event.target.value.replace(/\D/g, '').slice(0, 6),
                    )
                  }
                  onPaste={(event) => {
                    if (recovery) return
                    event.preventDefault()
                    setCode(event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6))
                  }}
                />
              </Field>
            </>
          ) : (
            <>
              <Field label={t('email')}>
                <Input
                  type="email"
                  value={email}
                  autoComplete="username"
                  autoFocus
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <Field label={t('password')}>
                <div className={styles.passwordWrap}>
                  <Input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    autoComplete="current-password"
                    onChange={(event) => setPassword(event.target.value)}
                  />
                  <Button
                    type="button"
                    size="sm"
                    className={styles.passwordToggle}
                    variant="ghost"
                    onClick={() => setShowPassword((visible) => !visible)}
                  >
                    {showPassword ? t('hidePassword') : t('showPassword')}
                  </Button>
                </div>
              </Field>
            </>
          )}
          {error && challenge ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <Button
            className={styles.submit}
            variant="primary"
            type="submit"
            loading={mutation.isPending}
          >
            {t('signIn')}
          </Button>
        </form>
        {challenge ? (
          <div className={styles.links}>
            <button
              type="button"
              className={styles.link}
              onClick={() => {
                setRecovery((value) => !value)
                setCode('')
                setError(null)
              }}
            >
              {recovery ? t('useAuthenticator') : t('useRecovery')}
            </button>
          </div>
        ) : (
          <div className={styles.links}>
            <button type="button" className={styles.link} onClick={() => setForgotOpen(true)}>
              {t('forgotPassword')}
            </button>
          </div>
        )}
      </section>
      <Dialog
        open={forgotOpen}
        title={t('forgotPassword')}
        onClose={() => setForgotOpen(false)}
        footer={
          <Button variant="primary" onClick={() => setForgotOpen(false)}>
            {t('continue')}
          </Button>
        }
      >
        <p className={styles.modalCopy}>{t('forgotPasswordHelp')}</p>
      </Dialog>
    </main>
  )
}
