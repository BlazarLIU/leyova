import { useMemo, useState } from 'react'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Columns3,
  ListFilter,
  Search,
  X,
} from 'lucide-react'
import { cn } from '@/utils/cn'

export interface FacetedFilterOption {
  label: string
  value: string
}

export interface FacetedFilterConfig<TData> {
  id: string
  title: string
  getValue: (row: TData) => string | number | null | undefined
  options?: FacetedFilterOption[]
}

export interface DataTableProps<TData> {
  data: TData[]
  columns: ColumnDef<TData, any>[]
  searchPlaceholder?: string
  enableSearch?: boolean
  enableColumnVisibility?: boolean
  enablePagination?: boolean
  defaultPageSize?: number
  pageSizeOptions?: number[]
  facetedFilters?: FacetedFilterConfig<TData>[]
  toolbarLeft?: React.ReactNode
  toolbarRight?: React.ReactNode
  emptyTitle?: string
  emptyDescription?: string
  emptyIcon?: React.ReactNode
  onRowClick?: (row: TData) => void
  getRowClassName?: (row: TData) => string
  compact?: boolean
  className?: string
  maxBodyHeightClass?: string
}

export function DataTable<TData>({
  data,
  columns,
  searchPlaceholder = '搜索关键词...',
  enableSearch = true,
  enableColumnVisibility = true,
  enablePagination = true,
  defaultPageSize = 10,
  pageSizeOptions = [10, 20, 50],
  facetedFilters = [],
  toolbarLeft,
  toolbarRight,
  emptyTitle = '暂无匹配数据',
  emptyDescription = '尝试调整筛选条件或刷新数据',
  emptyIcon,
  onRowClick,
  getRowClassName,
  compact = false,
  className,
  maxBodyHeightClass,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([])
  const [globalFilter, setGlobalFilter] = useState('')
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  const [facetedSelections, setFacetedSelections] = useState<Record<string, string[]>>({})
  const [openPopover, setOpenPopover] = useState<string | null>(null)
  const [columnsOpen, setColumnsOpen] = useState(false)

  // Compute faceted options dynamically if omitted
  const resolvedFilters = useMemo(() => {
    return facetedFilters.map((f) => {
      const counts = new Map<string, number>()
      for (const row of data) {
        const raw = f.getValue(row)
        const val = raw == null || raw === '' ? '' : String(raw)
        if (!val) continue
        counts.set(val, (counts.get(val) ?? 0) + 1)
      }
      const options: FacetedFilterOption[] =
        f.options && f.options.length > 0
          ? f.options
          : Array.from(counts.keys()).map((value) => ({ label: value, value }))
      return { ...f, options, counts }
    })
  }, [data, facetedFilters])

  const hasFacetedActive = Object.values(facetedSelections).some((arr) => arr.length > 0)
  const hasAnyFilter = globalFilter.trim().length > 0 || hasFacetedActive

  const filteredByFacet = useMemo(() => {
    if (!hasFacetedActive) return data
    return data.filter((row) => {
      for (const f of facetedFilters) {
        const selected = facetedSelections[f.id]
        if (!selected || selected.length === 0) continue
        const val = String(f.getValue(row) ?? '')
        if (!selected.includes(val)) return false
      }
      return true
    })
  }, [data, facetedFilters, facetedSelections, hasFacetedActive])

  const table = useReactTable({
    data: filteredByFacet,
    columns,
    state: {
      sorting,
      globalFilter,
      columnVisibility,
    },
    initialState: {
      pagination: {
        pageSize: enablePagination ? defaultPageSize : Math.max(data.length, 100),
      },
    },
    onSortingChange: setSorting,
    onGlobalFilterChange: setGlobalFilter,
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
  })

  const toggleFacetValue = (filterId: string, value: string) => {
    setFacetedSelections((prev) => {
      const current = prev[filterId] ?? []
      const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value]
      return { ...prev, [filterId]: next }
    })
    table.setPageIndex(0)
  }

  const resetAllFilters = () => {
    setGlobalFilter('')
    setFacetedSelections({})
    setOpenPopover(null)
    table.setPageIndex(0)
  }

  const totalFilteredRows = table.getFilteredRowModel().rows.length
  const pageCount = Math.max(table.getPageCount(), 1)
  const currentPageIndex = table.getState().pagination.pageIndex
  const rowsToRender = enablePagination ? table.getRowModel().rows : table.getSortedRowModel().rows

  const showToolbar =
    enableSearch || resolvedFilters.length > 0 || enableColumnVisibility || Boolean(toolbarLeft) || Boolean(toolbarRight)

  return (
    <div
      className={cn(
        'relative rounded-2xl border border-orbit-border bg-orbit-surface shadow-[0_1px_2px_rgba(20,20,20,0.03),0_8px_24px_-22px_rgba(20,20,20,0.12)]',
        className
      )}
    >
      {/* Toolbar */}
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-orbit-border px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            {toolbarLeft}
            {enableSearch && (
              <div className="relative flex h-8 w-56 items-center rounded-lg border border-orbit-border bg-orbit-surface2/60 px-2.5 text-xs transition-colors focus-within:border-orbit-primary focus-within:bg-orbit-surface">
                <Search className="mr-1.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--text-subtle)]" />
                <input
                  type="text"
                  value={globalFilter}
                  onChange={(e) => {
                    setGlobalFilter(e.target.value)
                    table.setPageIndex(0)
                  }}
                  placeholder={searchPlaceholder}
                  className="min-w-0 flex-1 bg-transparent text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)]"
                />
                {globalFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setGlobalFilter('')
                      table.setPageIndex(0)
                    }}
                    className="ml-1 rounded p-0.5 text-[var(--text-subtle)] hover:text-[var(--text-primary)]"
                    aria-label="清除搜索"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            )}

            {/* Faceted filters */}
            {resolvedFilters.map((f) => {
              const selected = facetedSelections[f.id] ?? []
              const isOpen = openPopover === f.id
              return (
                <div key={f.id} className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenPopover(isOpen ? null : f.id)
                      setColumnsOpen(false)
                    }}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg border border-dashed px-2.5 text-xs font-medium transition-colors',
                      selected.length > 0
                        ? 'border-orbit-primary/50 bg-orbit-primary/8 text-orbit-primary'
                        : 'border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2'
                    )}
                  >
                    <ListFilter className="h-3 w-3" />
                    <span>{f.title}</span>
                    {selected.length > 0 && (
                      <span className="ml-0.5 rounded bg-orbit-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-orbit-snow">
                        {selected.length}
                      </span>
                    )}
                  </button>
                  {isOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setOpenPopover(null)} />
                      <div className="absolute left-0 top-full z-40 mt-1.5 min-w-[180px] rounded-xl border border-orbit-border bg-orbit-surface p-1.5 shadow-lg">
                        <div className="max-h-56 overflow-y-auto space-y-0.5">
                          {f.options.map((opt) => {
                            const checked = selected.includes(opt.value)
                            const count = f.counts.get(opt.value) ?? 0
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                onClick={() => toggleFacetValue(f.id, opt.value)}
                                className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-orbit-surface2"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <span
                                    className={cn(
                                      'flex h-3.5 w-3.5 items-center justify-center rounded border',
                                      checked
                                        ? 'border-orbit-primary bg-orbit-primary text-orbit-snow'
                                        : 'border-orbit-border2 bg-orbit-surface'
                                    )}
                                  >
                                    {checked && <Check className="h-2.5 w-2.5" />}
                                  </span>
                                  <span className="truncate">{opt.label}</span>
                                </span>
                                <span className="font-mono text-[10.5px] text-[var(--text-subtle)]">{count}</span>
                              </button>
                            )
                          })}
                          {f.options.length === 0 && (
                            <p className="px-2 py-1.5 text-[11px] text-[var(--text-subtle)]">暂无筛选项</p>
                          )}
                        </div>
                        {selected.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setFacetedSelections((p) => ({ ...p, [f.id]: [] }))}
                            className="mt-1 w-full rounded-lg border-t border-orbit-border pt-1.5 pb-1 text-center text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                          >
                            清空此筛选
                          </button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            })}

            {hasAnyFilter && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-[var(--text-muted)] hover:bg-orbit-surface2 hover:text-[var(--text-primary)]"
              >
                <span>重置</span>
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {toolbarRight}
            {enableColumnVisibility && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setColumnsOpen((v) => !v)
                    setOpenPopover(null)
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-orbit-border bg-orbit-surface px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-orbit-surface2"
                >
                  <Columns3 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <span>列</span>
                </button>
                {columnsOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setColumnsOpen(false)} />
                    <div className="absolute right-0 top-full z-40 mt-1.5 w-44 rounded-xl border border-orbit-border bg-orbit-surface p-1.5 shadow-lg">
                      <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-subtle)]">
                        显示列
                      </p>
                      {table
                        .getAllColumns()
                        .filter((col) => col.getCanHide())
                        .map((col) => {
                          const visible = col.getIsVisible()
                          const headerLabel =
                            typeof col.columnDef.header === 'string' ? col.columnDef.header : col.id
                          return (
                            <button
                              key={col.id}
                              type="button"
                              onClick={() => col.toggleVisibility(!visible)}
                              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-orbit-surface2"
                            >
                              <span
                                className={cn(
                                  'flex h-3.5 w-3.5 items-center justify-center rounded border',
                                  visible
                                    ? 'border-orbit-primary bg-orbit-primary text-orbit-snow'
                                    : 'border-orbit-border2 bg-orbit-surface'
                                )}
                              >
                                {visible && <Check className="h-2.5 w-2.5" />}
                              </span>
                              <span className="truncate">{headerLabel}</span>
                            </button>
                          )
                        })}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Table */}
      <div className={cn('overflow-x-auto', maxBodyHeightClass && `${maxBodyHeightClass} overflow-y-auto`)}>
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 border-b border-orbit-border bg-orbit-surface2/80 text-[11px] font-bold uppercase tracking-[0.04em] text-[var(--text-muted)] backdrop-blur-sm">
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {hg.headers.map((header) => {
                  const canSort = header.column.getCanSort()
                  const sorted = header.column.getIsSorted()
                  const metaClass = (header.column.columnDef.meta as { align?: string; headerClassName?: string } | undefined)
                  return (
                    <th
                      key={header.id}
                      className={cn(
                        compact ? 'px-3 py-2.5' : 'px-4 py-3',
                        'whitespace-nowrap select-none',
                        metaClass?.align === 'right' && 'text-right',
                        metaClass?.align === 'center' && 'text-center',
                        metaClass?.headerClassName
                      )}
                    >
                      {header.isPlaceholder ? null : canSort ? (
                        <button
                          type="button"
                          onClick={header.column.getToggleSortingHandler()}
                          className={cn(
                            'inline-flex items-center gap-1 transition-colors hover:text-[var(--text-primary)]',
                            metaClass?.align === 'right' && 'flex-row-reverse'
                          )}
                        >
                          <span>{flexRender(header.column.columnDef.header, header.getContext())}</span>
                          {sorted === 'asc' ? (
                            <ArrowUp className="h-3 w-3 text-orbit-primary" />
                          ) : sorted === 'desc' ? (
                            <ArrowDown className="h-3 w-3 text-orbit-primary" />
                          ) : (
                            <ArrowUpDown className="h-3 w-3 opacity-45" />
                          )}
                        </button>
                      ) : (
                        flexRender(header.column.columnDef.header, header.getContext())
                      )}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody className="divide-y divide-orbit-border/80">
            {rowsToRender.length === 0 ? (
              <tr>
                <td colSpan={table.getVisibleLeafColumns().length || 1} className="px-6 py-12 text-center">
                  <div className="flex flex-col items-center justify-center gap-1.5">
                    {emptyIcon && <div className="mb-1 text-[var(--text-subtle)]">{emptyIcon}</div>}
                    <p className="text-sm font-semibold text-[var(--text-secondary)]">{emptyTitle}</p>
                    <p className="text-xs text-[var(--text-subtle)]">{emptyDescription}</p>
                  </div>
                </td>
              </tr>
            ) : (
              rowsToRender.map((row) => (
                <tr
                  key={row.id}
                  onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                  className={cn(
                    'transition-colors hover:bg-[var(--hover-bg3)]',
                    onRowClick && 'cursor-pointer',
                    getRowClassName?.(row.original)
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const metaClass = (cell.column.columnDef.meta as { align?: string; cellClassName?: string } | undefined)
                    return (
                      <td
                        key={cell.id}
                        className={cn(
                          compact ? 'px-3 py-2' : 'px-4 py-3',
                          'text-[var(--text-secondary)] align-middle',
                          metaClass?.align === 'right' && 'text-right tabular-nums',
                          metaClass?.align === 'center' && 'text-center',
                          metaClass?.cellClassName
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    )
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      {enablePagination && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-orbit-border px-4 py-2.5 text-xs text-[var(--text-muted)]">
          <div className="flex items-center gap-2">
            <span>共 <strong className="font-mono text-[var(--text-primary)]">{totalFilteredRows}</strong> 条</span>
            {hasAnyFilter && totalFilteredRows !== data.length && (
              <span className="text-[11px] text-[var(--text-subtle)]">（总 {data.length} 条）</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <label className="hidden items-center gap-1.5 sm:flex">
              <span className="text-[11px] text-[var(--text-subtle)]">每页</span>
              <select
                value={table.getState().pagination.pageSize}
                onChange={(e) => table.setPageSize(Number(e.target.value))}
                className="h-7 rounded-md border border-orbit-border bg-orbit-surface px-1.5 text-xs text-[var(--text-primary)] outline-none"
              >
                {pageSizeOptions.map((sz) => (
                  <option key={sz} value={sz}>
                    {sz} 条
                  </option>
                ))}
              </select>
            </label>
            <span className="font-mono text-[11.5px]">
              第 {currentPageIndex + 1} / {pageCount} 页
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={!table.getCanPreviousPage()}
                onClick={() => table.setPageIndex(0)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-40"
                aria-label="第一页"
              >
                <ChevronsLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!table.getCanPreviousPage()}
                onClick={() => table.previousPage()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-40"
                aria-label="上一页"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!table.getCanNextPage()}
                onClick={() => table.nextPage()}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-40"
                aria-label="下一页"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                disabled={!table.getCanNextPage()}
                onClick={() => table.setPageIndex(pageCount - 1)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2 disabled:opacity-40"
                aria-label="最后一页"
              >
                <ChevronsRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
