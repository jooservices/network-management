import type { ReactNode } from 'react'
import styles from './controls.module.css'
import { ReasonWrap } from './field'

export function Switch({
  label,
  checked,
  onChange,
  disabled = false,
  disabledReason,
  name,
}: {
  label: ReactNode
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  disabledReason?: string
  name?: string
}) {
  const blocked = disabled || Boolean(disabledReason)
  return (
    <ReasonWrap reason={disabledReason}>
      <label className={styles.switchRow}>
        <input
          className={styles.switchInput}
          type="checkbox"
          role="switch"
          name={name}
          checked={checked}
          disabled={blocked}
          onChange={(event) => {
            if (!blocked) {
              onChange(event.target.checked)
            }
          }}
        />
        <span>{label}</span>
      </label>
    </ReasonWrap>
  )
}
