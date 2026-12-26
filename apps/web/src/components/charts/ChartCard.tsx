/**
 * ChartCard — 无图表内容的指标卡外壳，与 ChartEnvelope 共用同一品牌样式。
 */
import type { ReactNode } from 'react'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { cn } from '@/utils/cn'

export interface ChartCardProps {
  title?: ReactNode
  subtitle?: string
  actions?: ReactNode
  footer?: ReactNode
  className?: string
  bodyClassName?: string
  children?: ReactNode
}

export function ChartCard({ title, subtitle, actions, footer, className, bodyClassName, children }: ChartCardProps) {
  return (
    <Card className={cn('flex flex-col overflow-hidden', className)}>
      {(title || subtitle || actions) && <CardHeader title={title} subtitle={subtitle} actions={actions} />}
      <CardBody className={cn('flex-1', bodyClassName)}>{children}</CardBody>
      {footer && <div className="border-t border-orbit-border px-5 py-3 text-[11.5px] text-[var(--text-muted)]">{footer}</div>}
    </Card>
  )
}
