/**
 * ChartEnvelope — 全站图表统一外壳
 *
 * 约束（升级方案 Wave 0）：
 *   · 所有业务图表必须消费本组件，强制包含 ready | empty | gate_blocked | error 四态；
 *   · 统一展示口径标签（caliber）、时间窗（timeWindow）与表格下钻（table）；
 *   · 页面层禁止直接裸写 Recharts 容器，统一走 components/charts。
 */

import type { ReactNode } from 'react'
import { AlertTriangle, BarChart3, Inbox, RefreshCw, ShieldAlert } from 'lucide-react'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { cn } from '@/utils/cn'

export type ChartState = 'ready' | 'empty' | 'gate_blocked' | 'error'

export interface ChartCaliber {
  label: string
  value: string
}

export interface ChartEnvelopeProps {
  title?: ReactNode
  subtitle?: string
  state?: ChartState
  /** 口径标签，例如「口径：净成交 / T+7」「数据源：结算账期」 */
  caliber?: ChartCaliber[]
  /** 时间窗，例如「2026-11-01 ~ 2026-11-28」 */
  timeWindow?: string
  gateMessage?: string
  errorMessage?: string
  emptyMessage?: string
  actions?: ReactNode
  /** 表格下钻内容 */
  table?: ReactNode
  className?: string
  bodyClassName?: string
  children?: ReactNode
}

const STATE_META: Record<Exclude<ChartState, 'ready'>, { icon: typeof Inbox; title: string; tone: string }> = {
  empty: { icon: Inbox, title: '暂无数据', tone: 'text-[var(--text-muted)]' },
  gate_blocked: { icon: ShieldAlert, title: '数据门禁未通过', tone: 'text-[var(--status-warning)]' },
  error: { icon: AlertTriangle, title: '图表加载失败', tone: 'text-[var(--status-danger)]' },
}

export function ChartEnvelope({
  title,
  subtitle,
  state = 'ready',
  caliber,
  timeWindow,
  gateMessage,
  errorMessage,
  emptyMessage,
  actions,
  table,
  className,
  bodyClassName,
  children,
}: ChartEnvelopeProps) {
  const meta = state !== 'ready' ? STATE_META[state] : null
  const Icon = meta?.icon || BarChart3

  return (
    <Card className={cn('flex flex-col overflow-hidden', className)}>
      {(title || subtitle || actions) && (
        <CardHeader
          title={title}
          subtitle={subtitle}
          actions={actions}
        />
      )}

      {(caliber?.length || timeWindow) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 pt-3 text-[11px] text-[var(--text-muted)]">
          {timeWindow && <span>时间窗：{timeWindow}</span>}
          {caliber?.map((c) => (
            <span key={c.label}>
              {c.label}：{c.value}
            </span>
          ))}
        </div>
      )}

      <CardBody className={cn('flex-1', bodyClassName)}>
        {meta ? (
          <div className="flex min-h-[180px] flex-col items-center justify-center gap-2 text-center">
            <Icon className={cn('h-6 w-6', meta.tone)} />
            <p className={cn('text-sm font-medium', meta.tone)}>{meta.title}</p>
            <p className="max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
              {state === 'empty' && (emptyMessage || '当前筛选条件下没有可展示的记录。')}
              {state === 'gate_blocked' && (gateMessage || '数据覆盖不足，已阻断定量结论，请补充成本/归因数据后重试。')}
              {state === 'error' && (errorMessage || '请稍后重试；若持续失败，请联系管理员检查数据接口。')}
            </p>
          </div>
        ) : (
          children
        )}
      </CardBody>

      {table && state === 'ready' && (
        <div className="border-t border-orbit-border px-5 py-3">
          <details>
            <summary className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]">
              <RefreshCw className="h-3 w-3" />
              查看数据表
            </summary>
            <div className="mt-3 overflow-x-auto">{table}</div>
          </details>
        </div>
      )}
    </Card>
  )
}
