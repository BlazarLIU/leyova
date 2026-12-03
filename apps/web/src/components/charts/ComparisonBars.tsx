/**
 * ComparisonBars — 横向/纵向对比柱图，统一走 ChartEnvelope。
 */
import type { ReactNode } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CHART_AXIS, CHART_GRID, CHART_SERIES } from '@/constants/chartPalette'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface ComparisonBarSeries {
  key: string
  label: string
  color?: string
  fillOpacity?: number
  cellColors?: string[]
}

export interface ComparisonBarsProps {
  data: Array<Record<string, any>>
  categoryKey: string
  series: ComparisonBarSeries[]
  layout?: 'horizontal' | 'vertical'
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  actions?: ReactNode
  table?: ReactNode
  height?: number
  categoryWidth?: number
  barSize?: number
  showLabels?: boolean
  unit?: string
  labelFormatter?: (value: string) => string
  tooltipFormatter?: (value: number, name: string) => [string, string]
}

function defaultNumber(v: unknown, unit?: string): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v ?? '-')
  const text = n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return unit ? `${text}${unit}` : text
}

export function ComparisonBars({
  data,
  categoryKey,
  series,
  layout = 'vertical',
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  actions,
  table,
  height = 280,
  categoryWidth = 100,
  barSize = 18,
  showLabels = false,
  unit,
  labelFormatter,
  tooltipFormatter,
}: ComparisonBarsProps) {
  const resolvedState: ChartState = state || (data.length === 0 ? 'empty' : 'ready')
  const isVerticalLayout = layout === 'vertical'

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
      <div style={{ height }} className="w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            layout={layout}
            margin={{
              top: 8,
              right: showLabels ? 64 : 20,
              bottom: 8,
              left: isVerticalLayout ? 8 : 0,
            }}
            barSize={barSize}
            barGap={4}
          >
            <CartesianGrid
              stroke={CHART_GRID}
              strokeDasharray="3 3"
              horizontal={!isVerticalLayout}
              vertical={isVerticalLayout}
            />
            {isVerticalLayout ? (
              <>
                <XAxis
                  type="number"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: CHART_AXIS, fontSize: 11 }}
                  tickFormatter={(v) => defaultNumber(v)}
                />
                <YAxis
                  type="category"
                  dataKey={categoryKey}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: CHART_AXIS, fontSize: 12 }}
                  width={categoryWidth}
                  tickFormatter={labelFormatter}
                />
              </>
            ) : (
              <>
                <XAxis
                  dataKey={categoryKey}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: CHART_AXIS, fontSize: 11 }}
                  tickFormatter={labelFormatter}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: CHART_AXIS, fontSize: 11 }}
                  width={56}
                  tickFormatter={(v) => defaultNumber(v)}
                />
              </>
            )}
            <Tooltip
              contentStyle={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                color: 'var(--text-primary)',
                fontSize: 12,
              }}
              formatter={(value: any, name: any) =>
                tooltipFormatter
                  ? tooltipFormatter(Number(value), String(name))
                  : [defaultNumber(value, unit), String(name)]
              }
            />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 11, color: CHART_AXIS }} />}
            {series.map((s, si) => {
              const baseColor = s.color || CHART_SERIES[si % CHART_SERIES.length]
              return (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  fill={baseColor}
                  fillOpacity={s.fillOpacity ?? 0.85}
                  radius={isVerticalLayout ? [0, 4, 4, 0] : [4, 4, 0, 0]}
                  label={
                    showLabels
                      ? {
                          position: isVerticalLayout ? 'right' : 'top',
                          fill: CHART_AXIS,
                          fontSize: 11,
                          formatter: (v: unknown) => defaultNumber(v, unit),
                        }
                      : undefined
                  }
                >
                  {s.cellColors &&
                    data.map((_, di) => (
                      <Cell key={`${s.key}-${di}`} fill={s.cellColors![di % s.cellColors!.length]} />
                    ))}
                </Bar>
              )
            })}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </ChartEnvelope>
  )
}
