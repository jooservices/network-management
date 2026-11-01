import type { ReactNode } from 'react'
import styles from './controls.module.css'
import { ReasonWrap } from './field'

export function Checkbox({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
  disabledReason,
  name,
}: {
  label: ReactNode
  hint?: string
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  disabledReason?: string
  name?: string
}) {
  const blocked = disabled || Boolean(disabledReason)
  return (
    <ReasonWrap reason={disabledReason}>
      <label className={styles.check}>
        <input
          type="checkbox"
          name={name}
          checked={checked}
          disabled={blocked}
          onChange={(event) => {
            if (!blocked) {
              onChange(event.target.checked)
            }
          }}
        />
        <span>
          {label}
          {hint ? <small>{hint}</small> : null}
        </span>
      </label>
    </ReasonWrap>
  )
}
