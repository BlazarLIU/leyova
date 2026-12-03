/**
 * RadarChart — 多维能力雷达图，统一走 ChartEnvelope。
 */
import type { ReactNode } from 'react'
import {
  Legend,
  PolarAngleAxis,
  PolarGrid,
  PolarRadiusAxis,
  Radar,
  RadarChart as RechartsRadarChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts'
import { CHART_AXIS, CHART_GRID, CHART_SERIES } from '@/constants/chartPalette'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface RadarSeries {
  key: string
  label: string
  color?: string
}

export interface RadarChartProps {
  data: Array<Record<string, any>>
  angleKey: string
  series: RadarSeries[]
  domain?: [number, number]
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  height?: number
  actions?: ReactNode
  table?: ReactNode
}

export function RadarChart({
  data,
  angleKey,
  series,
  domain = [0, 100],
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  height = 320,
  actions,
  table,
}: RadarChartProps) {
  const resolvedState: ChartState = state || (data.length === 0 || series.length === 0 ? 'empty' : 'ready')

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
          <RechartsRadarChart data={data}>
            <PolarGrid stroke={CHART_GRID} />
            <PolarAngleAxis dataKey={angleKey} tick={{ fill: CHART_AXIS, fontSize: 12 }} />
            <PolarRadiusAxis angle={90} domain={domain} tick={{ fill: CHART_AXIS, fontSize: 10 }} />
            <Tooltip
              contentStyle={{
                backgroundColor: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                color: 'var(--text-primary)',
                fontSize: 12,
              }}
            />
            {series.map((s, i) => {
              const color = s.color || CHART_SERIES[i % CHART_SERIES.length]
              return (
                <Radar
                  key={s.key}
                  name={s.label}
                  dataKey={s.key}
                  stroke={color}
                  fill={color}
                  fillOpacity={0.16}
                />
              )
            })}
            <Legend wrapperStyle={{ fontSize: 12, color: CHART_AXIS }} />
          </RechartsRadarChart>
        </ResponsiveContainer>
      </div>
    </ChartEnvelope>
  )
}
