import { useMutation } from '@tanstack/react-query'
import { Link, useSearch } from '@tanstack/react-router'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { Icon } from '@/app/icons'
import { fieldMessages } from '@/features/shared/fieldErrors'
import { PasswordStrength } from '@/features/shared/PasswordStrength'
import authStyles from '@/features/auth/auth.module.css'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { ThemeSwitch } from '@/ui/theme/ThemeSwitch'
import { acceptInvite } from './api'

export function AcceptInvitePage() {
  const { t } = useTranslation('users')
  const { token } = useSearch({ from: '/accept-invite' })
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [mismatch, setMismatch] = useState(false)

  const mutation = useMutation({
    mutationFn: () => acceptInvite({ invite_token: token ?? '', password }),
  })
  const known = t('errors', { returnObjects: true }) as Record<string, string>
  const server = fieldMessages(mutation.error, known)
  const gone = mutation.error instanceof ApiError && mutation.error.status === 404
  const labels = [
    '',
    t('accept.strength.1'),
    t('accept.strength.2'),
    t('accept.strength.3'),
    t('accept.strength.4'),
  ]

  function submit(event: FormEvent) {
    event.preventDefault()
    if (password !== confirm) {
      setMismatch(true)
      return
    }
    setMismatch(false)
    mutation.mutate()
  }

  let content
  if (!token) {
    content = (
      <>
        <h1>{t('accept.missingTitle')}</h1>
        <p role="alert" className={authStyles.lead}>
          {t('accept.expired')}
        </p>
      </>
    )
  } else if (mutation.isSuccess) {
    content = (
      <>
        <h1>{t('accept.doneTitle')}</h1>
        <p className={authStyles.lead}>{t('accept.doneText')}</p>
        <Link to="/sign-in" className="btn primary">
          {t('accept.signIn')}
        </Link>
      </>
    )
  } else if (gone) {
    content = (
      <>
        <h1>{t('accept.missingTitle')}</h1>
        <p role="alert" className={authStyles.lead}>
          {t('accept.expired')}
        </p>
      </>
    )
  } else {
    content = (
      <form onSubmit={submit} noValidate>
        <h1>{t('accept.title')}</h1>
        <p className={authStyles.lead}>{t('accept.lead')}</p>
        <Field label={t('accept.password')} hint={t('accept.passwordHint')} error={server.password}>
          <Input
            type="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <PasswordStrength value={password} labels={labels} title={t('accept.strengthTitle')} />
        <Field label={t('accept.confirm')} error={mismatch ? t('accept.mismatch') : undefined}>
          <Input
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
        </Field>
        <Button variant="primary" type="submit" loading={mutation.isPending}>
          {t('accept.submit')}
        </Button>
      </form>
    )
  }

  return (
    <main className={authStyles.wrap}>
      <div className={authStyles.top}>
        <span className={authStyles.brand}>
          <span className={authStyles.brandIcon}>
            <Icon name="map" size={22} />
          </span>
          {t('accept.brand')}
        </span>
        <ThemeSwitch />
      </div>
      <section className={authStyles.card}>{content}</section>
    </main>
  )
}
