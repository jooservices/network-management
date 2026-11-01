import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './controls.module.css'
import { ReasonWrap, useFieldBindings } from './field'

export type ComboboxOption = {
  value: string
  label: string
}

export function Combobox({
  value,
  onChange,
  loadOptions,
  placeholder,
  selectedLabel,
  disabled = false,
  disabledReason,
  invalid,
}: {
  value: string | null
  onChange: (value: string | null, option: ComboboxOption | null) => void
  loadOptions: (query: string) => Promise<readonly ComboboxOption[]>
  placeholder?: string
  selectedLabel?: string
  disabled?: boolean
  disabledReason?: string
  invalid?: boolean
}) {
  const { t } = useTranslation('ui')
  const field = useFieldBindings({ invalid })
  const listId = useId()
  const request = useRef(0)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [label, setLabel] = useState(selectedLabel ?? '')
  const [trackedLabel, setTrackedLabel] = useState(selectedLabel)
  const [tracked, setTracked] = useState(value)
  const [options, setOptions] = useState<readonly ComboboxOption[]>([])
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const blocked = disabled || Boolean(disabledReason)

  if (selectedLabel !== trackedLabel) {
    setTrackedLabel(selectedLabel)
    setLabel(selectedLabel ?? '')
  }

  if (value !== tracked) {
    setTracked(value)
    if (!value) {
      setLabel('')
    }
  }

  function load(nextQuery: string) {
    const token = request.current + 1
    request.current = token
    setBusy(true)
    void Promise.resolve(loadOptions(nextQuery)).then(
      (next) => {
        if (request.current !== token) {
          return
        }
        setOptions(next)
        setActive(0)
        setBusy(false)
      },
      () => {
        if (request.current !== token) {
          return
        }
        setOptions([])
        setBusy(false)
      },
    )
  }

  function choose(option: ComboboxOption) {
    setLabel(option.label)
    setQuery('')
    setOpen(false)
    onChange(option.value, option)
  }

  function move(step: number) {
    if (options.length === 0) {
      return
    }
    setActive((current) => (current + step + options.length) % options.length)
  }

  const shown = open ? query : label
  const activeId = options[active] ? `${listId}-${active}` : undefined

  return (
    <ReasonWrap reason={disabledReason}>
      <div className={styles.combo}>
        <input
          {...field}
          className={styles.control}
          role="combobox"
          type="text"
          disabled={blocked}
          placeholder={placeholder}
          value={shown}
          autoComplete="off"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open ? activeId : undefined}
          aria-autocomplete="list"
          onFocus={() => {
            if (blocked) {
              return
            }
            setOpen(true)
            load(query)
          }}
          onChange={(event) => {
            const next = event.target.value
            setQuery(next)
            setOpen(true)
            if (value) {
              onChange(null, null)
            }
            load(next)
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              if (!open) {
                setOpen(true)
                load(query)
              }
              move(1)
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              move(-1)
            } else if (event.key === 'Home' && open) {
              event.preventDefault()
              setActive(0)
            } else if (event.key === 'End' && open) {
              event.preventDefault()
              setActive(Math.max(0, options.length - 1))
            } else if (event.key === 'Enter' && open) {
              event.preventDefault()
              const option = options[active]
              if (option) {
                choose(option)
              }
            } else if (event.key === 'Escape' && open) {
              event.preventDefault()
              event.stopPropagation()
              setOpen(false)
            }
          }}
          onBlur={() => {
            setOpen(false)
          }}
        />
        {open && !blocked ? (
          <ul className={styles.list} id={listId} role="listbox">
            {busy ? (
              <li role="presentation">
                <span
                  role="option"
                  aria-selected="false"
                  aria-disabled="true"
                  className={styles.emptyOpt}
                >
                  {t('loading')}
                </span>
              </li>
            ) : null}
            {!busy && options.length === 0 ? (
              <li role="presentation">
                <span
                  role="option"
                  aria-selected="false"
                  aria-disabled="true"
                  className={styles.emptyOpt}
                >
                  {t('noMatches')}
                </span>
              </li>
            ) : null}
            {options.map((option, index) => (
              <li key={option.value} role="presentation">
                <button
                  type="button"
                  role="option"
                  id={`${listId}-${index}`}
                  className={
                    index === active ? `${styles.option} ${styles.optionOn}` : styles.option
                  }
                  aria-selected={option.value === value}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                >
                  {option.label}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </ReasonWrap>
  )
}
