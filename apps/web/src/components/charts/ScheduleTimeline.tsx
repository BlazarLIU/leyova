/**
 * ScheduleTimeline — 排班/活动/任务的时间轴（轻量甘特），统一走 ChartEnvelope。
 * 纯 DOM 渲染，支持跨天区间与单日节点，自动按数据范围生成刻度。
 */
import type { ReactNode } from 'react'
import { ChartEnvelope, type ChartCaliber, type ChartState } from './ChartEnvelope'
import { CHART_SERIES } from '@/constants/chartPalette'

export interface TimelineItem {
  id: string | number
  label: string
  start: string
  end?: string
  group?: string
  color?: string
  meta?: string
}

export interface ScheduleTimelineProps {
  items: TimelineItem[]
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  caliber?: ChartCaliber[]
  timeWindow?: string
  emptyMessage?: string
  actions?: ReactNode
  table?: ReactNode
  onSelect?: (item: TimelineItem) => void
}

const DAY = 24 * 60 * 60 * 1000

function parseDate(v?: string): number | null {
  if (!v) return null
  const t = new Date(v).getTime()
  return Number.isNaN(t) ? null : t
}

function fmtDay(t: number): string {
  const d = new Date(t)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${m}-${day}`
}

export function ScheduleTimeline({
  items,
  title,
  subtitle,
  state,
  caliber,
  timeWindow,
  emptyMessage,
  actions,
  table,
  onSelect,
}: ScheduleTimelineProps) {
  const valid = items
    .map((it) => {
      const s = parseDate(it.start)
      if (s == null) return null
      const e = parseDate(it.end) ?? s
      return { item: it, start: s, end: Math.max(s, e) }
    })
    .filter((v): v is { item: TimelineItem; start: number; end: number } => v != null)

  const resolvedState: ChartState = state || (valid.length === 0 ? 'empty' : 'ready')
  const min = valid.length ? Math.min(...valid.map((v) => v.start)) : 0
  const max = valid.length ? Math.max(...valid.map((v) => v.end)) : 0
  const span = Math.max(max - min, DAY)

  // 生成最多 8 个等距刻度，避免标签过密
  const ticks: Array<{ t: number; label: string }> = []
  if (valid.length) {
    const count = Math.min(8, Math.max(2, Math.ceil(span / DAY) + 1))
    for (let i = 0; i < count; i++) {
      const t = min + (span * i) / (count - 1)
      ticks.push({ t, label: fmtDay(t) })
    }
  }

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
      <div className="space-y-2">
        <div className="relative ml-33 mr-3 h-5 border-b border-orbit-border/60">
          {ticks.map((tick, i) => (
            <span
              key={`${tick.t}-${i}`}
              className="absolute top-0 -translate-x-1/2 whitespace-nowrap text-[10px] tabular-nums text-(--text-muted)"
              style={{ left: `${(tick.t - min) / span * 100}%` }}
            >
              {tick.label}
            </span>
          ))}
        </div>
        <ul className="space-y-1.5">
          {valid.map(({ item, start, end }, idx) => {
            const left = ((start - min) / span) * 100
            const width = Math.max(1.5, ((end - start) / span) * 100)
            const color = item.color || CHART_SERIES[idx % CHART_SERIES.length]
            const clickable = Boolean(onSelect)
            return (
              <li key={item.id} className="flex items-center gap-2">
                <div className="w-31 shrink-0">
                  <p className="truncate text-[11.5px] font-medium text-(--text-secondary)" title={item.label}>
                    {item.label}
                  </p>
                  {item.group && <p className="truncate text-[10px] text-(--text-muted)">{item.group}</p>}
                </div>
                <div className="relative h-7 flex-1 rounded bg-(--surface3)/50">
                  <button
                    type="button"
                    disabled={!clickable}
                    onClick={() => onSelect?.(item)}
                    className="absolute top-1 flex h-5 items-center overflow-hidden rounded px-1.5 text-left text-[10px] font-semibold text-white transition-opacity hover:opacity-85 disabled:cursor-default"
                    style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%`, backgroundColor: color }}
                    title={`${item.label}${item.meta ? ` · ${item.meta}` : ''}`}
                  >
                    {width >= 8 ? <span className="truncate">{item.meta || item.label}</span> : null}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      </div>
    </ChartEnvelope>
  )
}
