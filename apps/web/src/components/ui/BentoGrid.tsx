import type { ReactNode } from 'react'
import { cn } from '@/utils/cn'

export interface BentoGridProps {
  children: ReactNode
  cols?: 2 | 3 | 4 | 12
  className?: string
}

const COL_MAP: Record<NonNullable<BentoGridProps['cols']>, string> = {
  2: 'grid-cols-1 lg:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4',
  12: 'grid-cols-1 lg:grid-cols-12',
}

/** 高密度 SaaS Bento 栅格容器 */
export function BentoGrid({ children, cols = 12, className }: BentoGridProps) {
  return <div className={cn('grid gap-4 lg:gap-5', COL_MAP[cols], className)}>{children}</div>
}

export interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  className?: string
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-2xl border border-dashed border-orbit-border bg-orbit-surface2/60 px-6 py-10 text-center',
        className,
      )}
    >
      {icon && <div className="mb-2.5 text-[var(--text-subtle)]">{icon}</div>}
      <p className="text-[13px] font-semibold text-[var(--text-secondary)]">{title}</p>
      {description && <p className="mt-1 max-w-md text-[11.5px] text-[var(--text-muted)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
