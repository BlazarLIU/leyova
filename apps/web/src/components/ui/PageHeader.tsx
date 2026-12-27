import type { ReactNode } from 'react'
import { cn } from '@/utils/cn'

export interface PageHeaderProps {
  title: ReactNode
  subtitle?: ReactNode
  eyebrow?: string
  badge?: ReactNode
  actions?: ReactNode
  tone?: 'default' | 'ink'
  className?: string
}

/**
 * 全站统一页面头部（Architectural Page Header）：
 * 支持标准 Snow 纸面头与高对比 Ink Black 指挥舱头。
 */
export function PageHeader({
  title,
  subtitle,
  eyebrow,
  badge,
  actions,
  tone = 'default',
  className,
}: PageHeaderProps) {
  const isInk = tone === 'ink'
  return (
    <div
      className={cn(
        'flex flex-col justify-between gap-4 border-b pb-5 md:flex-row md:items-end',
        isInk
          ? 'rounded-2xl border-orbit-ink bg-orbit-ink p-6 text-orbit-snow dark:border-orbit-border2 dark:bg-orbit-surface2 brand-grain'
          : 'border-orbit-border',
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && (
          <div className="mb-2 flex items-center gap-2">
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-[4px] border px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em]',
                isInk
                  ? 'border-orbit-accent/40 bg-orbit-accent/15 text-orbit-accent'
                  : 'border-orbit-accent-deep/40 bg-orbit-accent/35 text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-orbit-accent-deep" />
              {eyebrow}
            </span>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2.5">
          <h1
            className={cn(
              'text-2xl sm:text-[26px] font-extrabold leading-tight tracking-[-0.035em]',
              isInk ? 'text-orbit-snow' : 'text-(--text-primary)',
            )}
          >
            {title}
          </h1>
          {badge}
        </div>
        {subtitle && (
          <p
            className={cn(
              'mt-1.5 max-w-2xl text-[12.5px] leading-relaxed',
              isInk ? 'text-orbit-snow/70' : 'text-(--text-muted)',
            )}
          >
            {subtitle}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  )
}
