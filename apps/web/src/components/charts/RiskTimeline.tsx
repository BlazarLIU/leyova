/**
 * RiskTimeline — 合规风险时间轴（Wave 2 P0 页面补齐）
 *
 * 按生效时间排序展示规则变更节点，标注 7 天内即将生效与已生效；
 * 纯 DOM 渲染，统一由 ChartEnvelope 包裹。
 */

import { AlertTriangle, Clock } from 'lucide-react'
import { ChartEnvelope } from './ChartEnvelope'
import type { ChartCaliber } from './ChartEnvelope'
import { cn } from '@/utils/cn'
import { shanghaiDateOf } from '@/utils/date'

export type RiskSeverity = 'critical' | 'high' | 'medium' | 'low'

export interface RiskTimelineItem {
  id: string | number
  /** 生效日期（ISO 或 YYYY-MM-DD），缺失时回退到变更时间 */
  date: string | null
  title: string
  severity: RiskSeverity
  platform?: string
  changeType?: string
  isRead?: boolean
}

export interface RiskTimelineProps {
  items: RiskTimelineItem[]
  title?: string
  timeWindow?: string
  className?: string
  onSelect?: (id: string | number) => void
}

const SEVERITY_LABEL: Record<RiskSeverity, string> = {
  critical: '极高危',
  high: '高危',
  medium: '中危',
  low: '低危',
}

const SEVERITY_DOT: Record<RiskSeverity, string> = {
  critical: 'bg-orbit-danger',
  high: 'bg-orbit-warning',
  medium: 'bg-orbit-accent-deep',
  low: 'bg-orbit-success',
}

const SEVERITY_TEXT: Record<RiskSeverity, string> = {
  critical: 'text-status-danger',
  high: 'text-status-warning',
  medium: 'text-[var(--text-secondary)]',
  low: 'text-status-success',
}

const CHANGE_LABEL: Record<string, string> = {
  new: '全新发布',
  revised: '规则修订',
  repealed: '废止',
}

const dayMs = 24 * 60 * 60 * 1000

function toDate(value: string | null): Date | null {
  if (!value) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

export function RiskTimeline({ items, title = '风险时间轴 · 规则生效节点', timeWindow, className, onSelect }: RiskTimelineProps) {
  const now = Date.now()
  const sorted = [...items].sort((a, b) => {
    const ta = toDate(a.date)?.getTime() ?? Number.POSITIVE_INFINITY
    const tb = toDate(b.date)?.getTime() ?? Number.POSITIVE_INFINITY
    return ta - tb
  })
  const upcoming = sorted.filter((i) => {
    const t = toDate(i.date)?.getTime()
    return t != null && t >= now && t - now <= 7 * dayMs
  }).length

  const caliber: ChartCaliber[] = [
    { label: '排序', value: '按生效日期升序' },
    { label: '提示', value: `${upcoming} 条 7 天内生效` },
  ]

  return (
    <ChartEnvelope
      title={title}
      state={sorted.length === 0 ? 'empty' : 'ready'}
      emptyMessage="当前筛选条件下暂无规则生效节点。"
      timeWindow={timeWindow}
      caliber={caliber}
      className={className}
    >
      <ol className="relative ml-2 border-l border-[var(--border)] pl-4">
        {sorted.map((item) => {
          const date = toDate(item.date)
          const diff = date ? date.getTime() - now : null
          const isUpcoming = diff != null && diff >= 0 && diff <= 7 * dayMs
          const isFuture = diff != null && diff > 0
          return (
            <li key={item.id} className="relative pb-4 last:pb-0">
              <span
                className={cn(
                  'absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-orbit-surface',
                  SEVERITY_DOT[item.severity],
                  isUpcoming && 'animate-pulse',
                )}
              />
              <button
                type="button"
                onClick={() => onSelect?.(item.id)}
                disabled={!onSelect}
                className={cn(
                  'w-full rounded-lg px-2 py-1.5 text-left transition-colors',
                  onSelect && 'hover:bg-orbit-surface2/60',
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[10.5px] text-[var(--text-subtle)]">
                    {date ? shanghaiDateOf(date) : '未标注生效日'}
                  </span>
                  {item.platform && (
                    <span className="rounded bg-orbit-surface2 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                      {item.platform}
                    </span>
                  )}
                  <span className={cn('text-[10px] font-bold', SEVERITY_TEXT[item.severity])}>
                    {SEVERITY_LABEL[item.severity]}
                  </span>
                  {item.changeType && (
                    <span className="text-[10px] text-[var(--text-subtle)]">{CHANGE_LABEL[item.changeType] || item.changeType}</span>
                  )}
                  {isUpcoming && (
                    <span className="inline-flex items-center gap-0.5 rounded border border-orbit-warning/40 bg-orbit-warning/10 px-1.5 py-0.5 text-[10px] font-bold text-status-warning">
                      <Clock className="h-2.5 w-2.5" />
                      7 天内生效
                    </span>
                  )}
                  {!item.isRead && (
                    <span className="inline-flex items-center gap-0.5 rounded border border-orbit-danger/30 bg-orbit-danger/10 px-1.5 py-0.5 text-[10px] font-bold text-status-danger">
                      <AlertTriangle className="h-2.5 w-2.5" />
                      未读
                    </span>
                  )}
                </div>
                <p className={cn('mt-0.5 truncate text-[12px]', isFuture ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
                  {item.title}
                </p>
              </button>
            </li>
          )
        })}
      </ol>
    </ChartEnvelope>
  )
}
