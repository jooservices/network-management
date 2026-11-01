import type { Ref, TextareaHTMLAttributes } from 'react'
import { cn } from '@/ui/cn'
import styles from './controls.module.css'
import { ReasonWrap, useFieldBindings } from './field'

type TextareaProps = {
  invalid?: boolean
  disabledReason?: string
  describedBy?: string
  ref?: Ref<HTMLTextAreaElement>
} & Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'disabled'> & { disabled?: boolean }

export function Textarea({
  invalid,
  disabled = false,
  disabledReason,
  className,
  describedBy,
  ref,
  ...rest
}: TextareaProps) {
  const field = useFieldBindings({ invalid, describedBy })
  return (
    <ReasonWrap reason={disabledReason}>
      <textarea
        {...rest}
        {...field}
        ref={ref}
        disabled={disabled || Boolean(disabledReason)}
        className={cn(styles.control, styles.area, className)}
      />
    </ReasonWrap>
  )
}
