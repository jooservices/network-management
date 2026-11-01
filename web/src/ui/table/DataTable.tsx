import { useMutation, useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/ui/form/Button'
import { Checkbox } from '@/ui/form/Checkbox'
import { Select } from '@/ui/form/Select'
import { EmptyState } from '@/ui/state/EmptyState'
import { ErrorState } from '@/ui/state/ErrorState'
import { LoadingSkeleton } from '@/ui/state/LoadingSkeleton'
import { offsetPage, type TablePaging } from './paging'
import { readTableColumns, writeTableColumns } from './preferences'
import { rowHeightFor, visibleRange } from './range'
import styles from './table.module.css'

export type Column<Row> = {
  id: string
  header: string
  cell: (row: Row) => ReactNode
  sortValue?: (row: Row) => string | number
  defaultHidden?: boolean
}

export type SortState = { id: string; direction: 'asc' | 'desc' } | null
type TableState = 'ready' | 'loading' | 'empty' | 'filtered' | 'error'
type Density = 'comfortable' | 'compact'

export function DataTable<Row>({
  tableId,
  caption,
  columns,
  rows,
  getRowId,
  rowLabel,
  state = 'ready',
  error,
  onRetry,
  onClearFilters,
  emptyTitle,
  emptyText,
  emptyAction,
  filteredTitle,
  filteredText,
  paging,
  selected: selectedProp,
  onSelectedChange,
  sort: sortProp,
  onSortChange,
  onVisibleColumnsChange,
  selectionDisabled = false,
  persistColumns = true,
  virtualize = true,
  initialDensity = 'comfortable',
}: {
  tableId: string
  caption: string
  columns: readonly Column<Row>[]
  rows: readonly Row[]
  getRowId: (row: Row) => string
  rowLabel: (row: Row) => string
  state?: TableState
  error?: unknown
  onRetry?: () => void
  onClearFilters?: () => void
  emptyTitle?: string
  emptyText?: string
  emptyAction?: ReactNode
  filteredTitle?: string
  filteredText?: string
  paging?: TablePaging
  selected?: ReadonlySet<string>
  onSelectedChange?: (selected: ReadonlySet<string>) => void
  sort?: SortState
  onSortChange?: (sort: SortState) => void
  onVisibleColumnsChange?: (columnIds: string[]) => void
  selectionDisabled?: boolean
  persistColumns?: boolean
  virtualize?: boolean
  initialDensity?: Density
}) {
  const { t } = useTranslation('ui')
  const scrollRef = useRef<HTMLDivElement>(null)
  const chooserRef = useRef<HTMLDivElement>(null)
  const keyboardMove = useRef(false)
  const [internalSort, setInternalSort] = useState<SortState>(null)
  const sort = sortProp === undefined ? internalSort : sortProp
  const [density, setDensity] = useState<Density>(initialDensity)
  const [chooserOpen, setChooserOpen] = useState(false)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewport, setViewport] = useState(0)
  const [focused, setFocused] = useState(0)
  const [override, setOverride] = useState<string[] | null>(null)
  const [internalSelected, setInternalSelected] = useState<ReadonlySet<string>>(new Set())
  const selected = selectedProp ?? internalSelected
  const controlled = selectedProp !== undefined

  const remote = useQuery({
    queryKey: ['table-columns', tableId],
    queryFn: () => readTableColumns(tableId),
    enabled: persistColumns,
  })
  const save = useMutation({
    mutationFn: (next: string[]) => writeTableColumns(tableId, next),
  })

  const defaultIds = columns.filter((column) => !column.defaultHidden).map((column) => column.id)
  const known = new Set(columns.map((column) => column.id))
  const picked = new Set((override ?? remote.data ?? defaultIds).filter((id) => known.has(id)))
  const ordered = columns.map((column) => column.id).filter((id) => picked.has(id))
  const shown = ordered.length > 0 ? ordered : defaultIds
  const visible = columns.filter((column) => shown.includes(column.id))
  const visibleSignature = shown.join(',')
  const rowHeight = rowHeightFor(density)

  const sorted = useMemo(() => {
    if (!sort) {
      return rows
    }
    const column = columns.find((item) => item.id === sort.id)
    if (!column?.sortValue) {
      return rows
    }
    const valueOf = column.sortValue
    const copy = [...rows]
    copy.sort((left, right) => {
      const a = valueOf(left)
      const b = valueOf(right)
      const order = a < b ? -1 : a > b ? 1 : 0
      return sort.direction === 'asc' ? order : -order
    })
    return copy
  }, [columns, rows, sort])

  if (sorted.length === 0) {
    if (focused !== -1) {
      setFocused(-1)
    }
  } else if (focused < 0 || focused >= sorted.length) {
    setFocused(Math.min(Math.max(focused, 0), sorted.length - 1))
  }

  const range = virtualize
    ? visibleRange({ scrollTop, viewport, count: sorted.length, rowHeight })
    : { start: 0, end: sorted.length }
  const slice = sorted.slice(range.start, range.end)
  const colSpan = visible.length + 1
  const showRows = state === 'ready' && sorted.length > 0

  useEffect(() => {
    if (!keyboardMove.current) {
      return
    }
    keyboardMove.current = false
    scrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${focused}"]`)?.focus()
  }, [focused])

  useEffect(() => {
    onVisibleColumnsChange?.(visibleSignature ? visibleSignature.split(',') : [])
  }, [onVisibleColumnsChange, visibleSignature])

  useEffect(() => {
    if (!chooserOpen) {
      return
    }
    const onPointer = (event: PointerEvent) => {
      if (!chooserRef.current?.contains(event.target as Node)) {
        setChooserOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setChooserOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [chooserOpen])

  function updateSelected(next: ReadonlySet<string>) {
    if (!controlled) {
      setInternalSelected(next)
    }
    onSelectedChange?.(next)
  }

  function toggleRow(id: string) {
    const next = new Set(selected)
    if (next.has(id)) {
      next.delete(id)
    } else {
      next.add(id)
    }
    updateSelected(next)
  }

  function toggleColumn(id: string) {
    const next = shown.includes(id) ? shown.filter((item) => item !== id) : [...shown, id]
    const ordered = columns.map((column) => column.id).filter((item) => next.includes(item))
    if (ordered.length === 0) {
      return
    }
    setOverride(ordered)
    if (persistColumns) {
      save.mutate(ordered)
    }
  }

  function moveFocus(next: number) {
    if (sorted.length === 0) {
      return
    }
    const index = Math.min(sorted.length - 1, Math.max(0, next))
    keyboardMove.current = true
    setFocused(index)
    setScrollTop(index * rowHeight)
  }

  function cycleSort(id: string) {
    const next: SortState = (() => {
      const current = sort
      if (!current || current.id !== id) {
        return { id, direction: 'asc' }
      }
      if (current.direction === 'asc') {
        return { id, direction: 'desc' }
      }
      return null
    })()
    if (sortProp === undefined) setInternalSort(next)
    onSortChange?.(next)
  }

  const allSelected = sorted.length > 0 && sorted.every((row) => selected.has(getRowId(row)))
  const someSelected = sorted.some((row) => selected.has(getRowId(row)))

  return (
    <div>
      <div className={styles.toolbar}>
        <div className={styles.chooser} ref={chooserRef}>
          <Button
            size="sm"
            aria-expanded={chooserOpen}
            onClick={() => setChooserOpen((open) => !open)}
          >
            {t('table.columns')}
          </Button>
          {chooserOpen ? (
            <div className={styles.menu}>
              {columns.map((column) => (
                <Checkbox
                  key={column.id}
                  label={column.header}
                  checked={shown.includes(column.id)}
                  onChange={() => toggleColumn(column.id)}
                />
              ))}
            </div>
          ) : null}
        </div>
        <div className={styles.density}>
          <Select
            aria-label={t('table.density')}
            value={density}
            options={[
              { value: 'comfortable', label: t('table.comfortable') },
              { value: 'compact', label: t('table.compact') },
            ]}
            onChange={(event) => {
              const next = event.target.value
              if (next === 'comfortable' || next === 'compact') {
                setDensity(next)
              }
            }}
          />
        </div>
      </div>
      <div
        ref={scrollRef}
        className={styles.scroll}
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
          setViewport(event.currentTarget.clientHeight)
        }}
      >
        <table
          className={density === 'compact' ? `${styles.table} ${styles.compact}` : styles.table}
        >
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th className={styles.check} scope="col">
                <input
                  type="checkbox"
                  aria-label={t('table.selectAll')}
                  checked={allSelected}
                  disabled={selectionDisabled}
                  ref={(node) => {
                    if (node) {
                      node.indeterminate = !allSelected && someSelected
                    }
                  }}
                  onChange={() => {
                    if (allSelected) {
                      updateSelected(new Set())
                    } else {
                      updateSelected(new Set(sorted.map((row) => getRowId(row))))
                    }
                  }}
                />
              </th>
              {visible.map((column) => {
                const active = sort?.id === column.id ? sort.direction : null
                return (
                  <th
                    key={column.id}
                    scope="col"
                    aria-sort={
                      column.sortValue
                        ? active === 'asc'
                          ? 'ascending'
                          : active === 'desc'
                            ? 'descending'
                            : 'none'
                        : undefined
                    }
                  >
                    {column.sortValue ? (
                      <button
                        type="button"
                        className={styles.sort}
                        onClick={() => cycleSort(column.id)}
                      >
                        {column.header}
                        {active ? (
                          <span className="sr-only">
                            {active === 'asc' ? t('table.sortedAsc') : t('table.sortedDesc')}
                          </span>
                        ) : null}
                      </button>
                    ) : (
                      column.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody
            onKeyDown={(event) => {
              const target = event.target
              if (!(target instanceof HTMLElement)) {
                return
              }
              const row = target.closest('tr')
              if (!(row instanceof HTMLTableRowElement) || row.dataset.rowIndex === undefined) {
                return
              }
              const index = Number(row.dataset.rowIndex)
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                moveFocus(index + 1)
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                moveFocus(index - 1)
              } else if (event.key === 'Home') {
                event.preventDefault()
                moveFocus(0)
              } else if (event.key === 'End') {
                event.preventDefault()
                moveFocus(sorted.length - 1)
              } else if (event.key === ' ') {
                event.preventDefault()
                const item = sorted[index]
                if (item) {
                  toggleRow(getRowId(item))
                }
              }
            }}
          >
            {state === 'loading' ? (
              <tr>
                <td colSpan={colSpan}>
                  <LoadingSkeleton rows={5} />
                </td>
              </tr>
            ) : null}
            {state === 'error' ? (
              <tr>
                <td colSpan={colSpan}>
                  <ErrorState error={error} onRetry={onRetry} />
                </td>
              </tr>
            ) : null}
            {state === 'filtered' ? (
              <tr>
                <td colSpan={colSpan}>
                  <EmptyState
                    title={filteredTitle ?? t('table.filteredTitle')}
                    text={filteredText ?? t('table.filteredText')}
                    action={
                      onClearFilters ? (
                        <Button onClick={onClearFilters}>{t('table.clearFilters')}</Button>
                      ) : null
                    }
                  />
                </td>
              </tr>
            ) : null}
            {state === 'empty' || (state === 'ready' && sorted.length === 0) ? (
              <tr>
                <td colSpan={colSpan}>
                  <EmptyState
                    title={emptyTitle ?? t('table.emptyTitle')}
                    text={emptyText ?? t('table.emptyText')}
                    action={emptyAction}
                  />
                </td>
              </tr>
            ) : null}
            {showRows && range.start > 0 ? (
              <tr // NOSONAR
                className={styles.spacer}
                // Spacer rows only reserve scroll height for the virtual window; they hold nothing focusable. NOSONAR
                aria-hidden="true"
              >
                <td colSpan={colSpan} style={{ height: range.start * rowHeight }} />
              </tr>
            ) : null}
            {showRows
              ? slice.map((row, offset) => {
                  const index = range.start + offset
                  const id = getRowId(row)
                  return (
                    <tr
                      key={id}
                      className={selected.has(id) ? `${styles.row} ${styles.selected}` : styles.row}
                      data-row-index={index}
                      tabIndex={index === focused ? 0 : -1}
                      aria-selected={selected.has(id)}
                      onFocus={() => setFocused(index)}
                    >
                      <td className={styles.check}>
                        <input
                          type="checkbox"
                          tabIndex={-1}
                          aria-label={t('table.selectRow', { name: rowLabel(row) })}
                          checked={selected.has(id)}
                          disabled={selectionDisabled}
                          onChange={() => toggleRow(id)}
                        />
                      </td>
                      {visible.map((column) => (
                        <td key={column.id}>{column.cell(row)}</td>
                      ))}
                    </tr>
                  )
                })
              : null}
            {showRows && range.end < sorted.length ? (
              <tr // NOSONAR
                className={styles.spacer}
                // Spacer rows only reserve scroll height for the virtual window; they hold nothing focusable. NOSONAR
                aria-hidden="true"
              >
                <td colSpan={colSpan} style={{ height: (sorted.length - range.end) * rowHeight }} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {paging && state === 'ready' ? <Pager paging={paging} /> : null}
    </div>
  )
}

function Pager({ paging }: { paging: TablePaging }) {
  const { t } = useTranslation('ui')
  if (paging.kind === 'cursor') {
    return (
      <div className={styles.pager}>
        <Button size="sm" disabled={!paging.hasPrevious} onClick={paging.onPrevious}>
          {t('table.previous')}
        </Button>
        <span>{paging.label}</span>
        <Button size="sm" disabled={!paging.hasNext} onClick={paging.onNext}>
          {t('table.next')}
        </Button>
      </div>
    )
  }
  const page = offsetPage(paging.total, paging.offset, paging.limit)
  return (
    <div className={styles.pager}>
      <Button
        size="sm"
        disabled={page.previous === null}
        onClick={() => {
          if (page.previous !== null) {
            paging.onOffsetChange(page.previous)
          }
        }}
      >
        {t('table.previous')}
      </Button>
      <span>{t('table.page', { page: page.page, pages: page.pages })}</span>
      <Button
        size="sm"
        disabled={page.next === null}
        onClick={() => {
          if (page.next !== null) {
            paging.onOffsetChange(page.next)
          }
        }}
      >
        {t('table.next')}
      </Button>
    </div>
  )
}
