import { createContext, useContext, useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './controls.module.css'

export type FieldBindings = {
  id: string
  describedBy?: string
  invalid: boolean
}

const FieldContext = createContext<FieldBindings | null>(null)

export function joinIds(...ids: Array<string | undefined>): string | undefined {
  const value = ids.filter(Boolean).join(' ')
  return value.length > 0 ? value : undefined
}

export function useFieldBindings(explicit?: {
  id?: string
  describedBy?: string
  invalid?: boolean
}): {
  id?: string
  'aria-describedby'?: string
  'aria-invalid'?: true
} {
  const field = useContext(FieldContext)
  const invalid = explicit?.invalid ?? field?.invalid ?? false
  const describedBy = joinIds(explicit?.describedBy, field?.describedBy)
  return {
    id: explicit?.id ?? field?.id,
    'aria-describedby': describedBy,
    'aria-invalid': invalid ? true : undefined,
  }
}

export function Field({
  label,
  hint,
  error,
  optional = false,
  children,
}: {
  label: ReactNode
  hint?: string
  error?: string
  optional?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('ui')
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const bindings: FieldBindings = {
    id,
    describedBy: joinIds(hintId, errorId),
    invalid: Boolean(error),
  }

  return (
    <div className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={id}>
        {label}
        {optional ? <span className={styles.opt}>{t('optional')}</span> : null}
      </label>
      <FieldContext.Provider value={bindings}>{children}</FieldContext.Provider>
      {hint ? (
        <div id={hintId} className={styles.hint}>
          {hint}
        </div>
      ) : null}
      {error ? (
        <div id={errorId} className={styles.err} role="alert">
          {error}
        </div>
      ) : null}
    </div>
  )
}

export function ReasonWrap({ reason, children }: { reason?: string; children: ReactNode }) {
  const { t } = useTranslation('ui')
  const id = useId()
  if (!reason) {
    return children
  }
  const hint = t('requiresPermission', { name: reason })
  return (
    <span
      className={styles.reasonWrap}
      // A disabled control cannot take focus, so its wrapper does, to let keyboard users read why it is disabled. NOSONAR
      tabIndex={0} // NOSONAR
      aria-describedby={id}
      title={hint}
    >
      {children}
      <span id={id} role="tooltip" className={styles.reasonTip}>
        {hint}
      </span>
    </span>
  )
}
