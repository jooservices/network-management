import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

export function OfflineBanner() {
  const { t } = useTranslation('errors')
  const [offline, setOffline] = useState(() =>
    typeof navigator === 'undefined' ? false : navigator.onLine === false,
  )

  useEffect(() => {
    const markOnline = () => setOffline(false)
    const markOffline = () => setOffline(true)
    window.addEventListener('online', markOnline)
    window.addEventListener('offline', markOffline)
    return () => {
      window.removeEventListener('online', markOnline)
      window.removeEventListener('offline', markOffline)
    }
  }, [])

  if (!offline) {
    return null
  }

  return (
    <div className="offline-banner" role="status">
      {t('offline')}
    </div>
  )
}
