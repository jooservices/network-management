import styles from './controls.module.css'
import { ReasonWrap } from './field'

export type RadioOption = {
  value: string
  label: string
  hint?: string
}

export function RadioGroup({
  name,
  label,
  value,
  options,
  onChange,
  disabled = false,
  disabledReason,
}: {
  name: string
  label: string
  value: string
  options: readonly RadioOption[]
  onChange: (value: string) => void
  disabled?: boolean
  disabledReason?: string
}) {
  const blocked = disabled || Boolean(disabledReason)
  return (
    <ReasonWrap reason={disabledReason}>
      <fieldset className={styles.group} disabled={blocked}>
        <legend className={styles.legend}>{label}</legend>
        {options.map((option) => (
          <label key={option.value} className={styles.radio}>
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => {
                if (!blocked) {
                  onChange(option.value)
                }
              }}
            />
            <span>
              {option.label}
              {option.hint ? <small>{option.hint}</small> : null}
            </span>
          </label>
        ))}
      </fieldset>
    </ReasonWrap>
  )
}
