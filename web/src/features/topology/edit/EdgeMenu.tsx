import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { TopoLink } from '../api'
import type { LinkAction } from '../panel/SidePanel'
import styles from '../topology.module.css'

type Item = { action: LinkAction; label: string; hint?: string; disabled: boolean }

export function EdgeMenu({
  link,
  x,
  y,
  canEdit,
  onAction,
  onClose,
}: {
  link: TopoLink
  x: number
  y: number
  canEdit: boolean
  onAction: (link: TopoLink, action: LinkAction) => void
  onClose: () => void
}) {
  const { t } = useTranslation('topology')
  const ref = useRef<HTMLDivElement>(null)
  const permission = canEdit ? undefined : t('menu.needsPermission')
  const items: Item[] = [
    ...(link.confirmed
      ? []
      : [
          {
            action: 'confirm' as const,
            label: t('action.confirm'),
            hint: permission,
            disabled: !canEdit,
          },
        ]),
    {
      action: link.locked ? 'unlock' : 'lock',
      label: link.locked ? t('action.unlock') : t('action.lock'),
      hint: permission,
      disabled: !canEdit,
    },
    {
      action: link.hidden ? 'unhide' : 'hide',
      label: link.hidden ? t('action.unhide') : t('action.hide'),
      hint: permission,
      disabled: !canEdit,
    },
    {
      action: 'delete',
      label: t('action.delete'),
      hint: link.kind === 'manual' ? permission : t('menu.inferredCannotDelete'),
      disabled: !canEdit || link.kind !== 'manual',
    },
  ]

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('button')?.focus()
    const away = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [onClose])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])]
    const index = buttons.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      buttons[(index + 1) % buttons.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus()
    }
  }

  return (
    // The wrapper only forwards arrow keys to its menu items; each item is a real button.
    <div // NOSONAR
      ref={ref}
      role="menu"
      aria-label={t('menu.label')}
      className={styles.menu}
      style={{
        left: Math.min(x, window.innerWidth - 260),
        top: Math.min(y, window.innerHeight - 200),
      }}
      onKeyDown={onKeyDown}
    >
      {items.map((item) => (
        <button
          key={item.action}
          type="button"
          role="menuitem"
          aria-disabled={item.disabled || undefined}
          title={item.disabled ? item.hint : undefined}
          className={styles.menuItem}
          onClick={() => {
            if (item.disabled) return
            onAction(link, item.action)
            onClose()
          }}
        >
          <span>{item.label}</span>
          {item.disabled && item.hint ? <span className={styles.menuHint}>{item.hint}</span> : null}
        </button>
      ))}
    </div>
  )
}
