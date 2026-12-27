/**
 * TrendChart — 趋势图（面积 + 折线），统一走 ChartEnvelope。
 * 页面层禁止再直接 import Recharts 图表容器。
 */
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { CHART_AXIS, CHART_GRID, CHART_SERIES } from '@/constants/chartPalette'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface TrendSeries {
  key: string
  label: string
  color?: string
  /** area = 面积（默认），line = 折线 */
  variant?: 'area' | 'line'
}

export interface TrendBand {
  /** 区间下界字段 */
  lowerKey: string
  /** 区间上界字段 */
  upperKey: string
  label?: string
  color?: string
}

export interface TrendChartProps {
  data: Array<Record<string, any>>
  xKey: string
  series: TrendSeries[]
  /** 可选预测/置信区间带（用堆叠面积实现填充） */
  band?: TrendBand
  title?: React.ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  gateMessage?: string
  emptyMessage?: string
  height?: number
  unit?: string
  yDomain?: [number | string, number | string]
  table?: React.ReactNode
  actions?: React.ReactNode
}

function formatNumber(v: any, unit?: string) {
  if (v == null || v === '') return '-'
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v)
  const text = Math.abs(n) >= 10000 ? n.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : n.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return unit ? `${text}${unit}` : text
}

export function TrendChart({
  data,
  xKey,
  series,
  band,
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  gateMessage,
  emptyMessage,
  height = 260,
  unit,
  yDomain,
  table,
  actions,
}: TrendChartProps) {
  const resolvedState: ChartState = state || (data.length === 0 ? 'empty' : 'ready')
  const chartData = band
    ? data.map((row) => {
        const lower = Number(row[band.lowerKey])
        const upper = Number(row[band.upperKey])
        const valid = Number.isFinite(lower) && Number.isFinite(upper)
        return {
          ...row,
          __bandLower: valid ? Math.min(lower, upper) : null,
          __bandSpread: valid ? Math.max(0, Math.max(lower, upper) - Math.min(lower, upper)) : null,
        }
      })
    : data
  const bandColor = band?.color || CHART_SERIES[3]

  return (
    <ChartEnvelope
      title={title}
      subtitle={subtitle}
      state={resolvedState}
      caliber={caliber}
      timeWindow={timeWindow}
      gateMessage={gateMessage}
      emptyMessage={emptyMessage}
      table={table}
      actions={actions}
    >
      <div style={{ height }} className="w-full">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={chartData} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
            <defs>
              {series.map((s, i) => {
                const color = s.color || CHART_SERIES[i % CHART_SERIES.length]
                return (
                  <linearGradient key={s.key} id={`trend-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={color} stopOpacity={0.02} />
                  </linearGradient>
                )
              })}
            </defs>
            {band && (
              <>
                <Area
                  type="monotone"
                  dataKey="__bandLower"
                  stackId="trend-band"
                  stroke="none"
                  fill="none"
                  fillOpacity={0}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="__bandSpread"
                  stackId="trend-band"
                  name={band.label || '预测区间'}
                  stroke="none"
                  fill={bandColor}
                  fillOpacity={0.16}
                  dot={false}
                  activeDot={false}
                />
              </>
            )}
            <CartesianGrid stroke={CHART_GRID} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey={xKey} stroke={CHART_AXIS} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
            <YAxis
              stroke={CHART_AXIS}
              domain={yDomain}
              tick={{ fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={52}
              tickFormatter={(v) => formatNumber(v)}
            />
            <Tooltip
              formatter={(v: any) => formatNumber(v, unit)}
              contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid var(--border)' }}
            />
            {series.length > 1 && <Legend wrapperStyle={{ fontSize: 11 }} />}
            {series.map((s, i) => {
              const color = s.color || CHART_SERIES[i % CHART_SERIES.length]
              return s.variant === 'line' ? (
                <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={color} strokeWidth={2} dot={false} />
              ) : (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={color}
                  strokeWidth={2}
                  fill={`url(#trend-${s.key})`}
                  dot={false}
                />
              )
            })}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </ChartEnvelope>
  )
}
