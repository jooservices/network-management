import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { UiIcon } from '@/ui/icons'
import { Button } from './Button'
import styles from './controls.module.css'

async function writeClipboard(value: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) {
      return false
    }
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    return false
  }
}

export function CopyButton({
  value,
  label,
  disabled = false,
  disabledReason,
}: {
  value: string
  label: string
  disabled?: boolean
  disabledReason?: string
}) {
  const { t } = useTranslation('ui')
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
      }
    },
    [],
  )

  const visible = feedback === 'copied' ? t('copied') : label

  return (
    <span>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={() => {
          void writeClipboard(value).then((ok) => {
            setFeedback(ok ? 'copied' : 'failed')
            if (timer.current !== null) {
              window.clearTimeout(timer.current)
            }
            timer.current = window.setTimeout(() => setFeedback('idle'), 2000)
          })
        }}
      >
        <UiIcon name="copy" size={15} />
        {visible}
      </Button>
      <span className={`sr-only ${styles.live}`} aria-live="polite">
        {feedback === 'copied' ? t('copied') : null}
        {feedback === 'failed' ? t('copyFailed') : null}
      </span>
    </span>
  )
}
