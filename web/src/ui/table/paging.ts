export type OffsetPage<T> = {
  items: readonly T[]
  total: number
  offset: number
  limit: number
}

export type CursorPage<T> = {
  items: readonly T[]
  nextCursor: string | null
  previousCursor: string | null
}

export type OffsetPaging = {
  kind: 'offset'
  offset: number
  limit: number
  total: number
  onOffsetChange: (offset: number) => void
}

export type CursorPaging = {
  kind: 'cursor'
  hasPrevious: boolean
  hasNext: boolean
  label: string
  onPrevious: () => void
  onNext: () => void
}

export type TablePaging = OffsetPaging | CursorPaging

export function sliceOffset<T>(items: readonly T[], offset: number, limit: number): OffsetPage<T> {
  const safeLimit = Math.max(1, limit)
  const safeOffset = Math.max(0, offset)
  return {
    items: items.slice(safeOffset, safeOffset + safeLimit),
    total: items.length,
    offset: safeOffset,
    limit: safeLimit,
  }
}

export function offsetPage(
  total: number,
  offset: number,
  limit: number,
): { page: number; pages: number; previous: number | null; next: number | null } {
  const safeLimit = Math.max(1, limit)
  const pages = Math.max(1, Math.ceil(Math.max(0, total) / safeLimit))
  const page = Math.min(pages, Math.floor(Math.max(0, offset) / safeLimit) + 1)
  return {
    page,
    pages,
    previous: offset > 0 ? Math.max(0, offset - safeLimit) : null,
    next: offset + safeLimit < total ? offset + safeLimit : null,
  }
}

export function cursorNav<T>(page: CursorPage<T>): { hasPrevious: boolean; hasNext: boolean } {
  return {
    hasPrevious: page.previousCursor !== null,
    hasNext: page.nextCursor !== null,
  }
}
