/**
 * insight-utils.ts — 平台专属洞察共用工具（P2-1 从 routes/platform-dedicated.ts 抽出）
 */

import { shanghaiDate, shanghaiDateOf } from '../services/ops-jobs.js'

/** 默认查询近 N 天（上海时区日历日） */
export function insightRange(q: { from?: string; to?: string }, defaultDays = 30) {
  // 服务层日期锚定批次：默认查询区间按上海时区取日历日（UTC 切日在北京 0-8 点会错日）
  const to = q.to || shanghaiDate(0)
  const from = q.from || shanghaiDate(-defaultDays)
  return { from, to }
}

/** 安全数值化 */
export const num = (v: unknown) => Number(v ?? 0)

/** 取日期部分（兼容 string / Date） */
export const ym = (v: unknown) => {
  if (!v) return ''
  // 服务层日期锚定批次：DB 日期列按上海时区取日历日（TZ=UTC 部署下行为等价，防时区漂移）
  return typeof v === 'string' ? v.slice(0, 10) : shanghaiDateOf(new Date(v as string))
}

/** 洞察页统一返回结构（前端通用渲染器承载） */
export type Align = 'left' | 'right' | 'center'
export interface Column { key: string; label: string; align?: Align }
export interface Kpi { label: string; value: string | number; hint?: string; accent?: 'primary' | 'success' | 'warn' | 'danger' }
export interface TableBlock { title: string; columns: Column[]; rows: Record<string, unknown>[]; emptyText?: string }

/** 旧名兼容（原 platform-dedicated.ts 内部使用 range） */
export const range = insightRange
