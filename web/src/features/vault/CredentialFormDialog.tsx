import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { Textarea } from '@/ui/form/Textarea'
import { Dialog } from '@/ui/overlay/Dialog'
import { UiIcon } from '@/ui/icons'
import { pushToast } from '@/ui/errors/toast'
import {
  kindNameKeys,
  type CredentialInput,
  type CredentialKind,
  type CredentialMetadata,
} from './api'
import styles from './vault.module.css'

type FormMode = 'add' | 'edit' | 'rotate'

type Props = {
  open: boolean
  mode: FormMode
  nodeId: string
  credential?: CredentialMetadata
  locked?: boolean
  canWrite: boolean
  onClose: () => void
  onSaved: () => void
}

const kindValues: CredentialKind[] = ['ssh', 'web', 'snmp-v3', 'snmp-v2c', 'api']

function passwordOfTwenty(): string {
  const classes = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ',
    'abcdefghijkmnopqrstuvwxyz',
    '23456789',
    '!@#$%&*?-_',
  ]
  const all = classes.join('')
  const random = new Uint32Array(20)
  globalThis.crypto.getRandomValues(random)
  const characters = classes.map((items, index) => items[random[index]! % items.length]!)
  for (let index = 4; index < 20; index += 1) {
    characters.push(all[random[index]! % all.length]!)
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const target = random[index]! % (index + 1)
    ;[characters[index], characters[target]] = [characters[target]!, characters[index]!]
  }
  return characters.join('')
}

function errorText(
  error: unknown,
  fallback: string,
  labelTaken: string,
  secretError: string,
): string {
  if (error instanceof ApiError) {
    if (error.code === 'credential_label_taken') return labelTaken
    if (error.status === 422) return secretError
  }
  return fallback
}

export function CredentialFormDialog({
  open,
  mode,
  nodeId,
  credential,
  locked = false,
  canWrite,
  onClose,
  onSaved,
}: Props) {
  if (!open) return null
  return (
    <CredentialFormOpen
      mode={mode}
      nodeId={nodeId}
      credential={credential}
      locked={locked}
      canWrite={canWrite}
      onClose={onClose}
      onSaved={onSaved}
    />
  )
}

function CredentialFormOpen({
  mode,
  nodeId,
  credential,
  locked,
  canWrite,
  onClose,
  onSaved,
}: Omit<Props, 'open'>) {
  const { t } = useTranslation(['vault', 'ui'])
  const [kind, setKind] = useState<CredentialKind>(credential?.kind ?? 'ssh')
  const [label, setLabel] = useState(credential?.label ?? '')
  const [username, setUsername] = useState(credential?.username ?? '')
  const [authMethod, setAuthMethod] = useState<'password' | 'key'>('password')
  const [secret, setSecret] = useState('')
  const [authSecret, setAuthSecret] = useState('')
  const [privacySecret, setPrivacySecret] = useState('')
  const [authProtocol, setAuthProtocol] = useState('SHA-256')
  const [privacyProtocol, setPrivacyProtocol] = useState('AES-128')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const title =
    mode === 'rotate'
      ? t('formTitleRotate')
      : mode === 'edit'
        ? t('formTitleEdit')
        : t('formTitleAdd')

  function closeForm() {
    setSecret('')
    setAuthSecret('')
    setPrivacySecret('')
    onClose()
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    if (!label.trim()) {
      setError(t('form.requiredLabel'))
      return
    }
    if (kind === 'ssh' && !username.trim()) {
      setError(t('form.usernameRequired'))
      return
    }
    const snmpV3 = kind === 'snmp-v3'
    const hasSecret = snmpV3
      ? Boolean(authSecret.trim() || privacySecret.trim())
      : Boolean(secret.trim())
    if (mode !== 'edit' && !hasSecret) {
      setError(t('form.requiredSecret'))
      return
    }
    const typed = snmpV3 ? [authSecret, privacySecret] : [secret]
    if (kind !== 'snmp-v2c' && typed.some((value) => value && value.trim().length < 8)) {
      setError(t('form.shortSecret'))
      return
    }
    // One secret is stored per credential; SNMP v3 keeps both passphrases and the protocols together in one JSON document.
    const packed = snmpV3
      ? hasSecret
        ? JSON.stringify({
            auth_protocol: authProtocol,
            auth_secret: authSecret,
            privacy_protocol: privacyProtocol,
            privacy_secret: privacySecret,
          })
        : ''
      : secret

    const payload: CredentialInput = {
      label: label.trim(),
      kind,
      username: username.trim(),
      secret: packed,
    }

    setBusy(true)
    try {
      if (mode === 'rotate' && credential) {
        await api.request(`/api/v1/credentials/${encodeURIComponent(credential.id)}/rotate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ secret: packed }),
        })
        pushToast('ok', t('rotateSuccess'))
      } else if (mode === 'edit' && credential) {
        await api.request(`/api/v1/credentials/${encodeURIComponent(credential.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: payload.label, username: payload.username }),
        })
        if (packed) {
          await api.request(`/api/v1/credentials/${encodeURIComponent(credential.id)}/rotate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ secret: packed }),
          })
        }
        pushToast('ok', t('saveSuccess'))
      } else {
        await api.request(`/api/v1/nodes/${encodeURIComponent(nodeId)}/credentials`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        pushToast('ok', t('saveSuccess'))
      }
      setSecret('')
      setAuthSecret('')
      setPrivacySecret('')
      onSaved()
      onClose()
    } catch (caught) {
      setError(errorText(caught, t('errors.save'), t('form.labelTaken'), t('form.shortSecret')))
      setBusy(false)
    }
  }

  async function readKeyFile(file: File | undefined) {
    if (!file) return
    try {
      setSecret(await file.text())
      setError('')
    } catch {
      setError(t('form.badFile'))
    }
  }

  const kindOptions = kindValues.map((value) => ({
    value,
    label: t(kindNameKeys[value]),
  }))

  return (
    <Dialog
      open
      title={title}
      onClose={closeForm}
      size="lg"
      footer={
        <>
          <Button onClick={closeForm}>{t('cancel')}</Button>
          <Button
            type="submit"
            form="credential-form"
            variant="primary"
            loading={busy}
            disabled={locked || !canWrite}
            disabledReason={locked ? undefined : !canWrite ? t('permissionWrite') : undefined}
          >
            {mode === 'add' ? t('store') : t('save')}
          </Button>
        </>
      }
    >
      <form id="credential-form" onSubmit={submit} autoComplete="off" noValidate>
        {error ? (
          <div className={styles.formError} role="alert">
            {error}
          </div>
        ) : null}
        <div className={styles.formGrid}>
          <Field label={t('form.kind')}>
            <Select
              value={kind}
              options={kindOptions}
              onChange={(event) => setKind(event.target.value as CredentialKind)}
              disabled={mode === 'edit' || locked || busy}
            />
          </Field>
          <Field label={t('form.label')} hint={t('form.labelHint')}>
            <Input
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              autoComplete="off"
              required
              disabled={locked || busy}
            />
          </Field>
          <Field label={t('form.username')}>
            <Input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              disabled={locked || busy}
            />
          </Field>

          {kind === 'ssh' ? (
            <Field label={t('form.authMethod')}>
              <Select
                value={authMethod}
                options={[
                  { value: 'password', label: t('form.passwordMethod') },
                  { value: 'key', label: t('form.keyMethod') },
                ]}
                onChange={(event) => setAuthMethod(event.target.value as 'password' | 'key')}
                disabled={locked || busy}
              />
            </Field>
          ) : null}

          {kind === 'snmp-v3' ? (
            <>
              <Field label={t('form.authProtocol')}>
                <Select
                  value={authProtocol}
                  options={['SHA-256', 'SHA-1', 'MD5'].map((value) => ({ value, label: value }))}
                  onChange={(event) => setAuthProtocol(event.target.value)}
                  disabled={locked || busy}
                />
              </Field>
              <Field label={t('form.privacyProtocol')}>
                <Select
                  value={privacyProtocol}
                  options={['AES-128', 'AES-256', 'DES'].map((value) => ({ value, label: value }))}
                  onChange={(event) => setPrivacyProtocol(event.target.value)}
                  disabled={locked || busy}
                />
              </Field>
              <Field label={t('form.authSecret')}>
                <Input
                  type="password"
                  value={authSecret}
                  onChange={(event) => setAuthSecret(event.target.value)}
                  autoComplete="new-password"
                  disabled={locked || busy}
                />
                {mode === 'edit' ? (
                  <span className={styles.subtle}>{t('form.secretKeepHint')}</span>
                ) : null}
              </Field>
              <Field label={t('form.privacySecret')}>
                <Input
                  type="password"
                  value={privacySecret}
                  onChange={(event) => setPrivacySecret(event.target.value)}
                  autoComplete="new-password"
                  disabled={locked || busy}
                />
                {mode === 'edit' ? (
                  <span className={styles.subtle}>{t('form.secretKeepHint')}</span>
                ) : null}
              </Field>
            </>
          ) : null}

          {kind === 'ssh' && authMethod === 'key' ? (
            <div className={styles.formWide}>
              <Field label={t('form.privateKey')} hint={t('form.privateKeyHint')}>
                <Textarea
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  autoComplete="off"
                  disabled={locked || busy}
                />
                {mode === 'edit' ? (
                  <span className={styles.subtle}>{t('form.secretKeepHint')}</span>
                ) : null}
              </Field>
              <label className={styles.fileControl}>
                <span>{t('form.chooseKey')}</span>
                <input
                  type="file"
                  accept=".pem,.key,text/plain"
                  onChange={(event) => void readKeyFile(event.target.files?.[0])}
                  disabled={locked || busy}
                  aria-label={t('form.chooseKey')}
                />
              </label>
            </div>
          ) : null}

          {kind !== 'snmp-v3' && !(kind === 'ssh' && authMethod === 'key') ? (
            <Field
              label={
                kind === 'api'
                  ? t('form.apiKey')
                  : kind === 'snmp-v2c'
                    ? t('form.community')
                    : t('form.password')
              }
            >
              <Input
                type="password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                autoComplete="new-password"
                disabled={locked || busy}
              />
              {mode === 'edit' ? (
                <span className={styles.subtle}>{t('form.secretKeepHint')}</span>
              ) : null}
            </Field>
          ) : null}

          {mode !== 'edit' ? (
            <div className={styles.inline}>
              <Button
                type="button"
                onClick={() => setSecret(passwordOfTwenty())}
                disabled={locked || busy}
              >
                <UiIcon name="refresh" size={15} />
                {t('form.generate')}
              </Button>
              <span className={styles.subtle} aria-live="polite">
                {secret.length === 20 ? t('form.generated') : null}
              </span>
            </div>
          ) : null}
          <div className={styles.formWide}>
            <p className={styles.subtle}>{t('form.closeAndClear')}</p>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
