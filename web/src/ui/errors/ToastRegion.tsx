import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { dismissToast, subscribeToasts, type ToastRecord } from './toast'

export function ToastRegion() {
  const { t } = useTranslation('errors')
  const [items, setItems] = useState<readonly ToastRecord[]>([])

  useEffect(() => subscribeToasts(setItems), [])

  if (items.length === 0) {
    return null
  }

  return (
    <div className="toasts" aria-live="polite">
      {items.map((item) => (
        <div
          key={item.id}
          className={`toast ${item.kind}`}
          role={item.kind === 'bad' ? 'alert' : 'status'}
        >
          <span className="tmsg">{item.text}</span>
          <button
            type="button"
            className="btn"
            aria-label={t('dismiss')}
            onClick={() => dismissToast(item.id)}
          >
            {t('dismiss')}
          </button>
        </div>
      ))}
    </div>
  )
}
