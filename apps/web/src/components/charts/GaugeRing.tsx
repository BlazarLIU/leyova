/**
 * GaugeRing — 目标达成半环/圆环（Wave 2）
 *
 * 纯 SVG 渲染，适合 Bento 首屏目标达成卡；超过 100% 时封顶显示并标注实际值。
 */

import { cn } from '@/utils/cn'

export interface GaugeRingProps {
  /** 达成率（0-100+，可超过 100） */
  value: number | null
  label?: string
  sublabel?: string
  size?: number
  className?: string
}

export function GaugeRing({ value, label = '目标达成', sublabel, size = 132, className }: GaugeRingProps) {
  const pct = value == null ? null : Math.max(0, Math.min(120, value))
  const radius = (size - 16) / 2
  const circumference = 2 * Math.PI * radius
  const dash = pct == null ? 0 : (Math.min(100, pct) / 100) * circumference
  const tone =
    pct == null
      ? 'var(--text-subtle)'
      : pct >= 100
        ? 'var(--status-success)'
        : pct >= 70
          ? 'var(--status-warning)'
          : 'var(--status-danger)'

  return (
    <div className={cn('flex flex-col items-center justify-center', className)}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--border)"
            strokeWidth={10}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={tone}
            strokeWidth={10}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circumference}`}
            className="transition-[stroke-dasharray] duration-700"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="metric-num font-mono text-[22px] font-extrabold leading-none" style={{ color: tone }}>
            {pct == null ? '—' : `${pct.toFixed(0)}%`}
          </span>
          <span className="mt-1 text-[10.5px] font-semibold text-[var(--text-subtle)]">{label}</span>
        </div>
      </div>
      {sublabel && <p className="mt-1.5 text-[10.5px] text-[var(--text-muted)]">{sublabel}</p>}
    </div>
  )
}
