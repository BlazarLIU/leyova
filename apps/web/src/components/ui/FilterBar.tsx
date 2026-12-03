import { Search, X } from 'lucide-react'
import { cn } from '@/utils/cn'

export interface FilterSelectOption {
  label: string
  value: string
}

export interface FilterSelectConfig {
  id: string
  label: string
  value: string
  onChange: (val: string) => void
  options: FilterSelectOption[]
}

export interface FilterBarProps {
  searchValue?: string
  onSearchChange?: (val: string) => void
  searchPlaceholder?: string
  selects?: FilterSelectConfig[]
  toggles?: Array<{
    id: string
    label: string
    active: boolean
    onToggle: () => void
  }>
  onReset?: () => void
  hasActiveFilters?: boolean
  left?: React.ReactNode
  right?: React.ReactNode
  className?: string
}

/**
 * FilterBar — 对齐 Kiranism shadcn 风格的轻量统一筛选栏，用于服务端查询页与看板页
 */
export function FilterBar({
  searchValue,
  onSearchChange,
  searchPlaceholder = '搜索关键词...',
  selects = [],
  toggles = [],
  onReset,
  hasActiveFilters = false,
  left,
  right,
  className,
}: FilterBarProps) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orbit-border bg-orbit-surface px-4 py-3 shadow-[0_1px_2px_rgba(20,20,20,0.03)]',
        className
      )}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        {left}
        {onSearchChange && (
          <div className="relative flex h-9 w-60 items-center rounded-lg border border-orbit-border bg-orbit-surface2/60 px-2.5 text-xs transition-colors focus-within:border-orbit-primary focus-within:bg-orbit-surface">
            <Search className="mr-1.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--text-subtle)]" />
            <input
              type="text"
              value={searchValue ?? ''}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={searchPlaceholder}
              className="min-w-0 flex-1 bg-transparent text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)]"
            />
            {searchValue && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="ml-1 rounded p-0.5 text-[var(--text-subtle)] hover:text-[var(--text-primary)]"
                aria-label="清空"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )}

        {selects.map((sel) => (
          <label key={sel.id} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-orbit-border bg-orbit-surface px-2.5 text-xs">
            <span className="text-[11px] font-medium text-[var(--text-subtle)]">{sel.label}</span>
            <select
              value={sel.value}
              onChange={(e) => sel.onChange(e.target.value)}
              className="bg-transparent font-medium text-[var(--text-primary)] outline-none"
            >
              {sel.options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        ))}

        {toggles.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={t.onToggle}
            className={cn(
              'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors',
              t.active
                ? 'border-orbit-primary/40 bg-orbit-primary/10 text-orbit-primary'
                : 'border-orbit-border bg-orbit-surface text-[var(--text-secondary)] hover:bg-orbit-surface2'
            )}
          >
            {t.label}
          </button>
        ))}

        {hasActiveFilters && onReset && (
          <button
            type="button"
            onClick={onReset}
            className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-[var(--text-muted)] hover:bg-orbit-surface2 hover:text-[var(--text-primary)]"
          >
            <span>重置</span>
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
    </div>
  )
}
