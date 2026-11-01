import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { StatusBadge, type StatusFlag } from '@/ui/display/StatusBadge'
import type { TopoGraph } from './api'
import { knownType } from './model'
import styles from './topology.module.css'

const PAGE = 100

export function ListView({
  graph,
  onSelectNode,
  onSelectLink,
}: {
  graph: TopoGraph
  onSelectNode: (id: string) => void
  onSelectLink: (id: string) => void
}) {
  const { t } = useTranslation('topology')
  const [nodeLimit, setNodeLimit] = useState(PAGE)
  const [linkLimit, setLinkLimit] = useState(PAGE)
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]))
  return (
    <div className={styles.listView}>
      <section aria-label={t('list.devices')}>
        <h2>{t('list.devices')}</h2>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{t('list.devicesCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('list.name')}</th>
                <th scope="col">{t('list.type')}</th>
                <th scope="col">{t('list.zone')}</th>
                <th scope="col">{t('list.status')}</th>
                <th scope="col">{t('list.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {graph.nodes.slice(0, nodeLimit).map((node) => (
                <tr key={node.id}>
                  <th scope="row">{node.name}</th>
                  <td>{t(`type.${knownType(node.type)}`)}</td>
                  <td>{node.zone}</td>
                  <td>
                    <StatusBadge
                      status={node.status}
                      flags={node.flags.filter(
                        (flag): flag is StatusFlag => flag === 'flapping' || flag === 'unreachable',
                      )}
                    />
                  </td>
                  <td>
                    <Button size="sm" onClick={() => onSelectNode(node.id)}>
                      {t('list.details')}
                      <span className="sr-only"> {node.name}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {graph.nodes.length > nodeLimit ? (
          <Button onClick={() => setNodeLimit((value) => value + PAGE)}>
            {t('list.more', { shown: nodeLimit, total: graph.nodes.length })}
          </Button>
        ) : null}
      </section>
      <section aria-label={t('list.links')}>
        <h2>{t('list.links')}</h2>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <caption className="sr-only">{t('list.linksCaption')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('list.from')}</th>
                <th scope="col">{t('list.to')}</th>
                <th scope="col">{t('list.kind')}</th>
                <th scope="col">{t('list.speed')}</th>
                <th scope="col">{t('list.state')}</th>
                <th scope="col">{t('list.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {graph.links.slice(0, linkLimit).map((link) => (
                <tr key={link.id}>
                  <th scope="row">
                    {names.get(link.a)} {link.a_port}
                  </th>
                  <td>
                    {names.get(link.b)} {link.b_port}
                  </td>
                  <td>{t(`kind.${link.kind}`, { defaultValue: link.kind })}</td>
                  <td>{link.speed}</td>
                  <td>
                    {[
                      link.down ? t('panel.down') : t('panel.up'),
                      link.locked ? t('panel.locked') : null,
                      link.hidden ? t('panel.hidden') : null,
                    ]
                      .filter(Boolean)
                      .join(', ')}
                  </td>
                  <td>
                    <Button size="sm" onClick={() => onSelectLink(link.id)}>
                      {t('list.details')}
                      <span className="sr-only">
                        {' '}
                        {names.get(link.a)} {names.get(link.b)}
                      </span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {graph.links.length > linkLimit ? (
          <Button onClick={() => setLinkLimit((value) => value + PAGE)}>
            {t('list.more', { shown: linkLimit, total: graph.links.length })}
          </Button>
        ) : null}
      </section>
    </div>
  )
}
