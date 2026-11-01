import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { api } from '@/api/client'
import { usePermissions } from '@/app/permissions'
import { StatusBadge } from '@/ui/display/StatusBadge'
import { NodeTypeIcon } from '@/ui/display/NodeTypeIcon'
import { Icon } from '@/app/icons'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Field } from '@/ui/form/field'
import { Input } from '@/ui/form/Input'
import { Select } from '@/ui/form/Select'
import { pushToast } from '@/ui/errors/toast'
import { ConfirmDialog, Dialog } from '@/ui/overlay/Dialog'
import { DataTable, type Column, type SortState } from '@/ui/table/DataTable'
import type { TablePaging } from '@/ui/table/paging'
import type { NodeType as UiNodeType } from '@/ui/display/NodeTypeIcon'
import type { StatusName } from '@/ui/display/StatusBadge'
import {
  exportNodes,
  fetchNodes,
  fetchZones,
  versionEtag,
  zonesKey,
  fetchSavedViews,
  inventoryQueryKey,
  savedViewsKey,
  type InventoryFilters,
  type InventoryNode,
  type NodeStatus,
  type SavedView,
} from './api'
import { NodeEditorDialog } from './NodeEditorDialog'
import styles from './inventory.module.css'

const pageSize = 20
const statuses: NodeStatus[] = ['online', 'degraded', 'offline', 'unknown', 'maintenance']
const sortKeys = ['name', 'type', 'zone', 'status', 'ips', 'identity', 'tags'] as const
type SortKey = (typeof sortKeys)[number]

/** The router writes a text value that looks like a number (a cursor "20", a search "10") in quotes; read it back as text. */
function unquote(value: string): string {
  return /^".*"$/.test(value) ? value.slice(1, -1) : value
}

function readParams(search: string): URLSearchParams {
  const params = new URLSearchParams()
  for (const [key, value] of new URLSearchParams(search)) params.set(key, unquote(value))
  return params
}

function readFilters(search: string): InventoryFilters {
  const params = readParams(search)
  const rawStatus = params.get('status') ?? ''
  const direction = params.get('dir') === 'desc' ? 'desc' : 'asc'
  const sort = params.get('sort') ?? 'name'
  return {
    q: params.get('q') ?? '',
    zone: params.get('zone') ?? '',
    type: params.get('type') ?? '',
    status: rawStatus === 'all' ? '' : rawStatus,
    tag: params.get('tag') ?? '',
    archived: params.get('archived') ?? '',
    sort: sortKeys.includes(sort as SortKey) ? sort : 'name',
    dir: direction,
    view: params.get('view') ?? '',
    cursor: params.get('cursor') ?? '',
  }
}

function nodeType(type: string): UiNodeType {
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

function typeLabel(type: string, t: (key: `ui:nodeType.${UiNodeType}`) => string): string {
  return t(`ui:nodeType.${nodeType(type)}`)
}

function statusLabel(status: NodeStatus, t: (key: `ui:status.${NodeStatus}`) => string): string {
  return t(`ui:status.${status}`)
}

export function InventoryPage() {
  const { t } = useTranslation(['inventory', 'ui', 'errors', 'shell'])
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const locationSearch = useRouterState({ select: (state) => state.location.searchStr })
  const filters = useMemo(() => readFilters(locationSearch), [locationSearch])
  const searchParams = useMemo(() => readParams(locationSearch), [locationSearch])
  const { can } = usePermissions()
  const [selection, setSelection] = useState<{ search: string; ids: ReadonlySet<string> }>({
    search: locationSearch,
    ids: new Set(),
  })
  const selected = selection.search === locationSearch ? selection.ids : new Set<string>()
  const [visibleColumns, setVisibleColumns] = useState<string[]>([
    'name',
    'type',
    'zone',
    'status',
    'ips',
    'identity',
    'tags',
  ])
  const [editorOpen, setEditorOpen] = useState(false)
  const [saveViewOpen, setSaveViewOpen] = useState(false)
  const [manageViewsOpen, setManageViewsOpen] = useState(false)
  const [viewName, setViewName] = useState('')
  const [makeDefault, setMakeDefault] = useState(false)
  const [pendingBulk, setPendingBulk] = useState<'archive' | 'restore' | null>(null)
  const [tagValue, setTagValue] = useState('')
  const [zoneValue, setZoneValue] = useState('')
  const initialDefaultApplied = useRef(false)

  const nodesQuery = useQuery({
    queryKey: [...inventoryQueryKey, filters],
    queryFn: () => fetchNodes(filters, pageSize),
  })
  const zonesQuery = useQuery({ queryKey: zonesKey, queryFn: fetchZones })
  const zones = useMemo(
    () => (zonesQuery.data?.items ?? []).map((zone) => zone.name),
    [zonesQuery.data],
  )
  const viewsQuery = useQuery({ queryKey: savedViewsKey, queryFn: fetchSavedViews })
  const savedViews = useMemo(() => viewsQuery.data?.items ?? [], [viewsQuery.data?.items])
  const quickViews = (nodesQuery.data?.quick_views ?? []).filter((view) => view.available)
  const currentNodes = nodesQuery.data?.items ?? []
  const selectedNodes = currentNodes.filter((node) => selected.has(node.id))
  const writeHint = can('node.write') ? undefined : 'inventory.write'

  const updateSearch = useCallback(
    (patch: Partial<InventoryFilters>) => {
      const next: Record<string, string> = Object.fromEntries(searchParams.entries())
      for (const [key, value] of Object.entries(patch)) {
        if (value) next[key] = value
        else delete next[key]
      }
      if (
        'q' in patch ||
        'zone' in patch ||
        'type' in patch ||
        'status' in patch ||
        'tag' in patch ||
        'archived' in patch
      )
        delete next.cursor
      void navigate({ to: '/inventory', search: next as never, replace: true })
    },
    [navigate, searchParams],
  )

  const addRequested = searchParams.get('add') === '1'
  const closeEditor = useCallback(() => {
    setEditorOpen(false)
    if (!addRequested) return
    const next: Record<string, string> = Object.fromEntries(searchParams.entries())
    delete next.add
    void navigate({ to: '/inventory', search: next as never, replace: true })
  }, [addRequested, navigate, searchParams])

  useEffect(() => {
    const nodeId = searchParams.get('node')
    if (!nodeId) return
    void navigate({ to: '/inventory/$nodeId', params: { nodeId }, search: { tab: 'overview' } })
  }, [navigate, searchParams])

  useEffect(() => {
    if (initialDefaultApplied.current || locationSearch || viewsQuery.isPending) return
    initialDefaultApplied.current = true
    const defaultView = savedViews.find((view) => view.is_default)
    if (defaultView) updateSearch({ ...defaultView.filters, view: defaultView.id, cursor: '' })
  }, [locationSearch, savedViews, updateSearch, viewsQuery.isPending])

  const saveView = useMutation({
    mutationFn: () =>
      api.request<SavedView>('/api/v1/views', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: viewName.trim(),
          filters: { ...filters, cursor: '' },
          is_default: makeDefault,
        }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: savedViewsKey })
      setSaveViewOpen(false)
      setViewName('')
      setMakeDefault(false)
      pushToast('ok', t('views.saved'))
    },
  })

  const setDefaultView = useMutation({
    mutationFn: (id: string) =>
      api.request<void>(`/api/v1/views/${encodeURIComponent(id)}/default`, { method: 'POST' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: savedViewsKey })
      pushToast('ok', t('views.defaultSet'))
    },
  })

  const deleteView = useMutation({
    mutationFn: (id: string) =>
      api.request<void>(`/api/v1/views/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: savedViewsKey })
      pushToast('ok', t('views.deleted'))
    },
  })

  const bulkMutation = useMutation({
    mutationFn: async (action: 'archive' | 'restore') => {
      const path = (node: InventoryNode) => `/api/v1/nodes/${encodeURIComponent(node.id)}/${action}`
      await Promise.all(
        selectedNodes.map((node) =>
          api.request<InventoryNode>(path(node), {
            method: 'POST',
            headers: { 'If-Match': versionEtag(node) },
          }),
        ),
      )
      return selectedNodes.length
    },
    onSuccess: async (count, action) => {
      await queryClient.invalidateQueries({ queryKey: inventoryQueryKey })
      setSelection({ search: locationSearch, ids: new Set() })
      setPendingBulk(null)
      pushToast(
        'ok',
        action === 'archive' ? t('bulk.archived', { count }) : t('bulk.restored', { count }),
      )
    },
    onError: () => pushToast('bad', t('form.saveFailed')),
  })

  const updateSelectedNodes = useMutation({
    mutationFn: async ({ kind, value }: { kind: 'tag' | 'zone'; value: string }) => {
      const results = await Promise.all(
        selectedNodes.map((node) =>
          api.requestWithMetadata<InventoryNode>(`/api/v1/nodes/${encodeURIComponent(node.id)}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'If-Match': versionEtag(node),
            },
            body: JSON.stringify(
              kind === 'tag' ? { tags: [...new Set([...node.tags, value])] } : { zone: value },
            ),
          }),
        ),
      )
      return { kind, count: results.length }
    },
    onSuccess: async ({ kind }) => {
      await queryClient.invalidateQueries({ queryKey: inventoryQueryKey })
      setSelection({ search: locationSearch, ids: new Set() })
      if (kind === 'tag') setTagValue('')
      if (kind === 'zone') setZoneValue('')
      pushToast('ok', kind === 'tag' ? t('bulk.tagsUpdated') : t('bulk.zoneUpdated'))
    },
    onError: () => pushToast('bad', t('form.saveFailed')),
  })

  const onVisibleColumns = useCallback((columns: string[]) => {
    setVisibleColumns((current) => (current.join(',') === columns.join(',') ? current : columns))
  }, [])

  const columns = useMemo<Column<InventoryNode>[]>(
    () => [
      {
        id: 'name',
        header: t('columns.name'),
        cell: (node) => (
          <>
            <Link
              className={styles.tableLink}
              to="/inventory/$nodeId"
              params={{ nodeId: node.id }}
              search={{ tab: 'overview' }}
            >
              {node.name}
            </Link>{' '}
            <Link
              className={styles.tableLink}
              to="/topology"
              search={{ focus: node.id }}
              aria-label={t('actions.openNodeOnMap', { name: node.name })}
            >
              {t('actions.openOnMap')}
            </Link>
          </>
        ),
        sortValue: (node) => node.name.toLowerCase(),
      },
      {
        id: 'type',
        header: t('columns.type'),
        cell: (node) => <NodeTypeIcon type={nodeType(node.type)} />,
        sortValue: (node) => typeLabel(node.type, t),
      },
      {
        id: 'zone',
        header: t('columns.zone'),
        cell: (node) => node.zone,
        sortValue: (node) => node.zone,
      },
      {
        id: 'status',
        header: t('columns.status'),
        cell: (node) => <StatusBadge status={node.status as StatusName} />,
        sortValue: (node) => statuses.indexOf(node.status),
      },
      {
        id: 'ips',
        header: t('columns.ips'),
        cell: (node) => <code>{node.ips.join(', ') || '—'}</code>,
        sortValue: (node) => node.primaryIp ?? '',
      },
      {
        id: 'identity',
        header: t('columns.identity'),
        cell: (node) => (
          <span className={styles.identity}>
            {[node.vendor, node.model].filter(Boolean).join(' ') || t('form.notIdentified')}
          </span>
        ),
        sortValue: (node) => `${node.vendor} ${node.model}`.toLowerCase(),
      },
      {
        id: 'tags',
        header: t('columns.tags'),
        cell: (node) => (
          <span className={styles.tags}>
            {node.tags.map((tag) => (
              <span className={styles.tag} key={tag}>
                {tag}
              </span>
            ))}
          </span>
        ),
        sortValue: (node) => node.tags.join(' '),
      },
    ],
    [t],
  )

  const sortState: SortState = { id: filters.sort, direction: filters.dir }
  const paging: TablePaging | undefined = nodesQuery.data
    ? {
        kind: 'cursor',
        hasPrevious: nodesQuery.data.previous_cursor !== null,
        hasNext: nodesQuery.data.next_cursor !== null,
        label: /^\d*$/.test(filters.cursor)
          ? t('table.range', {
              from: Number(filters.cursor || '0') + (nodesQuery.data.items.length ? 1 : 0),
              to: Number(filters.cursor || '0') + nodesQuery.data.items.length,
              total: nodesQuery.data.total,
            })
          : t('table.cursorRange', {
              count: nodesQuery.data.items.length,
              total: nodesQuery.data.total,
            }),
        onPrevious: () => updateSearch({ cursor: nodesQuery.data?.previous_cursor ?? '' }),
        onNext: () => updateSearch({ cursor: nodesQuery.data?.next_cursor ?? '' }),
      }
    : undefined

  const hasFilters = Boolean(
    filters.q || filters.zone || filters.type || filters.status || filters.tag || filters.archived,
  )
  const disabledSelections = !can('node.write')
  const emptyAction = (
    <div className={styles.emptyActions}>
      <Button variant="primary" disabledReason={writeHint} onClick={() => setEditorOpen(true)}>
        {t('actions.add')}
      </Button>
    </div>
  )

  function chooseView(value: string) {
    if (value.startsWith('quick:')) {
      const status = value.slice('quick:'.length)
      updateSearch({ status, view: '', cursor: '' })
      return
    }
    const view = savedViews.find((item) => item.id === value)
    if (view) updateSearch({ ...view.filters, view: view.id, cursor: '' })
  }

  function saveViewSubmit() {
    if (!viewName.trim()) return
    saveView.mutate()
  }

  function clearFilters() {
    updateSearch({
      q: '',
      zone: '',
      type: '',
      status: '',
      tag: '',
      archived: '',
      view: '',
      cursor: '',
    })
  }

  function renderChip(label: string, patch: Partial<InventoryFilters>, key: string) {
    return (
      <button
        type="button"
        className={styles.chip}
        key={key}
        onClick={() => updateSearch({ ...patch, cursor: '' })}
      >
        {t('filters.removeChip', { label })}
      </button>
    )
  }

  const chips = [
    filters.q ? renderChip(t('filters.chipSearch', { value: filters.q }), { q: '' }, 'q') : null,
    filters.zone
      ? renderChip(t('filters.chipZone', { value: filters.zone }), { zone: '' }, 'zone')
      : null,
    filters.type
      ? renderChip(
          t('filters.chipType', { value: typeLabel(filters.type, t) }),
          { type: '' },
          'type',
        )
      : null,
    filters.status
      ? renderChip(
          t('filters.chipStatus', { value: statusLabel(filters.status as NodeStatus, t) }),
          { status: '' },
          'status',
        )
      : null,
    filters.tag
      ? renderChip(t('filters.chipTag', { value: filters.tag }), { tag: '' }, 'tag')
      : null,
    filters.archived ? renderChip(t('filters.chipArchived'), { archived: '' }, 'archived') : null,
  ].filter(Boolean)

  return (
    <section className={styles.page} data-testid="inventory-page">
      <div className={styles.pageHead}>
        <div>
          <h1>{t('title')}</h1>
          <p className={styles.subhead}>{t('subtitle', { count: nodesQuery.data?.total ?? 0 })}</p>
        </div>
        <div className={styles.actions}>
          <Button
            disabledReason={writeHint}
            onClick={() => pushToast('info', t('actions.importUnavailable'))}
          >
            {t('actions.import')}
          </Button>
          <Button
            disabledReason={can('export') ? undefined : 'export'}
            onClick={() => {
              const params = {
                ...filters,
                sort:
                  filters.sort === 'identity'
                    ? 'vendor'
                    : filters.sort === 'ips'
                      ? 'ip'
                      : filters.sort,
              }
              void exportNodes(params, visibleColumns).catch(() =>
                pushToast('bad', t('form.saveFailed')),
              )
            }}
          >
            {t('actions.export')}
          </Button>
          <Button variant="primary" disabledReason={writeHint} onClick={() => setEditorOpen(true)}>
            {t('actions.add')}
          </Button>
        </div>
      </div>

      {!can('node.write') ? (
        <p role="status" className={styles.muted}>
          {t('permissions.requiresWrite')}
        </p>
      ) : null}

      <div className={styles.filters}>
        <div className={styles.search}>
          <span className={styles.searchIcon}>
            <Icon name="search" size={16} />
          </span>
          <Input
            type="search"
            aria-label={t('filters.search')}
            placeholder={t('filters.search')}
            value={filters.q}
            onChange={(event) => updateSearch({ q: event.target.value, cursor: '' })}
          />
        </div>
        <Select
          className={styles.filterSelect}
          aria-label={t('filters.zone')}
          value={filters.zone}
          options={[
            { value: '', label: t('filters.zone') },
            ...zones.map((zone) => ({ value: zone, label: zone })),
          ]}
          onChange={(event) => updateSearch({ zone: event.target.value, cursor: '' })}
        />
        <Select
          className={styles.filterSelect}
          aria-label={t('filters.type')}
          value={filters.type}
          options={[{ value: '', label: t('filters.type') }, ...typeIdsForFilters(t)]}
          onChange={(event) => updateSearch({ type: event.target.value, cursor: '' })}
        />
        <Select
          className={styles.filterSelect}
          aria-label={t('filters.status')}
          value={filters.status}
          options={[
            { value: '', label: t('filters.status') },
            ...statuses.map((status) => ({ value: status, label: statusLabel(status, t) })),
          ]}
          onChange={(event) => updateSearch({ status: event.target.value, cursor: '' })}
        />
        <Select
          className={styles.filterSelect}
          aria-label={t('filters.tag')}
          value={filters.tag}
          options={[
            { value: '', label: t('filters.tag') },
            ...[
              'backup',
              'core',
              'edge',
              'hypervisor',
              'jump-host',
              'monitoring',
              'office',
              'poe',
              'storage',
              'unidentified',
              'web',
            ].map((tag) => ({ value: tag, label: tag })),
          ]}
          onChange={(event) => updateSearch({ tag: event.target.value, cursor: '' })}
        />
        <Select
          aria-label={t('actions.savedViews')}
          value=""
          options={[
            { value: '', label: t('actions.savedViews') },
            ...quickViews.map((view) => ({
              value: `quick:${view.status}`,
              label: `${t('filters.quickViews')}: ${view.label}`,
            })),
            ...savedViews.map((view) => ({ value: view.id, label: view.name })),
          ]}
          onChange={(event) => chooseView(event.target.value)}
        />
        <Button size="sm" onClick={() => setSaveViewOpen(true)}>
          {t('actions.saveView')}
        </Button>
        <Button size="sm" onClick={() => setManageViewsOpen(true)}>
          {t('actions.manageViews')}
        </Button>
        <Checkbox
          label={t('filters.archived')}
          checked={filters.archived === 'true'}
          onChange={(checked) => updateSearch({ archived: checked ? 'true' : '', cursor: '' })}
        />
      </div>

      {chips.length ? (
        <div className={styles.filterChips} aria-label={t('filters.active')}>
          {chips}
        </div>
      ) : null}

      {selected.size > 0 ? (
        <div
          className={styles.bulkBar}
          role="region"
          aria-label={t('bulk.selected', { count: selected.size })}
        >
          <span className={styles.bulkCount}>{t('bulk.selected', { count: selected.size })}</span>
          <Input
            className={styles.tagInput}
            aria-label={t('bulk.tagLabel')}
            placeholder={t('bulk.tagPlaceholder')}
            value={tagValue}
            onChange={(event) => setTagValue(event.target.value)}
          />
          <Button
            size="sm"
            disabledReason={writeHint ?? (!tagValue.trim() ? t('bulk.tagPlaceholder') : undefined)}
            onClick={() => updateSelectedNodes.mutate({ kind: 'tag', value: tagValue.trim() })}
          >
            {t('actions.updateTags')}
          </Button>
          <Select
            className={styles.inlineSelect}
            aria-label={t('bulk.zoneLabel')}
            value={zoneValue}
            options={[
              { value: '', label: t('bulk.zoneLabel') },
              ...zones.map((zone) => ({ value: zone, label: zone })),
            ]}
            onChange={(event) => setZoneValue(event.target.value)}
          />
          <Button
            size="sm"
            disabledReason={writeHint ?? (!zoneValue ? t('bulk.zoneLabel') : undefined)}
            onClick={() => updateSelectedNodes.mutate({ kind: 'zone', value: zoneValue })}
          >
            {t('actions.moveZone')}
          </Button>
          <Button
            size="sm"
            variant="danger"
            disabledReason={writeHint}
            onClick={() => setPendingBulk(filters.archived === 'true' ? 'restore' : 'archive')}
          >
            {filters.archived === 'true' ? t('actions.restore') : t('actions.archive')}
          </Button>
        </div>
      ) : null}

      <DataTable
        tableId="inventory"
        caption={t('title')}
        columns={columns}
        rows={currentNodes}
        getRowId={(node) => node.id}
        rowLabel={(node) => node.name}
        state={
          nodesQuery.isPending
            ? 'loading'
            : nodesQuery.isError
              ? 'error'
              : currentNodes.length === 0
                ? hasFilters
                  ? 'filtered'
                  : 'empty'
                : 'ready'
        }
        error={nodesQuery.error}
        onRetry={() => void nodesQuery.refetch()}
        onClearFilters={clearFilters}
        emptyTitle={t('empty.title')}
        emptyText={t('empty.text')}
        emptyAction={emptyAction}
        filteredTitle={t('empty.filteredTitle')}
        filteredText={t('empty.filteredText')}
        paging={paging}
        selected={selected}
        onSelectedChange={(ids) => setSelection({ search: locationSearch, ids })}
        selectionDisabled={disabledSelections}
        sort={sortState}
        onSortChange={(sort) =>
          updateSearch({ sort: sort?.id ?? 'name', dir: sort?.direction ?? 'asc', cursor: '' })
        }
        onVisibleColumnsChange={onVisibleColumns}
      />

      {editorOpen || addRequested ? (
        <NodeEditorDialog open canAddCatalogEntry={can('catalog.write')} onClose={closeEditor} />
      ) : null}

      <Dialog
        open={saveViewOpen}
        title={t('actions.saveView')}
        onClose={() => setSaveViewOpen(false)}
        footer={
          <>
            <Button onClick={() => setSaveViewOpen(false)}>{t('actions.cancel')}</Button>
            <Button
              variant="primary"
              loading={saveView.isPending}
              disabled={!viewName.trim()}
              onClick={saveViewSubmit}
            >
              {t('actions.saveView')}
            </Button>
          </>
        }
      >
        <Field label={t('views.nameLabel')}>
          <Input
            data-dialog-autofocus
            value={viewName}
            placeholder={t('views.namePlaceholder')}
            onChange={(event) => setViewName(event.target.value)}
          />
        </Field>
        <Checkbox label={t('views.defaultLabel')} checked={makeDefault} onChange={setMakeDefault} />
      </Dialog>

      <Dialog
        open={manageViewsOpen}
        title={t('actions.manageViews')}
        onClose={() => setManageViewsOpen(false)}
      >
        {savedViews.length ? (
          savedViews.map((view) => (
            <div className={styles.cardHeader} key={view.id}>
              <span>
                {view.name}
                {view.is_default ? ` · ${t('views.defaultBadge')}` : ''}
              </span>
              {!view.is_default ? (
                <Button size="sm" onClick={() => setDefaultView.mutate(view.id)}>
                  {t('actions.setDefault')}
                </Button>
              ) : null}
              <Button size="sm" variant="danger" onClick={() => deleteView.mutate(view.id)}>
                {t('actions.deleteView')}
              </Button>
            </div>
          ))
        ) : (
          <p>{t('views.empty')}</p>
        )}
      </Dialog>

      <ConfirmDialog
        open={pendingBulk !== null}
        title={
          pendingBulk === 'restore'
            ? t('bulk.restoreTitle', { count: selected.size })
            : t('bulk.archiveTitle', { count: selected.size })
        }
        text={pendingBulk === 'restore' ? t('bulk.restoreText') : t('bulk.archiveText')}
        confirmLabel={
          pendingBulk === 'restore' ? t('actions.confirmRestore') : t('actions.confirmArchive')
        }
        danger={pendingBulk === 'archive'}
        onClose={() => setPendingBulk(null)}
        onConfirm={() => {
          if (pendingBulk) bulkMutation.mutate(pendingBulk)
        }}
      />
    </section>
  )
}

function typeIdsForFilters(t: (key: `ui:nodeType.${UiNodeType}`) => string) {
  const types: UiNodeType[] = [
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
  return types.map((type) => ({ value: type, label: t(`ui:nodeType.${type}`) }))
}
