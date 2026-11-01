import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Combobox, type ComboboxOption } from '@/ui/form/Combobox'
import { Field } from '@/ui/form/field'
import { messageForError } from '@/ui/errors/messages'
import { fetchPath, type TopoGraph, type TopoPath } from '../api'
import styles from '../topology.module.css'

export type Hop = { nodeId: string; name: string; inPort: string; outPort: string }

export function hopsOf(graph: TopoGraph, path: TopoPath): Hop[] {
  const names = new Map(graph.nodes.map((node) => [node.id, node.name]))
  const links = new Map(graph.links.map((link) => [link.id, link]))
  return path.nodes.map((nodeId, index) => {
    const before = links.get(path.links[index - 1] ?? '')
    const after = links.get(path.links[index] ?? '')
    return {
      nodeId,
      name: names.get(nodeId) ?? nodeId,
      inPort: before ? (before.a === nodeId ? before.a_port : before.b_port) : '',
      outPort: after ? (after.a === nodeId ? after.a_port : after.b_port) : '',
    }
  })
}

export function PathPanel({
  graph,
  initialFrom,
  onPath,
  onClose,
}: {
  graph: TopoGraph
  initialFrom: string | null
  onPath: (path: TopoPath | null) => void
  onClose: () => void
}) {
  const { t } = useTranslation('topology')
  const [from, setFrom] = useState<string | null>(initialFrom)
  const [to, setTo] = useState<string | null>(null)
  const [request, setRequest] = useState<{ from: string; to: string } | null>(null)

  const load = (query: string): Promise<ComboboxOption[]> => {
    const needle = query.trim().toLowerCase()
    return Promise.resolve(
      graph.nodes
        .filter((node) => !needle || node.name.toLowerCase().includes(needle))
        .slice(0, 50)
        .map((node) => ({ value: node.id, label: node.name })),
    )
  }
  const result = useQuery({
    queryKey: ['topology', 'path', request?.from, request?.to],
    queryFn: () => fetchPath(request?.from ?? '', request?.to ?? ''),
    enabled: request !== null,
    retry: false,
  })
  useEffect(() => {
    onPath(result.data && result.data.nodes.length > 0 ? result.data : null)
  }, [result.data, onPath])

  const hops = result.data ? hopsOf(graph, result.data) : []
  const fromLabel = graph.nodes.find((node) => node.id === from)?.name
  return (
    <section className={styles.pathPanel} aria-label={t('path.title')}>
      <div className={styles.pathHead}>
        <h2>{t('path.title')}</h2>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            onPath(null)
            onClose()
          }}
        >
          {t('path.close')}
        </Button>
      </div>
      <div className={styles.pathPickers}>
        <Field label={t('path.from')}>
          <Combobox
            value={from}
            onChange={(value) => setFrom(value)}
            loadOptions={load}
            placeholder={fromLabel ?? t('path.choose')}
          />
        </Field>
        <Field label={t('path.to')}>
          <Combobox
            value={to}
            onChange={(value) => setTo(value)}
            loadOptions={load}
            placeholder={t('path.choose')}
          />
        </Field>
        <Button
          variant="primary"
          disabled={!from || !to || from === to}
          onClick={() => from && to && setRequest({ from, to })}
        >
          {t('path.find')}
        </Button>
      </div>
      {result.isFetching ? (
        <p role="status">{t('path.loading')}</p>
      ) : result.isError ? (
        <div role="alert" className={styles.inlineError}>
          <span>{messageForError(result.error) ?? t('path.error')}</span>
          <Button size="sm" onClick={() => void result.refetch()}>
            {t('retry')}
          </Button>
        </div>
      ) : result.data && result.data.nodes.length === 0 ? (
        <p role="status">{t('path.none')}</p>
      ) : hops.length > 0 ? (
        <ol className={styles.hops} aria-label={t('path.hops')}>
          {hops.map((hop) => (
            <li key={hop.nodeId}>
              <strong>{hop.name}</strong>
              {hop.inPort || hop.outPort ? (
                <span>
                  {hop.inPort ? t('path.in', { port: hop.inPort }) : ''}
                  {hop.inPort && hop.outPort ? ' · ' : ''}
                  {hop.outPort ? t('path.out', { port: hop.outPort }) : ''}
                </span>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  )
}
