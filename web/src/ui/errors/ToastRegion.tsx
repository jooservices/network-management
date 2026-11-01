import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { UiIcon, type UiIconName } from '@/ui/icons'
import { dismissToast, subscribeToasts, toastTone, type ToastRecord } from './toast'

const iconFor = {
  ok: 'check',
  info: 'info',
  warn: 'alert',
  bad: 'alert',
} as const satisfies Record<string, UiIconName>

export function ToastRegion() {
  const { t } = useTranslation('errors')
  const [items, setItems] = useState<readonly ToastRecord[]>([])

  useEffect(() => subscribeToasts(setItems), [])

  if (items.length === 0) {
    return null
  }

  return (
    <div className="toasts" aria-live="polite">
      {items.map((item) => {
        const tone = toastTone(item.kind)
        return (
          <div key={item.id} className={`toast ${tone}`} role={tone === 'bad' ? 'alert' : 'status'}>
            <UiIcon name={iconFor[tone]} size={18} />
            <span className="tmsg">{item.text}</span>
            <Button size="sm" variant="ghost" onClick={() => dismissToast(item.id)}>
              {t('dismiss')}
            </Button>
          </div>
        )
      })}
    </div>
  )
}
