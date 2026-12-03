/**
 * Sparkline — 指标卡底部轻量面积趋势线（统一由 components/charts 收口 Recharts）。
 */
import { Area, AreaChart, ResponsiveContainer } from 'recharts'

export interface SparklineProps {
  id: string
  data: Array<Record<string, any>>
  dataKey?: string
  color: string
  height?: number
}

export function Sparkline({ id, data, dataKey = 'value', color, height = 44 }: SparklineProps) {
  return (
    <div style={{ height }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`spark-${id}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <Area
            type="monotone"
            dataKey={dataKey}
            stroke={color}
            strokeWidth={1.75}
            fill={`url(#spark-${id})`}
            dot={false}
            isAnimationActive
            animationDuration={700}
            animationEasing="ease-out"
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
