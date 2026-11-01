import { useQuery } from '@tanstack/react-query'
import { fetchDashboardSummary, dashboardSummaryKey } from './api'

export function useDashboardSummary(enabled = true) {
  return useQuery({
    queryKey: dashboardSummaryKey,
    queryFn: fetchDashboardSummary,
    enabled,
  })
}
