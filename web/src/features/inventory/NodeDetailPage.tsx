import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useRouterState } from '@tanstack/react-router'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError, api } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { StatusBadge } from '@/ui/display/StatusBadge'
import { NodeTypeIcon } from '@/ui/display/NodeTypeIcon'
import { TimeDisplay } from '@/ui/display/TimeDisplay'
import { Button } from '@/ui/form/Button'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { pushToast } from '@/ui/errors/toast'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { Tabs, type TabItem } from '@/ui/overlay/Tabs'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { UiIcon } from '@/ui/icons'
import type { NodeType as UiNodeType } from '@/ui/display/NodeTypeIcon'
import type { StatusName } from '@/ui/display/StatusBadge'
import {
  fetchNode,
  fetchNodeHistory,
  fetchNodeNeighbours,
  fetchNodeStatus,
  inventoryQueryKey,
  type InventoryNode,
  type NodeHistory,
  type NodeNeighbour,
} from './api'
import { NodeEditorDialog } from './NodeEditorDialog'
import { SuggestionsBanner } from './SuggestionsBanner'
import styles from './inventory.module.css'

const detailTabs = [
  'overview',
  'interfaces',
  'services',
  'history',
  'status',
  'credentials',
  'metrics',
  'neighbours',
] as const
type DetailTab = (typeof detailTabs)[number]

function safeType(type: string): UiNodeType {
  const known: readonly string[] = [
    'router',
    'switch',
    'nas',
    'server',
    'hypervisor',
    'vm',
    'ap',
    'ups',
    'printer',
    'workstation',
    'other',
  ]
  return known.includes(type) ? (type as UiNodeType) : 'other'
}

function detailTab(search: string): DetailTab {
  const value = new URLSearchParams(search).get('tab')
  return detailTabs.includes(value as DetailTab) ? (value as DetailTab) : 'overview'
}

function relativeDate(value: string): string {
  return new Date(value).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

export function NodeDetailPage() {
  const { t } = useTranslation(['inventory', 'ui', 'errors'])
  const { nodeId } = useParams({ from: '/_app/inventory/$nodeId' })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { can, role } = usePermissions()
  const locationSearch = useRouterState({ select: (state) => state.location.searchStr })
  const tab = useMemo(() => detailTab(locationSearch), [locationSearch])
  const [editorOpen, setEditorOpen] = useState(false)
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [restoreOpen, setRestoreOpen] = useState(false)
  const [purgeOpen, setPurgeOpen] = useState(false)
  const [confirmName, setConfirmName] = useState('')
  const [conflict, setConflict] = useState(false)
  const nodeQuery = useQuery({
    queryKey: [...inventoryQueryKey, 'node', nodeId],
    queryFn: () => fetchNode(nodeId),
  })
  const node = nodeQuery.data?.node
  const canReadHistory = can('audit.read')
  const statusQuery = useQuery({
    queryKey: [...inventoryQueryKey, 'node', nodeId, 'status'],
    queryFn: () => fetchNodeStatus(nodeId),
    enabled: Boolean(node && tab === 'status'),
  })
  const historyQuery = useQuery({
    queryKey: [...inventoryQueryKey, 'node', nodeId, 'history'],
    queryFn: () => fetchNodeHistory(nodeId),
    enabled: Boolean(node && tab === 'history' && canReadHistory),
  })
  const neighboursQuery = useQuery({
    queryKey: [...inventoryQueryKey, 'node', nodeId, 'neighbours'],
    queryFn: () => fetchNodeNeighbours(nodeId),
    enabled: Boolean(node && tab === 'neighbours'),
  })
  const previewQuery = useQuery({
    queryKey: [...inventoryQueryKey, 'node', nodeId, 'delete-preview'],
    queryFn: () =>
      api.request<{ credentials: number; interfaces: number; services: number; history: number }>(
        `/api/v1/nodes/${encodeURIComponent(nodeId)}/delete-preview`,
      ),
    enabled: purgeOpen && Boolean(node?.archived),
  })

  const reloadNode = () => {
    setConflict(false)
    void nodeQuery.refetch()
    setEditorOpen(false)
  }

  const versionedMutation = useMutation({
    mutationFn: async (action: 'archive' | 'restore') => {
      if (!node || !nodeQuery.data) throw new Error('Node is unavailable')
      const result = await api.requestWithMetadata<InventoryNode>(
        `/api/v1/nodes/${encodeURIComponent(nodeId)}/${action}`,
        {
          method: 'POST',
          headers: { 'If-Match': nodeQuery.data.etag },
        },
      )
      return { node: result.data, etag: result.headers.get('ETag') ?? nodeQuery.data.etag }
    },
    onSuccess: async (_result, action) => {
      await queryClient.invalidateQueries({ queryKey: [...inventoryQueryKey, 'node', nodeId] })
      await queryClient.invalidateQueries({ queryKey: inventoryQueryKey })
      setArchiveOpen(false)
      setRestoreOpen(false)
      pushToast('ok', action === 'archive' ? t('detail.archivedToast') : t('detail.restoredToast'))
    },
    onError: (error) => {
      if (error instanceof ApiError && (error.status === 412 || error.status === 428))
        setConflict(true)
      else pushToast('bad', t('form.saveFailed'))
    },
  })

  const suggestionMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accept' | 'dismiss' }) =>
      api.request<InventoryNode>(
        `/api/v1/nodes/${encodeURIComponent(nodeId)}/suggestions/${encodeURIComponent(id)}`,
        { method: 'POST', body: JSON.stringify({ decision }) },
      ),
    onSuccess: async (_node, variables) => {
      await queryClient.invalidateQueries({ queryKey: [...inventoryQueryKey, 'node', nodeId] })
      await queryClient.invalidateQueries({
        queryKey: [...inventoryQueryKey, 'node', nodeId, 'history'],
      })
      pushToast(
        'ok',
        t(`suggestions.${variables.decision === 'accept' ? 'accepted' : 'dismissed'}`),
      )
    },
    onError: () => pushToast('bad', t('form.saveFailed')),
  })

  const purgeMutation = useMutation({
    mutationFn: () =>
      api.request<void>(
        `/api/v1/nodes/${encodeURIComponent(nodeId)}?confirm_name=${encodeURIComponent(confirmName)}`,
        { method: 'DELETE' },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: inventoryQueryKey })
      pushToast('ok', t('detail.deletedToast'))
      setPurgeOpen(false)
      void navigate({ to: '/inventory' })
    },
    onError: () => pushToast('bad', t('form.saveFailed')),
  })

  function selectTab(next: string) {
    const safe = detailTabs.includes(next as DetailTab) ? (next as DetailTab) : 'overview'
    void navigate({ to: '/inventory/$nodeId', params: { nodeId }, search: { tab: safe } })
  }

  if (nodeQuery.isPending)
    return (
      <div className={styles.page}>
        <LoadingSkeleton rows={5} />
      </div>
    )
  if (nodeQuery.isError) {
    if (nodeQuery.error instanceof ApiError && nodeQuery.error.status === 404) {
      return (
        <section className={styles.page}>
          <EmptyState
            title={t('detail.notFound')}
            text={t('detail.notFoundHint')}
            action={
              <Link className={styles.linkButton} to="/inventory">
                {t('detail.back')}
              </Link>
            }
          />
        </section>
      )
    }
    return <ErrorState error={nodeQuery.error} onRetry={() => void nodeQuery.refetch()} />
  }
  if (!node || !nodeQuery.data) return <ErrorState onRetry={() => void nodeQuery.refetch()} />

  const tabItems: TabItem[] = [
    { id: 'overview', label: t('detail.overview') },
    { id: 'interfaces', label: t('detail.interfaces') },
    { id: 'services', label: t('detail.services') },
    ...(canReadHistory ? [{ id: 'history', label: t('detail.history') }] : []),
    { id: 'status', label: t('detail.status') },
    { id: 'credentials', label: t('detail.credentials') },
    { id: 'metrics', label: t('detail.metrics') },
    { id: 'neighbours', label: t('detail.neighbours') },
  ]
  const isOwner = role === 'Owner' && can('node.delete')
  const isVirtual = node.type === 'vm' || node.type === 'container'
  const permanentAction = isVirtual ? t('detail.purge') : t('detail.deletePermanently')
  const sshCommand = node.primaryIp ? `ssh ${node.primaryIp}` : ''
  const tabsPanel = (
    <DetailPanel
      tab={tab}
      node={node}
      historyQuery={historyQuery}
      statusQuery={statusQuery}
      neighboursQuery={neighboursQuery}
      canReadHistory={canReadHistory}
      canEdit={can('node.write')}
      onSuggestionDecision={(id, decision) => suggestionMutation.mutate({ id, decision })}
      suggestionPending={suggestionMutation.isPending}
    />
  )

  return (
    <section className={styles.page} data-testid="node-detail">
      <nav className={styles.breadcrumb} aria-label={t('detail.breadcrumb')}>
        <Link to="/inventory">{t('detail.back')}</Link>
        <span className={styles.breadcrumbSeparator} aria-hidden="true" />
        <span>{node.name}</span>
      </nav>
      <div className={styles.detailHead}>
        <div className={styles.nodeHeading}>
          <NodeTypeIcon type={safeType(node.type)} />
          <div>
            <h1>{node.name}</h1>
            <p className={styles.nodeSubtitle}>
              {[node.vendor, node.model, node.primaryIp].filter(Boolean).join(' · ') ||
                t('form.notIdentified')}
            </p>
          </div>
        </div>
        <StatusBadge status={node.status as StatusName} />
      </div>

      <div className={styles.actions}>
        <Button
          disabledReason={can('node.write') ? undefined : 'inventory.write'}
          onClick={() => setEditorOpen(true)}
        >
          {t('actions.edit')}
        </Button>
        {!node.archived ? (
          <Button
            disabledReason={can('node.write') ? undefined : 'inventory.write'}
            onClick={() => setArchiveOpen(true)}
          >
            {t('actions.archive')}
          </Button>
        ) : null}
        {sshCommand ? (
          <Button
            onClick={() => {
              void navigator.clipboard
                .writeText(sshCommand)
                .then(() => pushToast('ok', t('detail.sshCopied')))
                .catch(() => pushToast('bad', t('form.saveFailed')))
            }}
          >
            <UiIcon name="copy" />
            {t('detail.copySsh')}
          </Button>
        ) : null}
        {node.primaryIp ? (
          <a className="btn" href={`http://${node.primaryIp}`} target="_blank" rel="noreferrer">
            {t('detail.openWeb')}
          </a>
        ) : null}
      </div>

      {node.archived ? (
        <div className={styles.archivedBanner} role="status">
          <span>
            {t('detail.archivedOn', {
              date: node.archivedAt ? relativeDate(node.archivedAt) : relativeDate(node.lastSeen),
              user: node.archivedBy ?? t('detail.unknownUser'),
            })}
          </span>
          <div className={styles.actions}>
            <Button
              disabledReason={can('node.write') ? undefined : 'inventory.write'}
              onClick={() => setRestoreOpen(true)}
            >
              {t('actions.restore')}
            </Button>
            <Button
              variant="danger"
              disabledReason={isOwner ? undefined : t('permissions.ownerPurge')}
              onClick={() => setPurgeOpen(true)}
            >
              {permanentAction}
            </Button>
          </div>
        </div>
      ) : null}

      {conflict ? (
        <div className={styles.conflict} role="alert">
          <p>{t('detail.conflict')}</p>
          <Button onClick={reloadNode}>{t('actions.reload')}</Button>
        </div>
      ) : null}

      <Tabs label={t('detail.tabsLabel')} tabs={tabItems} value={tab} onChange={selectTab}>
        {tabsPanel}
      </Tabs>

      {editorOpen ? (
        <NodeEditorDialog
          key={node.id}
          open
          node={node}
          etag={nodeQuery.data.etag}
          onClose={() => setEditorOpen(false)}
          onReload={reloadNode}
          onSaved={() => void nodeQuery.refetch()}
        />
      ) : null}

      <ConfirmDialog
        open={archiveOpen}
        title={t('detail.archiveTitle', { name: node.name })}
        text={t('detail.archiveText')}
        confirmLabel={t('actions.archive')}
        danger
        onClose={() => setArchiveOpen(false)}
        onConfirm={() => versionedMutation.mutate('archive')}
      />
      <ConfirmDialog
        open={restoreOpen}
        title={t('detail.restoreTitle', { name: node.name })}
        text={t('detail.restoreText')}
        confirmLabel={t('actions.restore')}
        onClose={() => setRestoreOpen(false)}
        onConfirm={() => versionedMutation.mutate('restore')}
      />
      <Dialog
        open={purgeOpen}
        size="sm"
        title={t(isVirtual ? 'detail.purgeTitle' : 'detail.deleteTitle', { name: node.name })}
        onClose={() => {
          setPurgeOpen(false)
          setConfirmName('')
        }}
        footer={
          <>
            <Button onClick={() => setPurgeOpen(false)}>{t('actions.cancel')}</Button>
            <Button
              variant="danger"
              disabled={confirmName !== node.name}
              loading={purgeMutation.isPending}
              onClick={() => purgeMutation.mutate()}
            >
              {permanentAction}
            </Button>
          </>
        }
      >
        <p>{t('detail.purgeText')}</p>
        {previewQuery.data ? (
          <p className={styles.muted}>{t('detail.deletePreview', previewQuery.data)}</p>
        ) : previewQuery.isPending ? (
          <LoadingSkeleton rows={2} />
        ) : null}
        <Field label={t('detail.confirmName', { name: node.name })}>
          <Input
            data-dialog-autofocus
            value={confirmName}
            onChange={(event) => setConfirmName(event.target.value)}
          />
        </Field>
      </Dialog>
    </section>
  )
}

function DetailPanel({
  tab,
  node,
  historyQuery,
  statusQuery,
  neighboursQuery,
  canReadHistory,
  canEdit,
  onSuggestionDecision,
  suggestionPending,
}: {
  tab: DetailTab
  node: InventoryNode
  historyQuery: ReturnType<typeof useQuery<{ items: NodeHistory[] }>>
  statusQuery: ReturnType<
    typeof useQuery<{
      status: string
      checks: Array<{ name: string; status: string; detail: string }>
    }>
  >
  neighboursQuery: ReturnType<typeof useQuery<{ items: NodeNeighbour[] }>>
  canReadHistory: boolean
  canEdit: boolean
  onSuggestionDecision: (id: string, decision: 'accept' | 'dismiss') => void
  suggestionPending: boolean
}) {
  const { t } = useTranslation(['inventory', 'errors'])
  if (tab === 'overview') {
    return (
      <Overview
        node={node}
        canEdit={canEdit}
        onSuggestionDecision={onSuggestionDecision}
        suggestionPending={suggestionPending}
      />
    )
  }
  if (tab === 'interfaces') {
    return node.interfaces.length ? (
      <SimpleTable
        headers={[
          t('detail.interfaceName'),
          t('detail.macAddress'),
          t('detail.interfaceIps'),
          t('detail.speed'),
          t('detail.state'),
        ]}
      >
        {node.interfaces.map((item) => (
          <tr key={item.name}>
            <td>{item.name}</td>
            <td>
              <code>{item.mac}</code>
            </td>
            <td>{item.ips.join(', ') || t('form.emptyValue')}</td>
            <td>{item.speed}</td>
            <td>{item.state}</td>
          </tr>
        ))}
      </SimpleTable>
    ) : (
      <EmptyState title={t('detail.noInterfaces')} />
    )
  }
  if (tab === 'services') {
    return node.services.length ? (
      <SimpleTable headers={[t('detail.port'), t('detail.service'), t('detail.state')]}>
        {node.services.map((item) => (
          <tr key={`${item.protocol}-${item.port}`}>
            <td>{t('detail.portProtocol', { port: item.port, protocol: item.protocol })}</td>
            <td>{item.name}</td>
            <td>{item.state}</td>
          </tr>
        ))}
      </SimpleTable>
    ) : (
      <EmptyState title={t('detail.noServices')} />
    )
  }
  if (tab === 'history') {
    if (!canReadHistory)
      return <EmptyState title={t('errors:forbiddenTitle')} text={t('errors:forbiddenBody')} />
    if (historyQuery.isPending) return <LoadingSkeleton rows={4} />
    if (historyQuery.isError)
      return <ErrorState error={historyQuery.error} onRetry={() => void historyQuery.refetch()} />
    const rows = historyQuery.data?.items ?? []
    return rows.length ? (
      <SimpleTable
        headers={[t('detail.when'), t('detail.actor'), t('detail.action'), t('detail.detail')]}
      >
        {rows.map((row) => (
          <HistoryRow key={row.id} row={row} />
        ))}
      </SimpleTable>
    ) : (
      <EmptyState title={t('detail.noHistory')} text={t('detail.historyHint')} />
    )
  }
  if (tab === 'status') {
    if (statusQuery.isPending) return <LoadingSkeleton rows={4} />
    if (statusQuery.isError)
      return <ErrorState error={statusQuery.error} onRetry={() => void statusQuery.refetch()} />
    return (
      <section className={styles.card}>
        <h2>{t('detail.status')}</h2>
        <div className={styles.checks}>
          {(statusQuery.data?.checks ?? []).map((check) => (
            <div key={check.name} className={styles.checkRow}>
              <span>
                <strong>{check.name}</strong>
                <br />
                <span className={styles.muted}>{check.detail}</span>
              </span>
              <StatusBadge
                status={
                  check.status === 'passing'
                    ? 'online'
                    : check.status === 'degraded'
                      ? 'degraded'
                      : 'unknown'
                }
              />
            </div>
          ))}
        </div>
      </section>
    )
  }
  if (tab === 'credentials')
    return (
      <EmptyState title={t('detail.credentials')} text={t('detail.credentialsHint')} icon="lock" />
    )
  if (tab === 'metrics')
    return <EmptyState title={t('detail.noMetrics')} text={t('detail.metricsHint')} icon="info" />
  if (neighboursQuery.isPending) return <LoadingSkeleton rows={3} />
  if (neighboursQuery.isError)
    return (
      <ErrorState error={neighboursQuery.error} onRetry={() => void neighboursQuery.refetch()} />
    )
  const neighbours = neighboursQuery.data?.items ?? []
  return neighbours.length ? (
    <SimpleTable
      headers={[
        t('detail.neighbour'),
        t('detail.localPort'),
        t('detail.remotePort'),
        t('detail.speed'),
        t('detail.state'),
      ]}
    >
      {neighbours.map((item) => (
        <tr key={item.linkId}>
          <td>
            <Link
              to="/inventory/$nodeId"
              params={{ nodeId: item.nodeId }}
              search={{ tab: 'overview' }}
            >
              {item.name}
            </Link>
          </td>
          <td>{item.localPort || t('form.emptyValue')}</td>
          <td>{item.remotePort || t('form.emptyValue')}</td>
          <td>{item.speed || t('form.emptyValue')}</td>
          <td>{item.down ? t('detail.linkDown') : t('detail.linkUp')}</td>
        </tr>
      ))}
    </SimpleTable>
  ) : (
    <EmptyState title={t('detail.noNeighbours')} text={t('detail.neighboursHint')} icon="info" />
  )
}

function Overview({
  node,
  canEdit,
  onSuggestionDecision,
  suggestionPending,
}: {
  node: InventoryNode
  canEdit: boolean
  onSuggestionDecision: (id: string, decision: 'accept' | 'dismiss') => void
  suggestionPending: boolean
}) {
  const { t } = useTranslation(['inventory', 'ui'])
  return (
    <div>
      {node.suggestions?.length ? (
        <SuggestionsBanner
          suggestions={node.suggestions}
          canEdit={canEdit}
          pending={suggestionPending}
          onDecision={onSuggestionDecision}
        />
      ) : null}
      {node.lastDiscovery ? (
        <p className={styles.muted}>
          {t('detail.lastDiscoveredLabel')} <TimeDisplay value={node.lastDiscovery} />{' '}
          {node.lastDiscoveryRunId ? <Link to="/discovery">{t('detail.discoveryRun')}</Link> : null}
        </p>
      ) : null}
      <div className={styles.overviewGrid}>
        <section className={styles.card}>
          <h2>{t('detail.identity')}</h2>
          <dl>
            <KeyValue label={t('detail.type')}>
              <NodeTypeIcon type={safeType(node.type)} />
            </KeyValue>
            <KeyValue label={t('detail.identityValue')}>
              {[node.vendor, node.model].filter(Boolean).join(' ') || t('form.notIdentified')}
            </KeyValue>
            <KeyValue label={t('detail.platform')}>
              {node.platform || t('form.emptyValue')}
            </KeyValue>
            <KeyValue label={t('detail.serial')}>{node.serial || t('form.emptyValue')}</KeyValue>
            <KeyValue label={t('detail.identitySource')}>{node.identitySource}</KeyValue>
            <KeyValue label={t('detail.identityLock')}>
              {node.identityLocked ? t('detail.locked') : t('detail.notLocked')}
            </KeyValue>
          </dl>
        </section>
        <section className={styles.card}>
          <h2>{t('detail.addresses')}</h2>
          <dl>
            <KeyValue label={t('detail.ipAddresses')}>
              {node.ips.length ? <code>{node.ips.join(', ')}</code> : t('form.emptyValue')}
            </KeyValue>
            <KeyValue label={t('detail.mac')}>
              {node.mac ? <code>{node.mac}</code> : t('form.emptyValue')}
            </KeyValue>
            <KeyValue label={t('detail.zone')}>{node.zone}</KeyValue>
          </dl>
        </section>
        <section className={styles.card}>
          <h2>{t('detail.statusCard')}</h2>
          <div className={styles.inline}>
            <StatusBadge status={node.status as StatusName} />
            <span className={styles.muted}>
              {t('detail.lastSeenLabel')} <TimeDisplay value={node.lastSeen} />
            </span>
          </div>
          <p>{node.notes || t('detail.noNotes')}</p>
          <div className={styles.chips}>
            {node.tags.map((tag) => (
              <span className={styles.tag} key={tag}>
                {tag}
              </span>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}

function KeyValue({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.kv}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

function SimpleTable({ headers, children }: { headers: string[]; children: ReactNode }) {
  return (
    <div className={styles.scrollTable}>
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th scope="col" key={header}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function HistoryRow({ row }: { row: NodeHistory }) {
  return (
    <tr>
      <td>
        <TimeDisplay value={row.at} />
      </td>
      <td>{row.actor}</td>
      <td>
        <code>{row.action}</code>
      </td>
      <td>{row.detail}</td>
    </tr>
  )
}
