/**
 * HeatmapChart — 二维热力分布图（如时段 × 维度），统一走 ChartEnvelope。
 */
import type { ReactNode } from 'react'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface HeatmapCell {
  row: string
  col: string
  value: number
  label?: string
}

export interface HeatmapChartProps {
  rows: string[]
  cols: string[]
  cells: HeatmapCell[]
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  unit?: string
  actions?: ReactNode
  table?: ReactNode
}

export function HeatmapChart({
  rows,
  cols,
  cells,
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  unit = '',
  actions,
  table,
}: HeatmapChartProps) {
  const resolvedState: ChartState = state || (rows.length === 0 || cols.length === 0 || cells.length === 0 ? 'empty' : 'ready')
  const map = new Map<string, HeatmapCell>()
  let maxVal = 0
  for (const cell of cells) {
    map.set(`${cell.row}::${cell.col}`, cell)
    if (cell.value > maxVal) maxVal = cell.value
  }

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
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              <th className="py-1.5 pr-3 text-left font-medium text-[var(--text-muted)]" />
              {cols.map((col) => (
                <th key={col} className="px-1.5 py-1.5 text-center font-medium text-[var(--text-muted)]">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row}>
                <td className="whitespace-nowrap py-1 pr-3 font-medium text-[var(--text-secondary)]">{row}</td>
                {cols.map((col) => {
                  const cell = map.get(`${row}::${col}`)
                  const val = cell?.value ?? 0
                  const ratio = maxVal > 0 ? Math.min(1, Math.max(0, val / maxVal)) : 0
                  const alpha = val > 0 ? 0.1 + ratio * 0.72 : 0.04
                  return (
                    <td key={col} className="p-0.5">
                      <div
                        title={`${row} / ${col}: ${val}${unit}`}
                        style={{ backgroundColor: `rgba(244, 41, 2, ${alpha.toFixed(2)})` }}
                        className="flex h-7 items-center justify-center rounded border border-orbit-border/40 px-1.5 tabular-nums font-medium text-[var(--text-primary)]"
                      >
                        {cell?.label || (val > 0 ? `${val.toLocaleString('zh-CN')}${unit}` : '—')}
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
