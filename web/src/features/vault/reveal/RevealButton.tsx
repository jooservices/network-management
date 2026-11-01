import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Dialog } from '@/ui/overlay/Dialog'
import { VaultLockedBanner } from '@/ui/state/VaultLockedBanner'
import { UiIcon } from '@/ui/icons'
import { pushToast } from '@/ui/errors/toast'
import {
  errorCode,
  fetchRevealReasons,
  isVaultLockedError,
  rateLimitMinutes,
  revealCredential,
  vaultKeys,
} from '../api'
import styles from '../vault.module.css'

export type RevealButtonProps = {
  credentialId: string
  field: string
  mode: 'show' | 'copy'
  label?: string
  disabled?: boolean
  locked?: boolean
  disabledHint?: string
  onVaultLocked?: () => void
}

export function RevealButton({
  credentialId,
  field,
  mode,
  label,
  disabled = false,
  locked = false,
  disabledHint,
  onVaultLocked,
}: RevealButtonProps) {
  const { t } = useTranslation('vault')
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [authenticatorCode, setAuthenticatorCode] = useState('')
  // The server wants a fresh authenticator code for every reveal, so the field is always there.
  const [stepUp, setStepUp] = useState(true)
  const [error, setError] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [secondsLeft, setSecondsLeft] = useState(30)
  const [showValue, setShowValue] = useState(false)
  const [clipboardCopied, setClipboardCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const expiresAt = useRef<number | null>(null)
  const clipboardTimer = useRef<number | undefined>(undefined)
  const reasons = useQuery({
    queryKey: vaultKeys.revealReasons,
    queryFn: fetchRevealReasons,
    enabled: open && secret === null,
    staleTime: 5 * 60_000,
  })

  const blockedReason = locked
    ? undefined
    : disabled
      ? (disabledHint ?? t('permissionReveal'))
      : undefined

  const reasonProblem = error !== '' && error === t('reveal.reasonRequired')

  function clearSecret() {
    setSecret(null)
    setShowValue(false)
    setClipboardCopied(false)
    expiresAt.current = null
  }

  function close() {
    clearSecret()
    setOpen(false)
    setReason('')
    setAuthenticatorCode('')
    setStepUp(true)
    setError('')
    setBusy(false)
  }

  async function copySecret(value: string, seconds: number) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable')
      await navigator.clipboard.writeText(value)
      setClipboardCopied(true)
      pushToast('ok', t('reveal.copied', { count: seconds }))
      if (clipboardTimer.current !== undefined) window.clearTimeout(clipboardTimer.current)
      clipboardTimer.current = window.setTimeout(() => {
        void navigator.clipboard.writeText('').catch(() => undefined)
        clipboardTimer.current = undefined
        setClipboardCopied(false)
      }, seconds * 1000)
    } catch {
      setClipboardCopied(false)
      pushToast('warning', t('reveal.copyBlocked'))
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (reason.trim().length < 5) {
      setError(t('reveal.reasonRequired'))
      return
    }
    if (stepUp && !/^\d{6}$/.test(authenticatorCode)) {
      setError(t('totpHint'))
      return
    }
    setBusy(true)
    try {
      const result = await revealCredential(
        credentialId,
        field,
        reason.trim(),
        stepUp ? authenticatorCode : undefined,
      )
      const seconds = Math.max(1, result.hide_after_seconds ?? 30)
      setSecret(result.secret)
      setSecondsLeft(seconds)
      setShowValue(false)
      expiresAt.current = Date.now() + seconds * 1000
      setAuthenticatorCode('')
      setBusy(false)
      if (mode === 'copy') await copySecret(result.secret, seconds)
    } catch (caught) {
      setBusy(false)
      if (isVaultLockedError(caught)) {
        onVaultLocked?.()
        setError(t('vaultMissingKey'))
        return
      }
      const code = errorCode(caught)
      if (caught instanceof ApiError && caught.status === 403 && code === 'step_up_required') {
        setStepUp(true)
        setError(t('reveal.stepUp'))
      } else if (caught instanceof ApiError && caught.status === 403 && code === 'totp_required') {
        setError(t('totpRequired'))
      } else if (caught instanceof ApiError && caught.status === 403 && code === 'forbidden') {
        setError(t('reveal.forbidden'))
      } else if (
        caught instanceof ApiError &&
        caught.status === 422 &&
        code === 'reason_required'
      ) {
        setError(t('reveal.reasonRequired'))
      } else if (caught instanceof ApiError && caught.status === 422 && code === 'totp_invalid') {
        setError(t('totpInvalid'))
      } else if (caught instanceof ApiError && caught.status === 429) {
        setError(t('reveal.rateLimited', { minutes: rateLimitMinutes(caught) }))
      } else {
        setError(t('reveal.genericError'))
      }
    }
  }

  useEffect(() => {
    if (secret === null || expiresAt.current === null) return
    const interval = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((expiresAt.current! - Date.now()) / 1000))
      setSecondsLeft(remaining)
      if (remaining === 0) {
        clearSecret()
        setOpen(false)
        pushToast('info', t('reveal.hidden'))
      }
    }, 250)
    return () => window.clearInterval(interval)
    // The deadline is set once for each successful reveal; the callback reads its ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [secret])

  return (
    <>
      <Button
        size="sm"
        disabled={locked || disabled}
        disabledReason={blockedReason}
        aria-label={label ?? t('credentialActions.reveal')}
        onClick={() => setOpen(true)}
      >
        <UiIcon name={mode === 'copy' ? 'copy' : 'eye'} size={14} />
        {label ?? t('credentialActions.reveal')}
      </Button>
      <Dialog
        open={open}
        title={t('reveal.title')}
        onClose={close}
        size="sm"
        footer={
          secret === null ? (
            <>
              <Button onClick={close}>{t('cancel')}</Button>
              <Button
                type="submit"
                form={`reveal-form-${credentialId}`}
                variant="primary"
                loading={busy}
              >
                {t('reveal.confirm')}
              </Button>
            </>
          ) : (
            <Button onClick={close}>{t('close')}</Button>
          )
        }
      >
        {locked ? <VaultLockedBanner /> : null}
        {secret === null ? (
          <form id={`reveal-form-${credentialId}`} onSubmit={submit} autoComplete="off" noValidate>
            <Field
              label={t('reveal.reason')}
              hint={t('reveal.reasonHint')}
              error={reasonProblem ? error : undefined}
            >
              <Input
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder={t('reveal.reasonPlaceholder')}
                autoComplete="off"
                minLength={5}
                disabled={locked || busy}
              />
            </Field>
            {reasons.data && reasons.data.length > 0 ? (
              <div className={styles.reasonChips} aria-label={t('reveal.reasonHint')}>
                {reasons.data.map((recent) => (
                  <button
                    type="button"
                    className={styles.chip}
                    aria-pressed={reason === recent}
                    key={recent}
                    onClick={() => setReason(recent)}
                    disabled={busy}
                  >
                    {recent}
                  </button>
                ))}
              </div>
            ) : null}
            {stepUp ? (
              <Field label={t('reveal.authenticator')} hint={t('reveal.authenticatorHint')}>
                <Input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={authenticatorCode}
                  onChange={(event) => setAuthenticatorCode(event.target.value.replace(/\D/g, ''))}
                  autoComplete="one-time-code"
                  disabled={busy}
                />
              </Field>
            ) : null}
            {error && !reasonProblem ? (
              <div className={styles.formError} role="alert">
                {error}
                {error === t('totpRequired') ? (
                  <span>
                    {' '}
                    <Link to="/account">{t('totpAccountLink')}</Link>
                  </span>
                ) : null}
              </div>
            ) : null}
          </form>
        ) : (
          <div className={styles.revealed}>
            <div className={styles.secretRow}>
              <input
                type={showValue ? 'text' : 'password'}
                className={styles.secretValue}
                value={secret}
                readOnly
                autoComplete="off"
                data-testid={`revealed-${credentialId}`}
                aria-hidden="true"
                tabIndex={-1}
              />
              <Button type="button" onClick={() => setShowValue((value) => !value)}>
                {showValue ? t('reveal.hide') : t('reveal.show')}
              </Button>
            </div>
            <div className={styles.secretControls}>
              <Button type="button" onClick={() => void copySecret(secret, secondsLeft)}>
                <UiIcon name="copy" size={15} />
                {t('reveal.copy')}
              </Button>
              <span aria-live="polite">
                {clipboardCopied
                  ? t('reveal.copyCountdown', { count: secondsLeft })
                  : secondsLeft === 1
                    ? t('reveal.countdownOne', { count: secondsLeft })
                    : t('reveal.countdown', { count: secondsLeft })}
              </span>
            </div>
          </div>
        )}
      </Dialog>
    </>
  )
}
