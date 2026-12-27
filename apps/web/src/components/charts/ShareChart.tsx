/**
 * ShareChart — 构成占比图（环图 / 100% 堆叠条），统一走 ChartEnvelope。
 * 适用于平台占比、公私域占比、库存构成、货盘结构等「整体—部分」分析。
 */
import type { ReactNode } from 'react'
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts'
import { CHART_SERIES } from '@/constants/chartPalette'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface ShareDatum {
  name: string
  value: number
  color?: string
}

export interface ShareChartProps {
  data: ShareDatum[]
  variant?: 'donut' | 'stacked'
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  unit?: string
  actions?: ReactNode
  table?: ReactNode
  height?: number
  valueFormatter?: (value: number) => string
}

function defaultFormat(v: number, unit?: string): string {
  const text = v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return unit ? `${text}${unit}` : text
}

/** 按色块亮度自动选择高对比文字色（防止浅绿/浅黄/浅灰条上白字不可读） */
function contrastLabelColor(hex: string): '#141414' | '#FFFFFF' {
  const m = hex.trim().match(/^#([0-9a-f]{6})$/i)
  if (!m) return '#FFFFFF'
  const n = parseInt(m[1], 16)
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return lum > 0.24 ? '#141414' : '#FFFFFF'
}

export function ShareChart({
  data,
  variant = 'donut',
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  unit,
  actions,
  table,
  height = 240,
  valueFormatter,
}: ShareChartProps) {
  const rows = data.filter((d) => Number.isFinite(d.value) && d.value > 0)
  const total = rows.reduce((sum, d) => sum + d.value, 0)
  const resolvedState: ChartState = state || (rows.length === 0 || total <= 0 ? 'empty' : 'ready')
  const fmt = (v: number) => (valueFormatter ? valueFormatter(v) : defaultFormat(v, unit))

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
      {variant === 'stacked' ? (
        <div className="space-y-3">
          <div
            className="flex h-7 w-full overflow-hidden rounded-md"
            role="img"
            aria-label={`构成占比：${rows.map((r) => `${r.name} ${((r.value / total) * 100).toFixed(1)}%`).join('，')}`}
          >
            {rows.map((d, i) => {
              const color = d.color || CHART_SERIES[i % CHART_SERIES.length]
              const pct = (d.value / total) * 100
              return (
                <div
                  key={d.name}
                  className="flex items-center justify-center overflow-hidden whitespace-nowrap text-[10px] font-semibold"
                  style={{ width: `${pct}%`, backgroundColor: color, color: contrastLabelColor(color) }}
                  title={`${d.name}：${fmt(d.value)}（${pct.toFixed(1)}%）`}
                >
                  {pct >= 12 ? `${d.name} ${pct.toFixed(0)}%` : ''}
                </div>
              )
            })}
          </div>
          <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {rows.map((d, i) => {
              const color = d.color || CHART_SERIES[i % CHART_SERIES.length]
              const pct = (d.value / total) * 100
              return (
                <li key={d.name} className="flex items-center justify-between gap-3 text-[11.5px]">
                  <span className="flex min-w-0 items-center gap-1.5 text-(--text-secondary)">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
                    <span className="truncate">{d.name}</span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-(--text-muted)">
                    {fmt(d.value)} · {pct.toFixed(1)}%
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <div className="grid grid-cols-1 items-center gap-4 sm:grid-cols-[minmax(180px,240px)_1fr]">
          <div style={{ height }} className="w-full" role="img" aria-label={`构成占比：${rows.map((r) => `${r.name} ${((r.value / total) * 100).toFixed(1)}%`).join('，')}`}>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={rows}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="58%"
                  outerRadius="86%"
                  paddingAngle={rows.length > 1 ? 1.5 : 0}
                  stroke="none"
                >
                  {rows.map((d, i) => (
                    <Cell key={d.name} fill={d.color || CHART_SERIES[i % CHART_SERIES.length]} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={(v: any, name: any) => {
                    const n = Number(v)
                    const pct = total > 0 ? (n / total) * 100 : 0
                    return [`${fmt(n)}（${pct.toFixed(1)}%）`, String(name)]
                  }}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid var(--border)' }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="space-y-1.5">
            {rows.map((d, i) => {
              const color = d.color || CHART_SERIES[i % CHART_SERIES.length]
              const pct = (d.value / total) * 100
              return (
                <li key={d.name} className="flex items-center justify-between gap-3 text-xs">
                  <span className="flex min-w-0 items-center gap-1.5 text-(--text-secondary)">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
                    <span className="truncate">{d.name}</span>
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-(--text-muted)">
                    {fmt(d.value)} · {pct.toFixed(1)}%
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </ChartEnvelope>
  )
}
