import { useCallback, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTopic, registerQueryInvalidation } from '@/realtime/RealtimeProvider'
import type { RealtimeEvent } from '@/realtime/protocol'
import { dashboardSummaryKey, type DashboardSummary } from './api'
import { DashboardStatusPatchQueue, patchDashboardSummary, type StatusNodeEvent } from './live'

export function useDashboardRealtime(): void {
  const queryClient = useQueryClient()
  const patchQueue = useMemo(() => new DashboardStatusPatchQueue(queryClient), [queryClient])

  useEffect(() => {
    const removeSummary = registerQueryInvalidation(
      queryClient,
      'status.summary',
      dashboardSummaryKey,
    )
    const removeNodes = registerQueryInvalidation(queryClient, 'status.node.*', dashboardSummaryKey)
    return () => {
      removeSummary()
      removeNodes()
      patchQueue.dispose()
    }
  }, [patchQueue, queryClient])

  const onSummary = useCallback(
    (event: RealtimeEvent) => {
      let updated = false
      queryClient.setQueryData<DashboardSummary>(dashboardSummaryKey, (current) => {
        const next = patchDashboardSummary(current, event.data)
        updated = next !== current
        return next
      })
      if (!updated) {
        void queryClient.invalidateQueries({ queryKey: dashboardSummaryKey })
      }
    },
    [queryClient],
  )
  const onNode = useCallback(
    (event: RealtimeEvent<StatusNodeEvent>) => patchQueue.enqueue(event),
    [patchQueue],
  )

  useTopic('status.summary', onSummary)
  useTopic('status.node.*', onNode)
}
