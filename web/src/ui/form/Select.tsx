import type { Ref, SelectHTMLAttributes } from 'react'
import { UiIcon } from '@/ui/icons'
import { cn } from '@/ui/cn'
import styles from './controls.module.css'
import { ReasonWrap, useFieldBindings } from './field'

export type SelectOption = {
  value: string
  label: string
}

type SelectProps = {
  options: readonly SelectOption[]
  invalid?: boolean
  disabledReason?: string
  describedBy?: string
  placeholder?: string
  ref?: Ref<HTMLSelectElement>
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, 'disabled' | 'children'> & {
    disabled?: boolean
  }

export function Select({
  options,
  invalid,
  disabled = false,
  disabledReason,
  className,
  describedBy,
  placeholder,
  ref,
  ...rest
}: SelectProps) {
  const field = useFieldBindings({ invalid, describedBy })
  return (
    <ReasonWrap reason={disabledReason}>
      <span className={styles.selectWrap}>
        <select
          {...rest}
          {...field}
          ref={ref}
          disabled={disabled || Boolean(disabledReason)}
          className={cn(styles.control, className)}
        >
          {placeholder ? (
            <option value="" disabled>
              {placeholder}
            </option>
          ) : null}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span className={styles.chevron}>
          <UiIcon name="down" size={14} />
        </span>
      </span>
    </ReasonWrap>
  )
}
