import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/ui/cn'
import styles from './controls.module.css'
import { ReasonWrap } from './field'

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'

type ButtonProps = {
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  loading?: boolean
  disabledReason?: string
  children: ReactNode
  ref?: Ref<HTMLButtonElement>
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'disabled' | 'children'> & {
    disabled?: boolean
  }

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  disabled = false,
  disabledReason,
  type = 'button',
  className,
  children,
  onClick,
  ref,
  ...rest
}: ButtonProps) {
  const { t } = useTranslation('ui')
  const blocked = disabled || loading || Boolean(disabledReason)
  const button = (
    <button
      {...rest}
      ref={ref}
      type={type}
      className={cn(
        styles.btn,
        variant === 'primary' && styles.primary,
        variant === 'danger' && styles.danger,
        variant === 'ghost' && styles.ghost,
        size === 'sm' && styles.sm,
        className,
      )}
      disabled={blocked}
      aria-busy={loading || undefined}
      title={disabledReason ? undefined : rest.title}
      onClick={(event) => {
        if (blocked) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
    >
      {loading ? <span className={styles.spinner} /> : null}
      {children}
      {loading ? <span className="sr-only">{t('loading')}</span> : null}
    </button>
  )

  if (!disabledReason) {
    return button
  }

  return <ReasonWrap reason={disabledReason}>{button}</ReasonWrap>
}
