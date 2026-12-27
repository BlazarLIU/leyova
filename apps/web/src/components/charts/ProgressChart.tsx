/**
 * ProgressChart — 进度/水位/目标达成列表，统一走 ChartEnvelope。
 * 适用于目标达成、库存水位、评分对比等单值相对量展示。
 */
import type { ReactNode } from 'react'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'
import { cn } from '@/utils/cn'

export type ProgressTone = 'primary' | 'success' | 'warning' | 'danger' | 'auto'

export interface ProgressItem {
  label: string
  value: number
  max?: number
  /** 覆盖默认的右侧展示文案 */
  display?: string
  /** 辅助说明（如目标值、差额） */
  note?: string
  tone?: ProgressTone
}

export interface ProgressChartProps {
  items: ProgressItem[]
  max?: number
  unit?: string
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  actions?: ReactNode
  table?: ReactNode
  valueFormatter?: (value: number, max: number) => string
}

const TONE_BAR: Record<Exclude<ProgressTone, 'auto'>, string> = {
  primary: 'bg-orbit-primary',
  success: 'bg-orbit-success',
  warning: 'bg-orbit-warning',
  danger: 'bg-orbit-danger',
}

const TONE_TEXT: Record<Exclude<ProgressTone, 'auto'>, string> = {
  primary: 'text-orbit-primary',
  success: 'text-status-success',
  warning: 'text-status-warning',
  danger: 'text-status-danger',
}

function resolveTone(pct: number): Exclude<ProgressTone, 'auto'> {
  if (pct >= 100) return 'success'
  if (pct >= 70) return 'primary'
  if (pct >= 40) return 'warning'
  return 'danger'
}

export function ProgressChart({
  items,
  max,
  unit = '',
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  actions,
  table,
  valueFormatter,
}: ProgressChartProps) {
  const valid = items.filter((it) => Number.isFinite(it.value))
  const resolvedState: ChartState = state || (valid.length === 0 ? 'empty' : 'ready')

  return (
    <ChartEnvelope
      title={title}
      subtitle={subtitle}
      state={resolvedState}
      caliber={caliber}
      timeWindow={timeWindow}
      emptyMessage={emptyMessage}
      actions={actions}
      table={table}
    >
      <ul className="space-y-3">
        {valid.map((it) => {
          const rowMax = it.max ?? max ?? 100
          const safeMax = rowMax > 0 ? rowMax : 1
          const pct = Math.max(0, (it.value / safeMax) * 100)
          const tone = it.tone && it.tone !== 'auto' ? it.tone : resolveTone(pct)
          const width = Math.min(100, pct)
          const display =
            it.display ?? `${it.value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}${unit}`
          return (
            <li key={it.label} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 truncate font-medium text-(--text-secondary)">{it.label}</span>
                <span className={cn('shrink-0 font-mono tabular-nums', TONE_TEXT[tone])}>
                  {valueFormatter ? valueFormatter(it.value, safeMax) : display}
                  <span className="ml-1.5 text-[10.5px] text-(--text-muted)">{pct.toFixed(0)}%</span>
                </span>
              </div>
              <div
                className="h-2 w-full overflow-hidden rounded-full bg-orbit-surface3"
                role="progressbar"
                aria-valuenow={Math.round(pct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={it.label}
              >
                <div
                  className={cn('h-full rounded-full transition-[width] duration-500', TONE_BAR[tone])}
                  style={{ width: `${width}%` }}
                />
              </div>
              {it.note && <p className="text-[10.5px] text-(--text-muted)">{it.note}</p>}
            </li>
          )
        })}
      </ul>
    </ChartEnvelope>
  )
}
