/**
 * DecisionMatrix — 决策方案对比矩阵（Wave 2）
 *
 * 统一由 ChartEnvelope 包裹，强制四态 + 口径标签；
 * 不直接渲染 Recharts，纯 DOM 表格 + 分数条，避免页面层裸写图表。
 */

import { Check } from 'lucide-react'
import { cn } from '@/utils/cn'
import { ChartEnvelope } from './ChartEnvelope'
import type { DecisionMatrixRowItem } from '@/services/ai-ops-data'

export interface DecisionMatrixProps {
  rows: DecisionMatrixRowItem[]
  selectedKey?: string | null
  recommendedKey?: string | null
  onSelect?: (optionKey: string) => void
  title?: string
  timeWindow?: string
  className?: string
}

const RISK_STYLE: Record<string, string> = {
  R0: 'text-[var(--text-muted)] border-[var(--border)]',
  R1: 'text-status-success border-orbit-success/30 bg-orbit-success/10',
  R2: 'text-status-warning border-orbit-warning/30 bg-orbit-warning/10',
  R3: 'text-status-danger border-orbit-danger/30 bg-orbit-danger/10',
  R4: 'text-status-danger border-orbit-danger/40 bg-orbit-danger/20',
}

const fmt = (v: number | null, unit = '') =>
  v == null ? '不可评估' : `${v > 0 ? '+' : ''}${v.toLocaleString()}${unit}`

export function DecisionMatrix({
  rows,
  selectedKey,
  recommendedKey,
  onSelect,
  title = 'DecisionMatrix · 多方案比选沙盘',
  timeWindow,
  className,
}: DecisionMatrixProps) {
  const scorable = rows.filter((r) => r.score != null)
  const state = rows.length === 0 ? 'empty' : scorable.length === 0 ? 'gate_blocked' : 'ready'

  return (
    <ChartEnvelope
      title={title}
      state={state}
      timeWindow={timeWindow}
      caliber={[
        { label: '口径', value: '确定性分解 · 非 LLM 估计' },
        { label: '推荐', value: '仅作提示，选定必须人工确认' },
      ]}
      gateMessage="关键经营数值缺失，方案无法定量比较；可先执行数据门禁诊断，或选择「不做」终止决策。"
      className={className}
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] border-collapse text-[12px]">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">
              <th className="px-3 py-2 font-semibold">方案</th>
              <th className="px-3 py-2 font-semibold">GMV 增量</th>
              <th className="px-3 py-2 font-semibold">净利增量</th>
              <th className="px-3 py-2 font-semibold">执行成本</th>
              <th className="px-3 py-2 font-semibold">风险</th>
              <th className="px-3 py-2 font-semibold">可逆性</th>
              <th className="px-3 py-2 font-semibold">推荐分</th>
              <th className="px-3 py-2 font-semibold" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const isSelected = selectedKey === row.optionKey
              const isRecommended = recommendedKey === row.optionKey
              return (
                <tr
                  key={row.optionKey}
                  onClick={() => onSelect?.(row.optionKey)}
                  className={cn(
                    'border-t border-[var(--border)] transition-colors',
                    onSelect && 'cursor-pointer hover:bg-orbit-surface2/60',
                    isSelected && 'bg-orbit-success/10',
                  )}
                >
                  <td className="max-w-[240px] px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-[var(--text-primary)]">{row.label}</span>
                      {isRecommended && (
                        <span className="rounded bg-orbit-accent/40 px-1.5 py-0.5 text-[10px] font-bold text-orbit-ink dark:bg-orbit-accent/20 dark:text-orbit-accent">
                          推荐
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10.5px] text-[var(--text-subtle)]">{row.optionKey}</span>
                  </td>
                  <td className="px-3 py-2.5 font-mono">{fmt(row.expectedGmvDelta, ' 元')}</td>
                  <td className="px-3 py-2.5 font-mono">{fmt(row.expectedNetProfitDelta, ' 元')}</td>
                  <td className="px-3 py-2.5 font-mono">
                    {row.executionCost == null ? '不可评估' : row.executionCost === 0 ? '0' : `¥${row.executionCost}`}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className={cn('rounded border px-1.5 py-0.5 text-[10.5px] font-bold', RISK_STYLE[row.riskLevel])}>
                      {row.riskLevel}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-[11px] text-[var(--text-muted)]">{row.reversibility}</td>
                  <td className="px-3 py-2.5">
                    {row.score == null ? (
                      <span className="text-[11px] text-[var(--text-subtle)]">不可评估</span>
                    ) : (
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-20 overflow-hidden rounded-full bg-orbit-surface2">
                          <div
                            className="h-full rounded-full bg-orbit-accent-deep"
                            style={{ width: `${Math.max(2, Math.min(100, row.score))}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px]">{row.score}</span>
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    {onSelect && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          onSelect(row.optionKey)
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors',
                          isSelected
                            ? 'border-orbit-success/50 bg-orbit-success/20 text-status-ai'
                            : 'border-[var(--border)] text-[var(--text-secondary)] hover:bg-orbit-surface2',
                        )}
                      >
                        {isSelected && <Check className="h-3 w-3" />}
                        {isSelected ? '已选' : '选定'}
                      </button>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </ChartEnvelope>
  )
}
