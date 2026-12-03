/**
 * FunnelChart — 场次转化漏斗（Wave 2 P0 页面补齐）
 *
 * 纯 DOM 漏斗：曝光 → 观看 → 商品曝光 → 商品点击 → 成交；
 * 统一由 ChartEnvelope 包裹，缺数据时进入 gate_blocked 态，不用 0 冒充。
 */

import type { ReactNode } from 'react'
import { ChartEnvelope } from './ChartEnvelope'
import type { ChartCaliber } from './ChartEnvelope'
import { cn } from '@/utils/cn'

export interface FunnelLevel {
  name: string
  count: number
  conversionRate?: number | null
  dropOff?: number | null
}

export interface FunnelChartProps {
  levels: FunnelLevel[]
  title?: string
  subtitle?: string
  timeWindow?: string
  caliber?: ChartCaliber[]
  gateBlocked?: boolean
  gateMessage?: string
  table?: ReactNode
  className?: string
}

const fmtCount = (n: number) =>
  n >= 10000 ? `${(n / 10000).toFixed(2)}w` : n.toLocaleString('zh-CN')

export function FunnelChart({
  levels,
  title = '场次转化漏斗',
  subtitle,
  timeWindow,
  caliber,
  gateBlocked,
  gateMessage,
  table,
  className,
}: FunnelChartProps) {
  const top = levels[0]?.count || 0
  const hasVolume = top > 0 && levels.some((l) => l.count > 0)
  const state = gateBlocked || !hasVolume ? 'gate_blocked' : 'ready'

  return (
    <ChartEnvelope
      title={title}
      subtitle={subtitle}
      state={state}
      gateMessage={gateMessage || '该场次缺少曝光/观看/点击链路数据，漏斗不做补零估算。'}
      timeWindow={timeWindow}
      caliber={caliber || [{ label: '口径', value: '仅统计已完成场次 · 同场次汇总' }]}
      table={table}
      className={className}
    >
      <div className="space-y-1">
        {levels.map((level, idx) => {
          const widthPct = top > 0 ? Math.max(4, (level.count / top) * 100) : 0
          const isLast = idx === levels.length - 1
          return (
            <div key={level.name}>
              <div className="flex items-center gap-3">
                <span className="w-[86px] shrink-0 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  {level.name}
                </span>
                <div className="flex-1">
                  <div
                    className={cn(
                      'flex h-9 items-center justify-center rounded-md font-mono text-[12px] font-bold text-white transition-all',
                      idx === 0
                        ? 'bg-orbit-primary/80'
                        : isLast
                          ? 'bg-orbit-success/80'
                          : 'bg-orbit-accent-deep/70',
                    )}
                    style={{ width: `${widthPct}%` }}
                  >
                    {fmtCount(level.count)}
                  </div>
                </div>
                <div className="w-[92px] shrink-0 text-right">
                  {idx === 0 ? (
                    <span className="text-[10.5px] text-[var(--text-subtle)]">入口</span>
                  ) : (
                    <>
                      <p className="font-mono text-[11px] font-bold text-[var(--text-primary)]">
                        {level.conversionRate == null ? '—' : `${level.conversionRate}%`}
                      </p>
                      <p className="font-mono text-[9.5px] text-status-danger">
                        流失 {level.dropOff == null ? '—' : fmtCount(level.dropOff)}
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </ChartEnvelope>
  )
}
