/**
 * DistributionChart — 分布图（气泡散点效率矩阵 / 直方分布柱图），统一走 ChartEnvelope。
 */
import type { ReactNode } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts'
import { CHART_AXIS, CHART_GRID, CHART_SERIES } from '@/constants/chartPalette'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'

export interface DistributionChartProps {
  variant?: 'histogram' | 'scatter'
  data: Array<Record<string, any>>
  xKey: string
  yKey: string
  zKey?: string
  labelKey?: string
  xLabel?: string
  yLabel?: string
  medianX?: number
  medianY?: number
  colors?: string[]
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  height?: number
  actions?: ReactNode
  table?: ReactNode
  scatterTooltip?: (entry: Record<string, any>) => ReactNode
}

export function DistributionChart({
  variant = 'histogram',
  data,
  xKey,
  yKey,
  zKey,
  labelKey,
  xLabel,
  yLabel,
  medianX,
  medianY,
  colors = CHART_SERIES as unknown as string[],
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  height = 340,
  actions,
  table,
  scatterTooltip,
}: DistributionChartProps) {
  const resolvedState: ChartState = state || (data.length === 0 ? 'empty' : 'ready')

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
          {variant === 'scatter' ? (
            <ScatterChart margin={{ top: 16, right: 24, bottom: 20, left: 8 }}>
              <XAxis
                type="number"
                dataKey={xKey}
                name={xLabel || xKey}
                axisLine={false}
                tickLine={false}
                tick={{ fill: CHART_AXIS, fontSize: 11 }}
                label={
                  xLabel
                    ? { value: xLabel, position: 'bottom', fill: CHART_AXIS, fontSize: 11, offset: 4 }
                    : undefined
                }
              />
              <YAxis
                type="number"
                dataKey={yKey}
                name={yLabel || yKey}
                axisLine={false}
                tickLine={false}
                tick={{ fill: CHART_AXIS, fontSize: 11 }}
                label={
                  yLabel
                    ? { value: yLabel, angle: -90, position: 'insideLeft', fill: CHART_AXIS, fontSize: 11, offset: 0 }
                    : undefined
                }
              />
              {zKey && <ZAxis type="number" dataKey={zKey} range={[60, 480]} />}
              <Tooltip
                cursor={{ strokeDasharray: '4 4' }}
                content={
                  scatterTooltip
                    ? ({ active, payload }: any) =>
                        active && payload?.[0]?.payload ? scatterTooltip(payload[0].payload) : null
                    : undefined
                }
              />
              {medianX !== undefined && (
                <ReferenceLine x={medianX} stroke={CHART_AXIS} strokeDasharray="6 3" strokeWidth={1} />
              )}
              {medianY !== undefined && (
                <ReferenceLine y={medianY} stroke={CHART_AXIS} strokeDasharray="6 3" strokeWidth={1} />
              )}
              <Scatter data={data} shape="circle">
                {data.map((entry, idx) => (
                  <Cell
                    key={String((labelKey && entry[labelKey]) || idx)}
                    fill={colors[idx % colors.length]}
                    fillOpacity={0.78}
                  />
                ))}
              </Scatter>
            </ScatterChart>
          ) : (
            <BarChart data={data} margin={{ top: 8, right: 16, bottom: 8, left: 0 }}>
              <CartesianGrid stroke={CHART_GRID} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey={xKey} stroke={CHART_AXIS} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
              <YAxis stroke={CHART_AXIS} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={52} />
              <Tooltip
                contentStyle={{
                  backgroundColor: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  color: 'var(--text-primary)',
                  fontSize: 12,
                }}
              />
              <Bar dataKey={yKey} name={yLabel || yKey} fill={colors[0]} radius={[4, 4, 0, 0]} />
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    </ChartEnvelope>
  )
}
