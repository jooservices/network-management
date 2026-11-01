import '@xyflow/react/dist/style.css'
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ConnectionMode,
  MiniMap,
  ReactFlow,
  useReactFlow,
  useStore,
  type EdgeMouseHandler,
  type NodeChange,
  type NodeMouseHandler,
  type OnConnect,
} from '@xyflow/react'
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { TopoPosition } from '../api'
import { LOW_DETAIL_ZOOM, type FlowEdge, type FlowNode } from '../model'
import { CanvasActionsContext } from './context'
import { DeviceNode } from './DeviceNode'
import { exportMap, type ExportKind } from './exportImage'
import { GroupNode } from './GroupNode'
import { LinkEdge } from './LinkEdge'
import styles from './canvas.module.css'

const nodeTypes = { device: DeviceNode, zone: GroupNode }
const edgeTypes = { link: LinkEdge }
const PAN_STEP = 60
const MOVE_STEP = 10
const FOCUSABLE_EDGE_LIMIT = 400

export type CanvasHandle = {
  fit: () => void
  zoomIn: () => void
  zoomOut: () => void
  centerOn: (id: string) => void
  exportImage: (kind: ExportKind) => Promise<void>
  focusCanvas: () => void
}

export type CanvasProps = {
  nodes: FlowNode[]
  edges: FlowEdge[]
  draggable: boolean
  editMode: boolean
  label: string
  handle: Ref<CanvasHandle>
  onActivateNode: (id: string) => void
  onOpenLink: (id: string) => void
  onLinkMenu: (id: string, x: number, y: number) => void
  onConnectNodes: (a: string, b: string) => void
  onMoveNode: (id: string, position: TopoPosition) => void
  onToggleGroup: (name: string) => void
  onEscape: () => void
}

export function TopologyCanvas(props: CanvasProps) {
  const { t } = useTranslation('topology')
  const flow = useReactFlow()
  const rootRef = useRef<HTMLDivElement>(null)
  const [nodes, setNodes] = useState<FlowNode[]>(props.nodes)
  const [source, setSource] = useState(props.nodes)
  const userMoved = useRef(false)
  const lowDetail = useStore((state) => state.transform[2] < LOW_DETAIL_ZOOM)

  if (source !== props.nodes) {
    setSource(props.nodes)
    setNodes(props.nodes)
  }

  const actions = useMemo(() => ({ toggleGroup: props.onToggleGroup }), [props.onToggleGroup])

  // Until the person pans or zooms, the map keeps fitting the window when it is resized.
  useEffect(() => {
    let timer = 0
    const refit = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (!userMoved.current) void flow.fitView({ padding: 0.1, duration: 0 })
      }, 150)
    }
    window.addEventListener('resize', refit)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('resize', refit)
    }
  }, [flow])

  // A new arrangement (first layout, grouping change, layout applied) is fitted once React Flow has measured it,
  // unless the person has already panned or zoomed. Status updates keep the same arrangement and do not refit.
  const arrangement = props.nodes.map((n) => `${n.id}@${n.position.x},${n.position.y}`).join('|')
  useEffect(() => {
    if (userMoved.current) return
    const frame = window.requestAnimationFrame(() => {
      if (!userMoved.current) void flow.fitView({ padding: 0.1, duration: 0 })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [arrangement, flow])

  useImperativeHandle(
    props.handle,
    () => ({
      fit: () => {
        userMoved.current = false
        void flow.fitView({ padding: 0.1, duration: 0 })
      },
      zoomIn: () => {
        userMoved.current = true
        void flow.zoomIn({ duration: 0 })
      },
      zoomOut: () => {
        userMoved.current = true
        void flow.zoomOut({ duration: 0 })
      },
      centerOn: (id: string) => {
        const target = flow.getNode(id)
        if (!target) return
        userMoved.current = true
        const width = target.measured?.width ?? target.initialWidth ?? 0
        const height = target.measured?.height ?? target.initialHeight ?? 0
        void flow.setCenter(target.position.x + width / 2, target.position.y + height / 2, {
          zoom: Math.max(flow.getZoom(), 0.9),
          duration: 0,
        })
      },
      exportImage: async (kind: ExportKind) => {
        if (rootRef.current) await exportMap(rootRef.current, flow.getNodes(), kind)
      },
      focusCanvas: () => rootRef.current?.focus(),
    }),
    [flow],
  )

  const onNodesChange = useCallback((changes: NodeChange<FlowNode>[]) => {
    const kept = changes.filter((change) => change.type !== 'select')
    if (kept.length === 0) return
    setNodes((current) => applyNodeChanges(kept, current))
  }, [])

  const onNodeClick: NodeMouseHandler<FlowNode> = (_event, node) => {
    if (node.type === 'device') props.onActivateNode(node.id)
  }
  const onEdgeClick: EdgeMouseHandler<FlowEdge> = (_event, edge) => {
    if (edge.data?.link) props.onOpenLink(edge.id)
  }
  const onEdgeContextMenu: EdgeMouseHandler<FlowEdge> = (event, edge) => {
    if (!edge.data?.link) return
    event.preventDefault()
    props.onLinkMenu(edge.id, event.clientX, event.clientY)
  }
  const onConnect: OnConnect = (connection) => {
    if (connection.source && connection.target && connection.source !== connection.target) {
      props.onConnectNodes(connection.source, connection.target)
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    const nodeElement = target.closest<HTMLElement>('.react-flow__node')
    const edgeElement = target.closest<HTMLElement>('.react-flow__edge')
    if (target.closest('button, input, select, textarea, a') && !nodeElement) return
    if (event.key === 'Escape') {
      props.onEscape()
      return
    }
    if (edgeElement && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault()
      const id = edgeElement.dataset.id
      const rect = edgeElement.getBoundingClientRect()
      if (id) props.onLinkMenu(id, rect.left + rect.width / 2, rect.top + rect.height / 2)
      return
    }
    if (edgeElement && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      const id = edgeElement.dataset.id
      if (id) props.onOpenLink(id)
      return
    }
    if (nodeElement && target === nodeElement) {
      const id = nodeElement.dataset.id
      if (id && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault()
        if (flow.getNode(id)?.type === 'device') props.onActivateNode(id)
        return
      }
      if (id && event.altKey && event.key.startsWith('Arrow') && props.draggable) {
        event.preventDefault()
        const current = flow.getNode(id)
        if (!current || current.type !== 'device') return
        const step = event.shiftKey ? MOVE_STEP * 4 : MOVE_STEP
        const position = {
          x:
            current.position.x +
            (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
          y:
            current.position.y +
            (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0),
        }
        userMoved.current = true
        setNodes((list) => list.map((item) => (item.id === id ? { ...item, position } : item)))
        props.onMoveNode(id, position)
        return
      }
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    userMoved.current = true
    const view = flow.getViewport()
    const pan = (dx: number, dy: number) => {
      event.preventDefault()
      void flow.setViewport({ ...view, x: view.x + dx, y: view.y + dy }, { duration: 0 })
    }
    if (event.key === 'ArrowLeft') pan(PAN_STEP, 0)
    else if (event.key === 'ArrowRight') pan(-PAN_STEP, 0)
    else if (event.key === 'ArrowUp') pan(0, PAN_STEP)
    else if (event.key === 'ArrowDown') pan(0, -PAN_STEP)
    else if (event.key === '+' || event.key === '=') void flow.zoomIn({ duration: 0 })
    else if (event.key === '-') void flow.zoomOut({ duration: 0 })
    else if (event.key === '0') {
      userMoved.current = false
      void flow.fitView({ padding: 0.1, duration: 0 })
    }
  }

  return (
    <CanvasActionsContext.Provider value={actions}>
      <div
        ref={rootRef}
        className={`${styles.flow} ${lowDetail ? styles.lowDetail : ''}`}
        role="group"
        aria-label={props.label}
        aria-describedby="topology-keys"
        tabIndex={0}
        onKeyDown={onKeyDown}
        data-testid="topology-canvas"
      >
        <ReactFlow<FlowNode, FlowEdge>
          nodes={nodes}
          edges={props.edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={onNodeClick}
          onEdgeClick={onEdgeClick}
          onEdgeContextMenu={onEdgeContextMenu}
          onConnect={onConnect}
          onPaneClick={props.onEscape}
          onMoveStart={(event) => {
            if (event) userMoved.current = true
          }}
          onNodeDragStop={(_event, node) => {
            if (node.type !== 'device') return
            userMoved.current = true
            props.onMoveNode(node.id, node.position)
          }}
          nodesDraggable={props.draggable && !props.editMode}
          nodesConnectable={props.editMode}
          nodesFocusable
          edgesFocusable={props.edges.length <= FOCUSABLE_EDGE_LIMIT}
          elementsSelectable={false}
          connectionMode={ConnectionMode.Loose}
          onlyRenderVisibleElements
          disableKeyboardA11y
          minZoom={0.05}
          maxZoom={2.5}
          fitView
          fitViewOptions={{ padding: 0.1 }}
          deleteKeyCode={null}
          selectionKeyCode={null}
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--border)" />
          <MiniMap
            pannable
            zoomable
            ariaLabel={t('canvas.minimap')}
            nodeColor={minimapColor}
            maskColor="var(--xy-minimap-mask-background-color)"
          />
        </ReactFlow>
      </div>
    </CanvasActionsContext.Provider>
  )
}

function minimapColor(node: FlowNode): string {
  return node.type === 'zone' ? 'var(--border)' : 'var(--accent)'
}
