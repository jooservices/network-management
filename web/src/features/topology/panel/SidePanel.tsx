import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/api/client'
import { Button } from '@/ui/form/Button'
import { StatusBadge, type StatusFlag } from '@/ui/display/StatusBadge'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { messageForError } from '@/ui/errors/messages'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { fetchLinkDetail, fetchNode, type TopoGraph, type TopoLink, type TopoNode } from '../api'
import { isLowConfidence, knownType } from '../model'
import styles from '../topology.module.css'

export type Selection = { kind: 'node' | 'link'; id: string }
export type LinkAction = 'confirm' | 'lock' | 'unlock' | 'hide' | 'unhide' | 'delete'

type Props = {
  selection: Selection
  graph: TopoGraph
  canEdit: boolean
  busy: boolean
  onClose: () => void
  onSelectNode: (id: string) => void
  onOpenDevice: (id: string) => void
  onFocus: (id: string) => void
  onPathFrom: (id: string) => void
  onLinkAction: (link: TopoLink, action: LinkAction) => void
}

const TRAP =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'

export function SidePanel(props: Props) {
  const { t } = useTranslation('topology')
  const ref = useRef<HTMLElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const { selection } = props

  useEffect(() => {
    titleRef.current?.focus()
  }, [selection.id])

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      props.onClose()
      return
    }
    if (event.key !== 'Tab' || !ref.current) return
    const items = [...ref.current.querySelectorAll<HTMLElement>(TRAP)]
    const first = items[0]
    const last = items[items.length - 1]
    if (!first || !last) return
    if (
      event.shiftKey &&
      (document.activeElement === first || document.activeElement === titleRef.current)
    ) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const node =
    selection.kind === 'node' ? props.graph.nodes.find((n) => n.id === selection.id) : null
  const link =
    selection.kind === 'link' ? props.graph.links.find((l) => l.id === selection.id) : null

  return (
    <aside
      ref={ref}
      className={styles.side}
      aria-label={t('panel.label')}
      onKeyDown={onKeyDown}
      data-testid="topology-panel"
    >
      <div className={styles.sideHead}>
        <h2 ref={titleRef} tabIndex={-1}>
          {selection.kind === 'node' ? (node?.name ?? t('panel.node')) : t('panel.link')}
        </h2>
        <Button size="sm" variant="ghost" onClick={props.onClose}>
          {t('panel.close')}
        </Button>
      </div>
      {selection.kind === 'node' ? (
        <NodePanel {...props} node={node ?? null} />
      ) : (
        <LinkPanel {...props} link={link ?? null} />
      )}
    </aside>
  )
}

function Gone({ text, onClose }: { text: string; onClose: () => void }) {
  const { t } = useTranslation('topology')
  return (
    <div className={styles.sideBody} role="status">
      <p>{text}</p>
      <Button onClick={onClose}>{t('panel.close')}</Button>
    </div>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.kv}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function NodePanel(props: Props & { node: TopoNode | null }) {
  const { t } = useTranslation('topology')
  const { node } = props
  const detail = useQuery({
    queryKey: ['topology', 'node', props.selection.id],
    queryFn: () => fetchNode(props.selection.id),
    retry: false,
  })
  const gone = detail.error instanceof ApiError && detail.error.status === 404
  if (!node || gone) return <Gone text={t('panel.nodeGone')} onClose={props.onClose} />
  const links = props.graph.links.filter((l) => l.a === node.id || l.b === node.id)
  const names = new Map(props.graph.nodes.map((n) => [n.id, n.name]))
  const flags = node.flags.filter((f): f is StatusFlag => f === 'flapping' || f === 'unreachable')
  const data = detail.data
  return (
    <div className={styles.sideBody}>
      <StatusBadge status={node.status} flags={flags} />
      <dl>
        <Row label={t('panel.type')}>{t(`type.${knownType(node.type)}`)}</Row>
        <Row label={t('panel.zone')}>{node.zone}</Row>
        <Row label={t('panel.links')}>{t('panel.connections', { count: links.length })}</Row>
        {data ? (
          <>
            <Row label={t('panel.address')}>
              {data.ips.length > 0 ? data.ips.map((i) => i.ip).join(', ') : t('panel.none')}
            </Row>
            {data.last_seen_at ? (
              <Row label={t('panel.lastSeen')}>
                <TimeDisplay value={data.last_seen_at} />
              </Row>
            ) : null}
          </>
        ) : null}
      </dl>
      <div className={styles.actions}>
        <Button variant="primary" onClick={() => props.onOpenDevice(node.id)}>
          {t('panel.openDevice')}
        </Button>
        <Button onClick={() => props.onFocus(node.id)}>{t('panel.focus')}</Button>
        <Button onClick={() => props.onPathFrom(node.id)}>{t('panel.pathFrom')}</Button>
      </div>
      {detail.isPending ? <LoadingSkeleton rows={3} /> : null}
      {detail.isError && !gone ? (
        <div role="alert" className={styles.inlineError}>
          <span>{messageForError(detail.error) ?? t('panel.error')}</span>
          <Button size="sm" onClick={() => void detail.refetch()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
      {data && data.interfaces.length > 0 ? (
        <section aria-label={t('panel.interfaces')}>
          <h3>{t('panel.interfaces')}</h3>
          <ul className={styles.plain}>
            {data.interfaces.map((i) => (
              <li key={i.id}>
                <span>{i.name}</span>
                <span className={styles.muted}>
                  {i.speed ? `${i.speed} · ` : ''}
                  {i.up ? t('panel.up') : t('panel.down')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label={t('panel.connectedTo')}>
        <h3>{t('panel.connectedTo')}</h3>
        {links.length === 0 ? (
          <p className={styles.muted}>{t('panel.noLinks')}</p>
        ) : (
          <ul className={styles.plain}>
            {links.map((l) => {
              const otherId = l.a === node.id ? l.b : l.a
              const port = l.a === node.id ? l.a_port : l.b_port
              return (
                <li key={l.id}>
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => props.onSelectNode(otherId)}
                  >
                    {names.get(otherId) ?? otherId}
                  </button>
                  <span className={styles.muted}>{port || l.speed}</span>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}

function LinkPanel(props: Props & { link: TopoLink | null }) {
  const { t } = useTranslation('topology')
  const { link } = props
  const evidence = useQuery({
    queryKey: ['topology', 'link', props.selection.id],
    queryFn: () => fetchLinkDetail(props.selection.id),
    retry: false,
    enabled: link !== null,
  })
  if (!link) return <Gone text={t('panel.linkGone')} onClose={props.onClose} />
  const names = new Map(props.graph.nodes.map((n) => [n.id, n.name]))
  const reason = props.canEdit ? undefined : 'link.write'
  const unavailable = evidence.error instanceof ApiError && evidence.error.status === 404
  const detail = evidence.data
  const conflict = link.conflict === true || detail?.conflict === true
  return (
    <div className={styles.sideBody}>
      <p>
        <strong>{names.get(link.a)}</strong> {link.a_port}
        {t('panel.to')}
        <strong>{names.get(link.b)}</strong> {link.b_port}
      </p>
      <div className={styles.badges}>
        <span className={styles.chip}>{link.speed || t('panel.speedUnknown')}</span>
        <span className={styles.chip}>{link.down ? t('panel.down') : t('panel.up')}</span>
        <span className={styles.chip}>{t(`kind.${link.kind}`, { defaultValue: link.kind })}</span>
        <span className={styles.chip}>
          {link.confirmed
            ? t('panel.confirmed')
            : t('panel.sure', { percent: Math.round(link.confidence * 100) })}
        </span>
        {link.locked ? <span className={styles.chip}>{t('panel.locked')}</span> : null}
        {link.hidden ? <span className={styles.chip}>{t('panel.hidden')}</span> : null}
        {detail?.stale ? <span className={styles.chip}>{t('panel.stale')}</span> : null}
        {isLowConfidence(link) ? (
          <span className={styles.chip}>{t('panel.lowConfidence')}</span>
        ) : null}
      </div>
      {conflict ? (
        <p className={styles.warning} role="note">
          {t('panel.conflict')}
        </p>
      ) : null}
      {detail?.first_seen_at || detail?.last_seen_at ? (
        <dl>
          {detail.first_seen_at ? (
            <Row label={t('panel.firstSeen')}>
              <TimeDisplay value={detail.first_seen_at} />
            </Row>
          ) : null}
          {detail.last_seen_at ? (
            <Row label={t('panel.lastSeen')}>
              <TimeDisplay value={detail.last_seen_at} />
            </Row>
          ) : null}
        </dl>
      ) : null}
      <section aria-label={t('panel.evidence')}>
        <h3>{t('panel.evidence')}</h3>
        {evidence.isPending ? <LoadingSkeleton rows={2} /> : null}
        {unavailable ? <p className={styles.muted}>{t('panel.evidenceUnavailable')}</p> : null}
        {evidence.isError && !unavailable ? (
          <div role="alert" className={styles.inlineError}>
            <span>{messageForError(evidence.error) ?? t('panel.error')}</span>
            <Button size="sm" onClick={() => void evidence.refetch()}>
              {t('retry')}
            </Button>
          </div>
        ) : null}
        {detail && detail.evidence.length === 0 ? (
          <p className={styles.muted}>{t('panel.noEvidence')}</p>
        ) : null}
        {detail && detail.evidence.length > 0 ? (
          <ul className={styles.plain}>
            {detail.evidence.map((item) => (
              <li key={`${item.source}-${item.observedAt}-${item.text}`}>
                <span>{item.text}</span>
                {item.detail ? <span className={styles.muted}>{item.detail}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </section>
      <div className={styles.actions}>
        {link.confirmed ? null : (
          <Button
            variant="primary"
            disabledReason={reason}
            loading={props.busy}
            onClick={() => props.onLinkAction(link, 'confirm')}
          >
            {t('action.confirm')}
          </Button>
        )}
        <Button
          disabledReason={reason}
          onClick={() => props.onLinkAction(link, link.locked ? 'unlock' : 'lock')}
        >
          {link.locked ? t('action.unlock') : t('action.lock')}
        </Button>
        <Button
          disabledReason={reason}
          onClick={() => props.onLinkAction(link, link.hidden ? 'unhide' : 'hide')}
        >
          {link.hidden ? t('action.unhide') : t('action.hide')}
        </Button>
        {link.kind === 'manual' ? (
          <Button
            variant="danger"
            disabledReason={reason}
            onClick={() => props.onLinkAction(link, 'delete')}
          >
            {t('action.delete')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
