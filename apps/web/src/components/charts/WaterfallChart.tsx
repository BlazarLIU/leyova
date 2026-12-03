/**
 * WaterfallChart — P&L 经营瀑布图（Wave 2）
 *
 * 纯 SVG/DOM 实现，不依赖 Recharts；统一由 ChartEnvelope 包裹，带四态与口径标签。
 * 数据口径：支付 GMV → 退款 → 平台扣点 → 商品成本 → 投流 → 真实净利。
 */

import { ChartEnvelope } from './ChartEnvelope'
import type { ChartCaliber } from './ChartEnvelope'
import { cn } from '@/utils/cn'

export interface WaterfallItem {
  item: string
  amount: number
  isCost: boolean
  rate?: string
  description?: string
}

export interface WaterfallChartProps {
  items: WaterfallItem[]
  netProfit?: number | null
  /** 最终一行的标签，默认「最终经营净利」 */
  netLabel?: string
  title?: string
  subtitle?: string
  timeWindow?: string
  caliber?: ChartCaliber[]
  gateBlocked?: boolean
  gateMessage?: string
  className?: string
}

const fmt = (n: number) =>
  `¥${n.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`

export function WaterfallChart({
  items,
  netProfit,
  netLabel = '最终经营净利',
  title = '经营利润瀑布（GMV → 净利）',
  subtitle,
  timeWindow,
  caliber,
  gateBlocked,
  gateMessage,
  className,
}: WaterfallChartProps) {
  const steps: Array<{ item: string; start: number; end: number; amount: number; isCost: boolean; rate?: string; description?: string }> = []
  let cursor = 0
  for (const it of items) {
    const start = cursor
    const end = it.isCost ? cursor - Math.abs(it.amount) : cursor + it.amount
    steps.push({ ...it, start, end })
    cursor = end
  }
  const scaleMax = Math.max(1, ...steps.flatMap((s) => [Math.abs(s.start), Math.abs(s.end)]))
  const state = gateBlocked ? 'gate_blocked' : items.length === 0 ? 'empty' : 'ready'

  return (
    <ChartEnvelope
      title={title}
      subtitle={subtitle}
      state={state}
      gateMessage={gateMessage}
      timeWindow={timeWindow}
      caliber={caliber || [{ label: '口径', value: '支付/结算分列 · 缺失成本不补零' }]}
      className={className}
    >
      <div className="space-y-1.5">
        {steps.map((s, idx) => {
          const left = Math.min(Math.abs(s.start), Math.abs(s.end)) / scaleMax
          const width = Math.max(0.012, Math.abs(s.end - s.start) / scaleMax)
          const positive = s.end >= s.start
          return (
            <div key={`${s.item}-${idx}`} className="grid grid-cols-[130px_1fr_110px] items-center gap-3">
              <div className="min-w-0">
                <p className="truncate text-[11.5px] font-semibold text-[var(--text-secondary)]">{s.item}</p>
                {s.rate && <p className="font-mono text-[10px] text-[var(--text-subtle)]">{s.rate}</p>}
              </div>
              <div className="relative h-6 rounded bg-orbit-surface2/60">
                <div
                  className={cn(
                    'absolute top-1 h-4 rounded-sm transition-all',
                    positive ? 'bg-orbit-success/70' : 'bg-orbit-danger/60',
                  )}
                  style={{ left: `${left * 100}%`, width: `${width * 100}%` }}
                  title={s.description}
                />
              </div>
              <span
                className={cn(
                  'text-right font-mono text-[11.5px] font-bold',
                  positive ? 'text-status-success' : 'text-status-danger',
                )}
              >
                {positive ? '+' : '-'}
                {fmt(Math.abs(s.amount))}
              </span>
            </div>
          )
        })}
      </div>

      <div className="mt-3 flex items-center justify-between rounded-lg border border-orbit-success/30 bg-orbit-success/10 px-3 py-2">
        <span className="text-[11.5px] font-bold text-status-success">{netLabel}</span>
        <span className="font-mono text-[15px] font-extrabold text-status-success">
          {netProfit == null ? '不可评估' : fmt(netProfit)}
        </span>
      </div>
    </ChartEnvelope>
  )
}
