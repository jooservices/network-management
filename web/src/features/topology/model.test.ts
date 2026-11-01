import { describe, expect, it } from 'vitest'
import {
  buildFlow,
  gridLayout,
  initialCollapsed,
  linkStyle,
  makeFixtureGraph,
  patchNodeStatus,
  resolvePositions,
  worstStatus,
} from './model'
import type { TopoLink } from './api'

describe('worstStatus', () => {
  it('ranks offline above degraded above unknown above maintenance above online', () => {
    expect(worstStatus(['online', 'maintenance'])).toBe('maintenance')
    expect(worstStatus(['online', 'degraded', 'offline'])).toBe('offline')
    expect(worstStatus(['online', 'unknown', 'degraded'])).toBe('degraded')
    expect(worstStatus([])).toBe('online')
  })
})

describe('linkStyle', () => {
  const base: TopoLink = {
    id: 'l',
    a: 'a',
    b: 'b',
    a_port: '',
    b_port: '',
    kind: 'lldp',
    speed: '1 Gbps',
    confidence: 0.98,
    down: false,
    hidden: false,
    confirmed: true,
    locked: false,
  }
  it('maps kind, confidence and state to a line style', () => {
    expect(linkStyle(base)).toBe('physical')
    expect(linkStyle({ ...base, kind: 'hypervisor' })).toBe('virtual')
    expect(linkStyle({ ...base, kind: 'manual' })).toBe('manual')
    expect(linkStyle({ ...base, confirmed: false, confidence: 0.5 })).toBe('stale')
    expect(linkStyle({ ...base, down: true })).toBe('down')
  })
})

describe('buildFlow', () => {
  const graph = makeFixtureGraph(60)
  const positions = resolvePositions(graph, {}, gridLayout(graph.nodes))

  it('draws every device with an accessible name and one box per group', () => {
    const flow = buildFlow({
      graph,
      positions,
      collapsed: new Set(),
      highlight: null,
      selectedNode: null,
      selectedLink: null,
      foundId: null,
      linkFrom: null,
      grouped: true,
      connectable: false,
    })
    expect(flow.nodes.filter((n) => n.type === 'device')).toHaveLength(60)
    expect(flow.nodes.filter((n) => n.type === 'zone')).toHaveLength(3)
    expect(flow.nodes.find((n) => n.id === graph.nodes[1]?.id)?.ariaLabel).toBe(
      `${graph.nodes[1]?.name}, ${graph.nodes[1]?.type}, ${graph.nodes[1]?.status}`,
    )
    expect(flow.edges).toHaveLength(graph.links.length)
  })

  it('collapses a group into one summary and merges the links that cross it', () => {
    const collapsed = new Set([graph.nodes[0]?.group ?? ''])
    const flow = buildFlow({
      graph,
      positions,
      collapsed,
      highlight: null,
      selectedNode: null,
      selectedLink: null,
      foundId: null,
      linkFrom: null,
      grouped: true,
      connectable: false,
    })
    expect(flow.nodes.filter((n) => n.type === 'device')).toHaveLength(35)
    expect(flow.nodes.filter((n) => n.type === 'zone')).toHaveLength(3)
    expect(flow.edges.length).toBeLessThan(graph.links.length)
  })

  it('dims devices and links outside the highlight', () => {
    const keep = graph.nodes[1]?.id ?? ''
    const flow = buildFlow({
      graph,
      positions,
      collapsed: new Set(),
      highlight: { nodes: new Set([keep]), links: new Set() },
      selectedNode: null,
      selectedLink: null,
      foundId: null,
      linkFrom: null,
      grouped: true,
      connectable: false,
    })
    const dimmed = flow.nodes.filter((n) => n.type === 'device' && (n.data as { dim: boolean }).dim)
    expect(dimmed).toHaveLength(59)
  })
})

describe('initialCollapsed', () => {
  it('starts large grouped maps collapsed and small ones expanded', () => {
    expect(initialCollapsed(makeFixtureGraph(60), true).size).toBe(0)
    expect(initialCollapsed(makeFixtureGraph(2000), true).size).toBe(80)
    expect(initialCollapsed(makeFixtureGraph(2000), false).size).toBe(0)
  })

  it('builds a 2,000 device map with collapsed groups well inside the 2 second budget', () => {
    const graph = makeFixtureGraph(2000)
    const started = performance.now()
    const flow = buildFlow({
      graph,
      positions: resolvePositions(graph, {}, gridLayout(graph.nodes)),
      collapsed: initialCollapsed(graph, true),
      highlight: null,
      selectedNode: null,
      selectedLink: null,
      foundId: null,
      linkFrom: null,
      grouped: true,
      connectable: false,
    })
    expect(flow.nodes).toHaveLength(80)
    expect(performance.now() - started).toBeLessThan(2000)
  })
})

describe('patchNodeStatus', () => {
  it('changes only the nodes in the update and keeps the other objects', () => {
    const graph = makeFixtureGraph(5)
    const target = graph.nodes[2]
    const next = patchNodeStatus(graph, new Map([[target?.id ?? '', { status: 'offline' }]]))
    expect(next?.nodes[2]?.status).toBe('offline')
    expect(next?.nodes[1]).toBe(graph.nodes[1])
    expect(patchNodeStatus(graph, new Map())).toBe(graph)
  })
})
