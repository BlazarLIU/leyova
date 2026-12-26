/**
 * AnimatedNumber.tsx — 数字微动效组件（对齐 dashral 数字平滑计数规格）
 *
 * 用途：KPI 卡 / Bento 指标位在数据刷新时从旧值平滑补间到新值，
 * 支持「¥12.3万」「85.2%」「1,234」等前后缀与千分位格式；
 * 非数值内容（如「—」）原样渲染不做动画。
 */

import { useEffect, useRef, useState } from 'react'

interface AnimatedNumberProps {
  /** 目标值：number 或含前后缀的格式化字符串（如 ¥12.3万） */
  value: number | string
  /** 补间时长（毫秒） */
  duration?: number
  className?: string
}

/** 数值结构：前缀 + 数字 + 后缀（保留千分位与小数位数信息） */
export interface NumericParts {
  prefix: string
  target: number
  suffix: string
  decimals: number
  grouped: boolean
}

/** 提取「前缀 + 数字（可含千分位逗号与小数）+ 后缀」结构；非数值返回 null */
export function parseNumeric(raw: string): NumericParts | null {
  const match = raw.match(NUMERIC_RE)
  if (!match) return null
  const [, prefix, numStr, suffix] = match
  const target = Number(numStr.replace(/,/g, ''))
  if (!Number.isFinite(target)) return null
  return {
    prefix,
    target,
    suffix,
    decimals: numStr.includes('.') ? numStr.split('.')[1].length : 0,
    grouped: numStr.includes(','),
  }
}

/** 提取「前缀 + 数字（可含千分位逗号与小数）+ 后缀」结构 */
const NUMERIC_RE = /^([^\d-]*)(-?[0-9,]*\.?[0-9]+)(.*)$/

export function AnimatedNumber({ value, duration = 600, className }: AnimatedNumberProps) {
  const raw = typeof value === 'number' ? String(value) : value
  const initial = parseNumeric(raw)
  const [text, setText] = useState(() => (initial ? `${initial.prefix}0${initial.suffix}` : raw))
  const fromRef = useRef(0)
  const rafRef = useRef<number | null>(null)

  useEffect(() => {
    const parsed = parseNumeric(raw)
    if (!parsed) {
      setText(raw)
      return
    }
    const { prefix, target, suffix, decimals, grouped } = parsed
    const from = fromRef.current
    const start = performance.now()

    const tick = (now: number) => {
      const progress = Math.min((now - start) / duration, 1)
      const eased = 1 - Math.pow(1 - progress, 3)
      const current = from + (target - from) * eased
      const [intPart, decPart = ''] = current.toFixed(decimals).split('.')
      const groupedInt = grouped ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : intPart
      setText(decPart ? `${prefix}${groupedInt}.${decPart}${suffix}` : `${prefix}${groupedInt}${suffix}`)
      if (progress < 1) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        fromRef.current = target
      }
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [raw, duration])

  return <span className={className}>{text}</span>
}
