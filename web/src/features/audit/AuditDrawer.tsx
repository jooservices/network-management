import { useTranslation } from 'react-i18next'
import styles from '@/features/shared/admin.module.css'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { UiIcon } from '@/ui/icons'
import { Drawer } from '@/ui/overlay/Drawer'
import { REDACTED, type AuditEntry } from './api'
import { actorLabel } from './AuditTable'
import local from './audit.module.css'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function Value({ value, none }: { value: unknown; none: string }) {
  const { t } = useTranslation('audit')
  if (value === undefined) return <span className={styles.muted}>{none}</span>
  if (value === REDACTED) return <span className={local.redacted}>{t('drawer.redacted')}</span>
  return <span>{typeof value === 'string' ? value : JSON.stringify(value)}</span>
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

export function AuditDrawer({ entry, onClose }: { entry: AuditEntry; onClose: () => void }) {
  const { t } = useTranslation('audit')
  const detail = entry.detail ?? {}
  const before = isRecord(detail.before) ? detail.before : null
  const after = isRecord(detail.after) ? detail.after : null
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
  const none = t('drawer.none')
  const targetText = [entry.target_type, entry.target_name || entry.target_id].join(' ')
  const request: Array<[string, string | undefined]> = [
    [t('drawer.requestId'), text(detail.request_id)],
    [t('drawer.ip'), text(detail.ip)],
    [t('drawer.userAgent'), text(detail.user_agent)],
  ]

  return (
    <Drawer open title={t('drawer.title', { id: entry.id })} onClose={onClose}>
      <div className={styles.stack}>
        <dl className={local.facts}>
          <dt>{t('drawer.when')}</dt>
          <dd>
            <TimeDisplay value={entry.at} mode="absolute" />
          </dd>
          <dt>{t('drawer.actor')}</dt>
          <dd>{actorLabel(entry, t('system'))}</dd>
          <dt>{t('drawer.action')}</dt>
          <dd className={styles.mono}>{entry.action}</dd>
          <dt>{t('drawer.target')}</dt>
          <dd>{targetText}</dd>
          {text(detail.reason) ? (
            <>
              <dt>{t('drawer.reason')}</dt>
              <dd>{text(detail.reason)}</dd>
            </>
          ) : null}
        </dl>

        {before || after ? (
          <section aria-labelledby="audit-changes">
            <h3 id="audit-changes">{t('drawer.changes')}</h3>
            <table className={local.diff}>
              <thead>
                <tr>
                  <th scope="col">{t('drawer.field')}</th>
                  <th scope="col">{t('drawer.before')}</th>
                  <th scope="col">{t('drawer.after')}</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => {
                  const changed = JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key])
                  return (
                    <tr key={key} className={changed ? local.changed : undefined}>
                      <th scope="row" className={styles.mono}>
                        {key}
                        {changed ? (
                          <span className={local.changedMark}>
                            <UiIcon name="info" size={13} />
                            {t('drawer.changed')}
                          </span>
                        ) : null}
                      </th>
                      <td>
                        <Value value={before?.[key]} none={none} />
                      </td>
                      <td>
                        <Value value={after?.[key]} none={none} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </section>
        ) : null}

        <section aria-labelledby="audit-request">
          <h3 id="audit-request">{t('drawer.request')}</h3>
          <dl className={local.facts}>
            {request.map(([label, value]) => (
              <div key={label} style={{ display: 'contents' }}>
                <dt>{label}</dt>
                <dd>{value ?? <span className={styles.muted}>{none}</span>}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section aria-labelledby="audit-json">
          <h3 id="audit-json">{t('drawer.detail')}</h3>
          <pre className={local.json} tabIndex={0}>
            {JSON.stringify(entry.detail ?? {}, null, 2)}
          </pre>
        </section>
      </div>
    </Drawer>
  )
}
