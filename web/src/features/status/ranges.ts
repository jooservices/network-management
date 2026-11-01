import type { UptimeRange } from './api'

export const RANGES: UptimeRange[] = ['24h', '7d', '30d']
export const RANGE_MS: Record<UptimeRange, number> = {
  '24h': 86_400_000,
  '7d': 7 * 86_400_000,
  '30d': 30 * 86_400_000,
}
