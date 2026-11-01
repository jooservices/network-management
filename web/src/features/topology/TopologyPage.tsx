import { ReactFlowProvider } from '@xyflow/react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { usePermissions } from '@/app/permissions'
import { Button } from '@/ui/form/Button'
import { Select } from '@/ui/form/Select'
import { Switch } from '@/ui/form/Switch'
import { pushToast } from '@/ui/errors/toast'
import { ConfirmDialog } from '@/ui/overlay/Dialog'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { NoPermission } from '@/ui/state/NoPermission'
import {
  deleteLink,
  fetchGraph,
  fetchNeighbours,
  graphKey,
  graphKeyRoot,
  patchLink,
  setNodePosition,
  type GroupBy,
  type SearchHit,
  type TopoGraph,
  type TopoLink,
  type TopoPath,
  type TopoPosition,
} from './api'
import { Legend } from './canvas/Legend'
import { TopologyCanvas, type CanvasHandle } from './canvas/TopologyCanvas'
import { EdgeMenu } from './edit/EdgeMenu'
import { linkErrorText } from './edit/linkErrors'
import { NewLinkDialog } from './edit/NewLinkDialog'
import { PlaceholderDialog } from './edit/PlaceholderDialog'
import { LayoutsDialog } from './layouts/LayoutsDialog'
import { computeLayout } from './layout/layoutClient'
import { useLiveStatus } from './live'
import { ListView } from './ListView'
import { buildFlow, initialCollapsed, resolvePositions, type Highlight } from './model'
import { PathPanel } from './navigate/PathPanel'
import { SearchBox } from './navigate/SearchBox'
import { SidePanel, type LinkAction, type Selection } from './panel/SidePanel'
import styles from './topology.module.css'

type Mode = 'physical' | 'logical'

export function TopologyPage() {
  const { can, isLoading } = usePermissions()
  const { t } = useTranslation('topology')
  if (isLoading) return null
  if (!can('node.read')) {
    return (
      <article className={styles.page}>
        <h1>{t('title')}</h1>
        <NoPermission permission="node.read" />
      </article>
    )
  }
  return (
    <ReactFlowProvider>
      <Workspace />
    </ReactFlowProvider>
  )
}

function Workspace() {
  const { t } = useTranslation('topology')
  const { can } = usePermissions()
  const queryClient = useQueryClient()
  const router = useRouter()
  const search = useRouterState({ select: (state) => state.location.search }) as Record<
    string,
    unknown
  >
  const canvas = useRef<CanvasHandle>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const saveTimers = useRef(new Map<string, number>())

  const [group, setGroup] = useState<GroupBy>('zone')
  const [mode, setMode] = useState<Mode>('physical')
  const [showHidden, setShowHidden] = useState(false)
  const [view, setView] = useState<'map' | 'list'>('map')
  const [legend, setLegend] = useState(false)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [editMode, setEditMode] = useState(false)
  const [linkFrom, setLinkFrom] = useState<string | null>(null)
  const [newLink, setNewLink] = useState<{ a: string; b: string } | null>(null)
  const [placeholderOpen, setPlaceholderOpen] = useState(false)
  const [layoutsOpen, setLayoutsOpen] = useState(false)
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<TopoLink | null>(null)
  const [overrides, setOverrides] = useState<Record<string, TopoPosition>>({})
  const [auto, setAuto] = useState<Record<string, TopoPosition>>({})
  const [ignoreSaved, setIgnoreSaved] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [focus, setFocus] = useState<{ id: string; depth: number } | null>(null)
  const [pathOpen, setPathOpen] = useState(false)
  const [pathFrom, setPathFrom] = useState<string | null>(null)
  const [path, setPath] = useState<TopoPath | null>(null)
  const [found, setFound] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)

  useLiveStatus()

  const graphQuery = useQuery({
    queryKey: graphKey(group, showHidden),
    queryFn: () => fetchGraph(group, showHidden),
    retry: false,
    placeholderData: (previous) => previous,
  })
  const graph: TopoGraph | undefined = graphQuery.data
  const grouped = group !== 'none'
  const canEditLinks = can('link.write')
  const canMove = can('node.write') && mode === 'physical'

  const neighbours = useQuery({
    queryKey: ['topology', 'neighbours', focus?.id, focus?.depth],
    queryFn: () => fetchNeighbours(focus?.id ?? '', focus?.depth ?? 1),
    enabled: focus !== null,
    retry: false,
    placeholderData: (previous) => previous,
  })

  // First load of a graph (or a change of grouping): large maps start collapsed.
  const layoutKey = useMemo(
    () =>
      graph
        ? `${mode}|${group}|${ignoreSaved}|${graph.nodes.length}|${graph.nodes.map((n) => `${n.id}:${n.group}:${n.position ? 1 : 0}`).join(',')}`
        : '',
    [graph, mode, group, ignoreSaved],
  )
  const collapseKey = graph ? `${group}|${graph.nodes.length > 500}` : ''
  const [seenCollapseKey, setSeenCollapseKey] = useState('')
  if (graph && seenCollapseKey !== collapseKey) {
    // Only the grouping and the size class reset collapse; live updates must not.
    setSeenCollapseKey(collapseKey)
    setCollapsed(initialCollapsed(graph, grouped))
  }

  useEffect(() => {
    if (!graph) return
    let live = true
    const needsAuto = ignoreSaved || mode === 'logical' || graph.nodes.some((n) => !n.position)
    if (!needsAuto) return
    void computeLayout(graph, mode === 'physical' ? 'layered' : 'force').then((positions) => {
      if (live) {
        setAuto(positions)
        window.setTimeout(() => canvas.current?.fit(), 0)
      }
    })
    return () => {
      live = false
    }
    // The key captures everything about the graph that changes a layout.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey])

  const positions = useMemo(() => {
    if (!graph) return {}
    const base =
      ignoreSaved || mode === 'logical'
        ? { ...graph, nodes: graph.nodes.map((n) => ({ ...n, position: null })) }
        : graph
    return resolvePositions(base, mode === 'physical' ? overrides : {}, auto)
  }, [graph, overrides, auto, mode, ignoreSaved])

  const highlight: Highlight | null = useMemo(() => {
    if (path && path.nodes.length > 0) {
      return { nodes: new Set(path.nodes), links: new Set(path.links) }
    }
    if (focus && neighbours.data) {
      return {
        nodes: new Set(neighbours.data.nodes.map((n) => n.id)),
        links: new Set(neighbours.data.links.map((l) => l.id)),
      }
    }
    return null
  }, [path, focus, neighbours.data])

  const flow = useMemo(
    () =>
      graph
        ? buildFlow({
            graph,
            positions,
            collapsed,
            highlight,
            selectedNode: selection?.kind === 'node' ? selection.id : null,
            selectedLink: selection?.kind === 'link' ? selection.id : null,
            foundId: found,
            linkFrom,
            grouped,
            connectable: editMode && canEditLinks,
          })
        : { nodes: [], edges: [] },
    [
      graph,
      positions,
      collapsed,
      highlight,
      selection,
      found,
      linkFrom,
      grouped,
      editMode,
      canEditLinks,
    ],
  )

  const closePanel = useCallback(() => {
    setSelection(null)
    window.setTimeout(() => canvas.current?.focusCanvas(), 0)
  }, [])

  const openNode = useCallback((id: string) => setSelection({ kind: 'node', id }), [])

  const revealNode = useCallback(
    (id: string) => {
      const target = graph?.nodes.find((n) => n.id === id)
      if (!target) {
        pushToast('info', t('search.notOnMap'))
        return
      }
      setCollapsed((current) => {
        if (!current.has(target.group)) return current
        const next = new Set(current)
        next.delete(target.group)
        return next
      })
      setFound(id)
      setSelection({ kind: 'node', id })
      window.setTimeout(() => canvas.current?.centerOn(id), 80)
    },
    [graph, t],
  )

  // Entry point from the inventory: /topology?focus=<nodeId>.
  const focusParam = search.focus === undefined ? null : String(search.focus)
  const handledFocus = useRef<string | null>(null)
  useEffect(() => {
    if (graph && focusParam && handledFocus.current !== focusParam) {
      handledFocus.current = focusParam
      revealNode(focusParam)
    }
  }, [graph, focusParam, revealNode])

  // Ctrl+F belongs to the map search while this page is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInput.current?.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    const timers = saveTimers.current
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [])

  const savePosition = useMutation({
    mutationFn: ({ id, position }: { id: string; position: TopoPosition }) =>
      setNodePosition(id, position),
    onError: (error) => pushToast('error', linkErrorText(t, error)),
  })

  const moveNode = useCallback(
    (id: string, position: TopoPosition) => {
      const rounded = { x: Math.round(position.x), y: Math.round(position.y) }
      setOverrides((current) => ({ ...current, [id]: rounded }))
      if (!canMove) return
      const timers = saveTimers.current
      window.clearTimeout(timers.get(id))
      timers.set(
        id,
        window.setTimeout(() => {
          timers.delete(id)
          savePosition.mutate({ id, position: rounded })
        }, 350),
      )
    },
    [canMove, savePosition],
  )

  const linkMutation = useMutation({
    mutationFn: async ({ link, action }: { link: TopoLink; action: LinkAction }) => {
      switch (action) {
        case 'confirm':
          return patchLink(link.id, { confirmed: true })
        case 'lock':
        case 'unlock':
          return patchLink(link.id, { locked: action === 'lock' })
        case 'hide':
        case 'unhide':
          return patchLink(link.id, { hidden: action === 'hide' })
        case 'delete':
          return deleteLink(link.id)
      }
    },
    onSuccess: async (_result, { action }) => {
      await queryClient.invalidateQueries({ queryKey: graphKeyRoot })
      await queryClient.invalidateQueries({ queryKey: ['topology', 'link'] })
      pushToast('success', t(`toast.${action}`))
      if (action === 'delete') closePanel()
    },
    onError: (error) => pushToast('error', linkErrorText(t, error)),
  })

  function onLinkAction(link: TopoLink, action: LinkAction) {
    if (action === 'delete') setConfirmDelete(link)
    else linkMutation.mutate({ link, action })
  }

  function activateNode(id: string) {
    if (editMode && canEditLinks) {
      if (!linkFrom) setLinkFrom(id)
      else if (linkFrom === id) setLinkFrom(null)
      else {
        setNewLink({ a: linkFrom, b: id })
        setLinkFrom(null)
      }
      return
    }
    openNode(id)
  }

  function toggleGroup(name: string) {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  function resetLayout() {
    setOverrides({})
    setIgnoreSaved(true)
    pushToast('info', t('toast.reset'))
  }

  async function runExport(kind: 'png' | 'svg') {
    setExporting(true)
    try {
      await canvas.current?.exportImage(kind)
      pushToast('success', t('toast.exported', { kind: kind.toUpperCase() }))
    } catch {
      pushToast('error', t('toast.exportFailed'))
    } finally {
      setExporting(false)
    }
  }

  function onSearchPick(hit: SearchHit) {
    setFocus(null)
    revealNode(hit.id)
  }

  const currentPositions = useMemo(() => {
    const out: Record<string, TopoPosition> = {}
    graph?.nodes.forEach((n) => {
      const p = positions[n.id]
      if (p) out[n.id] = { x: Math.round(p.x), y: Math.round(p.y) }
    })
    return out
  }, [graph, positions])

  const menuLink = menu ? graph?.links.find((l) => l.id === menu.id) : undefined
  const focusName = focus ? graph?.nodes.find((n) => n.id === focus.id)?.name : undefined
  const zones = useMemo(() => [...new Set(graph?.nodes.map((n) => n.zone) ?? [])], [graph])

  let body
  if (graphQuery.isPending) {
    body = (
      <div className={styles.skeleton} role="status" aria-busy="true">
        <span className="sr-only">{t('loading')}</span>
        <span className={`skeleton ${styles.skeletonBlock}`} />
      </div>
    )
  } else if (graphQuery.isError && !graph) {
    body = <ErrorState error={graphQuery.error} onRetry={() => void graphQuery.refetch()} />
  } else if (graph && graph.nodes.length === 0) {
    body = (
      <EmptyState
        icon="box"
        title={t('empty.title')}
        text={t('empty.text')}
        action={
          <Button variant="primary" onClick={() => void router.navigate({ to: '/discovery' })}>
            {t('empty.action')}
          </Button>
        }
      />
    )
  } else if (graph && view === 'list') {
    body = (
      <ListView
        graph={graph}
        onSelectNode={openNode}
        onSelectLink={(id) => setSelection({ kind: 'link', id })}
      />
    )
  } else if (graph) {
    body = (
      <TopologyCanvas
        handle={canvas}
        nodes={flow.nodes}
        edges={flow.edges}
        label={t('canvas.label')}
        draggable={canMove}
        editMode={editMode && canEditLinks}
        onActivateNode={activateNode}
        onOpenLink={(id) => setSelection({ kind: 'link', id })}
        onLinkMenu={(id, x, y) => setMenu({ id, x, y })}
        onConnectNodes={(a, b) => setNewLink({ a, b })}
        onMoveNode={moveNode}
        onToggleGroup={toggleGroup}
        onEscape={() => {
          if (linkFrom) setLinkFrom(null)
          else if (selection) closePanel()
          else if (found) setFound(null)
        }}
      />
    )
  }

  const hasMap = graph !== undefined && graph.nodes.length > 0
  return (
    <article className={styles.page}>
      <header className={styles.head}>
        <h1>{t('title')}</h1>
        <p className={styles.intro}>{t('intro')}</p>
      </header>

      {hasMap ? (
        <div className={styles.tools} role="toolbar" aria-label={t('toolbar.label')}>
          <SearchBox inputRef={searchInput} onPick={onSearchPick} />
          <div className={styles.group} role="group" aria-label={t('toolbar.view')}>
            {(['physical', 'logical'] as const).map((item) => (
              <Button
                key={item}
                size="sm"
                variant="ghost"
                aria-pressed={mode === item}
                className={mode === item ? styles.on : undefined}
                onClick={() => setMode(item)}
              >
                {t(`mode.${item}`)}
              </Button>
            ))}
          </div>
          <label className={styles.groupBy}>
            <span>{t('toolbar.groupBy')}</span>
            <Select
              value={group}
              onChange={(event) => setGroup(event.target.value as GroupBy)}
              options={(['zone', 'location', 'none'] as const).map((item) => ({
                value: item,
                label: t(`groupBy.${item}`),
              }))}
            />
          </label>
          <div className={styles.group} role="group" aria-label={t('toolbar.edit')}>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={editMode}
              className={editMode ? styles.on : undefined}
              disabledReason={canEditLinks ? undefined : 'link.write'}
              onClick={() => {
                setEditMode((value) => !value)
                setLinkFrom(null)
              }}
            >
              {t('toolbar.editLinks')}
            </Button>
            {editMode && canEditLinks ? (
              <Button size="sm" variant="ghost" onClick={() => setPlaceholderOpen(true)}>
                {t('toolbar.placeholder')}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={pathOpen}
              className={pathOpen ? styles.on : undefined}
              onClick={() => setPathOpen((value) => !value)}
            >
              {t('toolbar.path')}
            </Button>
          </div>
          <div className={styles.group} role="group" aria-label={t('toolbar.layout')}>
            <Button size="sm" variant="ghost" onClick={() => setLayoutsOpen(true)}>
              {t('toolbar.layouts')}
            </Button>
            <Button size="sm" variant="ghost" onClick={resetLayout}>
              {t('toolbar.reset')}
            </Button>
          </div>
          <div className={styles.group} role="group" aria-label={t('toolbar.zoom')}>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => canvas.current?.zoomOut()}
              disabled={view === 'list'}
            >
              {t('toolbar.zoomOut')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => canvas.current?.zoomIn()}
              disabled={view === 'list'}
            >
              {t('toolbar.zoomIn')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => canvas.current?.fit()}
              disabled={view === 'list'}
            >
              {t('toolbar.fit')}
            </Button>
          </div>
          <div className={styles.group} role="group" aria-label={t('toolbar.export')}>
            <Button
              size="sm"
              variant="ghost"
              loading={exporting}
              disabled={view === 'list'}
              disabledReason={can('export') ? undefined : 'export'}
              onClick={() => void runExport('png')}
            >
              {t('toolbar.png')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={view === 'list' || exporting}
              disabledReason={can('export') ? undefined : 'export'}
              onClick={() => void runExport('svg')}
            >
              {t('toolbar.svg')}
            </Button>
          </div>
          <Switch label={t('toolbar.showHidden')} checked={showHidden} onChange={setShowHidden} />
          <div className={styles.group} role="group" aria-label={t('toolbar.display')}>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={view === 'list'}
              className={view === 'list' ? styles.on : undefined}
              onClick={() => setView((value) => (value === 'map' ? 'list' : 'map'))}
            >
              {view === 'list' ? t('toolbar.showMap') : t('toolbar.showList')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-pressed={legend}
              className={legend ? styles.on : undefined}
              onClick={() => setLegend((value) => !value)}
            >
              {t('toolbar.legend')}
            </Button>
          </div>
        </div>
      ) : null}

      {hasMap && graphQuery.isError ? (
        <div role="alert" className={styles.banner}>
          <span>{t('refreshFailed')}</span>
          <Button size="sm" onClick={() => void graphQuery.refetch()}>
            {t('retry')}
          </Button>
        </div>
      ) : null}

      <div className={styles.status}>
        <span role="status">
          {focus && focusName
            ? t('status.focus', { name: focusName, depth: focus.depth })
            : graph
              ? t('status.counts', { devices: graph.nodes.length, links: graph.links.length })
              : ''}
        </span>
        <span role="status">
          {editMode && canEditLinks
            ? linkFrom
              ? t('status.linkSecond', {
                  name: graph?.nodes.find((n) => n.id === linkFrom)?.name ?? '',
                })
              : t('status.linkFirst')
            : ''}
        </span>
      </div>
      <p id="topology-keys" className="sr-only">
        {t('keys.summary')}
      </p>

      {focus && hasMap ? (
        <div className={styles.focusBar}>
          <label>
            <span>{t('focus.hops', { count: focus.depth })}</span>
            <input
              type="range"
              min={1}
              max={3}
              step={1}
              value={focus.depth}
              aria-valuetext={t('focus.hops', { count: focus.depth })}
              onChange={(event) => setFocus({ id: focus.id, depth: Number(event.target.value) })}
            />
          </label>
          {neighbours.isError ? (
            <span role="alert">
              {t('focus.error')}{' '}
              <Button size="sm" onClick={() => void neighbours.refetch()}>
                {t('retry')}
              </Button>
            </span>
          ) : null}
          <Button size="sm" onClick={() => setFocus(null)}>
            {t('focus.clear')}
          </Button>
        </div>
      ) : null}

      {pathOpen && graph ? (
        <PathPanel
          key={pathFrom ?? 'none'}
          graph={graph}
          initialFrom={pathFrom}
          onPath={setPath}
          onClose={() => {
            setPathOpen(false)
            setPath(null)
          }}
        />
      ) : null}

      <div className={styles.stage} data-panel={selection ? 'open' : 'closed'}>
        <div className={styles.canvasWrap} data-view={view}>
          {body}
          {legend && hasMap ? <Legend /> : null}
        </div>
        {selection && graph ? (
          <SidePanel
            selection={selection}
            graph={graph}
            canEdit={canEditLinks}
            busy={linkMutation.isPending}
            onClose={closePanel}
            onSelectNode={revealNode}
            onOpenDevice={(id) => router.history.push(`/inventory/${encodeURIComponent(id)}`)}
            onFocus={(id) => {
              setPath(null)
              setFocus({ id, depth: 1 })
            }}
            onPathFrom={(id) => {
              setPathFrom(id)
              setPathOpen(true)
            }}
            onLinkAction={onLinkAction}
          />
        ) : null}
      </div>

      {menu && menuLink ? (
        <EdgeMenu
          link={menuLink}
          x={menu.x}
          y={menu.y}
          canEdit={canEditLinks}
          onAction={onLinkAction}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {newLink && graph ? (
        <NewLinkDialog a={newLink.a} b={newLink.b} graph={graph} onClose={() => setNewLink(null)} />
      ) : null}
      {placeholderOpen ? (
        <PlaceholderDialog
          zones={zones}
          onClose={() => setPlaceholderOpen(false)}
          onCreated={(node) => setFound(node.id)}
        />
      ) : null}
      {layoutsOpen ? (
        <LayoutsDialog
          current={currentPositions}
          canApply={can('node.write')}
          onClose={() => setLayoutsOpen(false)}
          onApplied={(applied) => {
            setIgnoreSaved(false)
            setOverrides(applied)
            window.setTimeout(() => canvas.current?.fit(), 50)
          }}
        />
      ) : null}
      <ConfirmDialog
        open={confirmDelete !== null}
        danger
        title={t('confirmDelete.title')}
        text={t('confirmDelete.text')}
        confirmLabel={t('action.delete')}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) linkMutation.mutate({ link: confirmDelete, action: 'delete' })
          setConfirmDelete(null)
        }}
      />
    </article>
  )
}
