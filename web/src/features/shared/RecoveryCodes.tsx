import { useTranslation } from 'react-i18next'
import { CopyButton } from '@/ui/form/CopyButton'
import { Button } from '@/ui/form/Button'
import { UiIcon } from '@/ui/icons'
import styles from './security.module.css'

export function RecoveryCodes({
  codes,
  namespace,
}: {
  codes: readonly string[]
  namespace: 'setup' | 'account'
}) {
  const { t } = useTranslation(namespace)
  const filename = 'netmgmt-recovery-codes.txt'
  const download = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([`${codes.join('\n')}\n`], { type: 'text/plain' }))
    link.download = filename
    link.click()
    URL.revokeObjectURL(link.href)
  }

  return (
    <div className={styles.codesBlock}>
      <ul className={styles.codes} aria-label={t('recoveryTitle')}>
        {codes.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ul>
      <div className={styles.codeActions}>
        <CopyButton value={codes.join('\n')} label={t('copyAll')} />
        <Button onClick={download}>
          <UiIcon name="download" size={16} />
          {t('download')}
        </Button>
      </div>
    </div>
  )
}
