import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTopic } from '@/realtime/RealtimeProvider'
import type { RealtimeEvent } from '@/realtime/protocol'
import { graphKeyRoot, type NodeStatus, type TopoGraph } from './api'
import { patchNodeStatus } from './model'

type StatusEvent = { node_id?: string; status?: NodeStatus; flags?: string[] }
const FLUSH_MS = 250
const known: readonly string[] = ['online', 'degraded', 'offline', 'unknown', 'maintenance']

/** Applies status.node.* events to the cached graph, at most four times a second, so a status storm cannot stall the canvas. */
export function useLiveStatus(): void {
  const queryClient = useQueryClient()
  const pendingRef = useRef(new Map<string, { status?: NodeStatus; flags?: string[] }>())
  const timerRef = useRef(0)
  useEffect(() => {
    const pending = pendingRef.current
    return () => {
      window.clearTimeout(timerRef.current)
      timerRef.current = 0
      pending.clear()
    }
  }, [])
  useTopic<StatusEvent>('status.node.*', (event: RealtimeEvent<StatusEvent>) => {
    const data = event.data
    if (!data?.node_id || !data.status || !known.includes(data.status)) return
    pendingRef.current.set(data.node_id, { status: data.status, flags: data.flags })
    if (timerRef.current) return
    timerRef.current = window.setTimeout(() => {
      timerRef.current = 0
      const updates = new Map(pendingRef.current)
      pendingRef.current.clear()
      queryClient.setQueriesData<TopoGraph>({ queryKey: graphKeyRoot }, (graph) =>
        patchNodeStatus(graph, updates),
      )
    }, FLUSH_MS)
  })
}
export { FLUSH_MS }
