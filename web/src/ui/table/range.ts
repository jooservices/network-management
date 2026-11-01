export function visibleRange(options: {
  scrollTop: number
  viewport: number
  count: number
  rowHeight: number
  overscan?: number
}): { start: number; end: number } {
  const overscan = options.overscan ?? 6
  const rowHeight = Math.max(1, options.rowHeight)
  const viewport = options.viewport > 0 ? options.viewport : rowHeight * 20
  const start = Math.max(0, Math.floor(options.scrollTop / rowHeight) - overscan)
  const end = Math.min(
    options.count,
    Math.ceil((options.scrollTop + viewport) / rowHeight) + overscan,
  )
  return { start, end: Math.max(start, end) }
}

export function rowHeightFor(density: 'comfortable' | 'compact'): number {
  return density === 'compact' ? 32 : 44
}
