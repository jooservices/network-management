import type { InputHTMLAttributes, Ref } from 'react'
import { cn } from '@/ui/cn'
import styles from './controls.module.css'
import { ReasonWrap, useFieldBindings } from './field'

type InputProps = {
  invalid?: boolean
  disabledReason?: string
  ref?: Ref<HTMLInputElement>
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'disabled'> & { disabled?: boolean }

export function Input({
  invalid,
  disabled = false,
  disabledReason,
  className,
  describedBy,
  ref,
  ...rest
}: InputProps & { describedBy?: string }) {
  const field = useFieldBindings({ invalid, describedBy })
  const control = (
    <input
      {...rest}
      {...field}
      ref={ref}
      disabled={disabled || Boolean(disabledReason)}
      className={cn(styles.control, className)}
    />
  )
  return <ReasonWrap reason={disabledReason}>{control}</ReasonWrap>
}
