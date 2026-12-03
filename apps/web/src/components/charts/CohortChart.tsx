/**
 * CohortChart — 留存与复购同期群矩阵，统一走 ChartEnvelope。
 */
import type { ReactNode } from 'react'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface CohortRow {
  cohort: string
  size: number
  /** 各周期留存率（0~100） */
  periods: Array<number | null>
}

export interface CohortChartProps {
  periodLabels: string[]
  rows: CohortRow[]
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  actions?: ReactNode
  table?: ReactNode
}

export function CohortChart({
  periodLabels,
  rows,
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  actions,
  table,
}: CohortChartProps) {
  const resolvedState: ChartState = state || (rows.length === 0 ? 'empty' : 'ready')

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
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-orbit-border text-[var(--text-muted)]">
              <th className="py-2 pr-3 text-left font-medium">同期群</th>
              <th className="px-2 py-2 text-right font-medium">初始样本</th>
              {periodLabels.map((label) => (
                <th key={label} className="px-2 py-2 text-center font-medium">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.cohort} className="border-b border-orbit-border/50">
                <td className="whitespace-nowrap py-2 pr-3 font-medium text-[var(--text-primary)]">{row.cohort}</td>
                <td className="px-2 py-2 text-right tabular-nums text-[var(--text-secondary)]">
                  {row.size.toLocaleString('zh-CN')}
                </td>
                {periodLabels.map((_, idx) => {
                  const pct = row.periods[idx]
                  if (pct == null || !Number.isFinite(pct)) {
                    return (
                      <td key={idx} className="px-1.5 py-1.5 text-center text-[var(--text-subtle)]">
                        —
                      </td>
                    )
                  }
                  const alpha = 0.08 + (Math.min(100, Math.max(0, pct)) / 100) * 0.55
                  return (
                    <td key={idx} className="p-1">
                      <div
                        style={{ backgroundColor: `rgba(244, 41, 2, ${alpha.toFixed(2)})` }}
                        className="rounded px-2 py-1 text-center font-medium tabular-nums text-[var(--text-primary)]"
                      >
                        {pct.toFixed(1)}%
                      </div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartEnvelope>
  )
}
