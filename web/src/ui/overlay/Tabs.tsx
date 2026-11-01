import { useId, type ReactNode } from 'react'
import { cn } from '@/ui/cn'
import styles from './overlay.module.css'

export type TabItem = {
  id: string
  label: string
  count?: number
}

export function Tabs({
  label,
  tabs,
  value,
  onChange,
  children,
}: {
  label: string
  tabs: readonly TabItem[]
  value: string
  onChange: (id: string) => void
  children: ReactNode
}) {
  const base = useId()
  const active = tabs.some((tab) => tab.id === value) ? value : (tabs[0]?.id ?? value)

  function selectIndex(index: number) {
    const tab = tabs[(index + tabs.length) % tabs.length]
    if (!tab) {
      return
    }
    onChange(tab.id)
    document.getElementById(`${base}-${tab.id}`)?.focus()
  }

  return (
    <div>
      <div className={styles.tabs} role="tablist" aria-label={label}>
        {tabs.map((tab, index) => {
          const selected = tab.id === active
          return (
            <button
              key={tab.id}
              type="button"
              className={cn(styles.tab, selected && styles.tabOn)}
              role="tab"
              id={`${base}-${tab.id}`}
              aria-selected={selected}
              aria-controls={`${base}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(tab.id)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight') {
                  event.preventDefault()
                  selectIndex(index + 1)
                } else if (event.key === 'ArrowLeft') {
                  event.preventDefault()
                  selectIndex(index - 1)
                } else if (event.key === 'Home') {
                  event.preventDefault()
                  selectIndex(0)
                } else if (event.key === 'End') {
                  event.preventDefault()
                  selectIndex(tabs.length - 1)
                }
              }}
            >
              {tab.label}
              {tab.count != null ? <span className={styles.count}>{tab.count}</span> : null}
            </button>
          )
        })}
      </div>
      <div
        role="tabpanel"
        className={styles.panel}
        id={`${base}-panel-${active}`}
        aria-labelledby={`${base}-${active}`}
      >
        {children}
      </div>
    </div>
  )
}
