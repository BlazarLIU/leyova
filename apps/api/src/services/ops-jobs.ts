/**
 * ops-jobs.ts — 主动值守（W3 / §5.6）
 *
 * 扫描全部由确定性任务完成，Agent 不在对话里循环扫库：
 *   assistant.scheduled_review  昨天下播场次自动归因并生成决策案（指纹去重）
 *   alert.scan                  公司日目标缺口扫描，缺口 < -10% 落告警事件（24h 去重）
 *   action.measure              到期动作自动度量，回写 improvement_tasks / decision_cases
 *
 * M7 修复：
 *   1. 所有任务按租户遍历执行（与 detect-anomalies 同口径），不再硬编码 tenant 1；
 *   2. 「昨天 / 今天」一律按 Asia/Shanghai 时区取日历日，不再用 UTC toISOString 切日期。
 */

import { getPool } from '../lib/db.js'
import { getSessionAttribution } from './attribution-engine.js'
import { generateDecisionCasesFromReview, measureDecisionCase } from './decision-cases.js'
import { logger } from '../lib/logger.js'

const round2 = (n: number) => Math.round(n * 100) / 100

/** Asia/Shanghai 时区的日历日（offsetDays=0 今天、-1 昨天），返回 YYYY-MM-DD */
// P2-D6：导出供路由层默认日期复用（overview / ai / ops-primitives / net-roi），统一禁用 UTC toISOString 切日
export function shanghaiDate(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400_000)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d)
}

/** 任意时间点按 Asia/Shanghai 取日历日（YYYY-MM-DD）。路由层格式化 DB 时间戳/日期列复用，禁用 toISOString 切日 */
// P2-D6 范围外批次：routes 全量治理（默认查询日 / 业务日期 / 展示格式化三类统一上海口径）
export function shanghaiDateOf(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d)
}

/** 有业务数据的租户清单（与 detect-anomalies 同口径），空表时兜底租户 1 */
// P1：导出供 compliance-patrol / boss 队列 handler 复用的业务租户清单
export async function listBusinessTenantIds(pool: ReturnType<typeof getPool>): Promise<number[]> {
  const { rows } = await pool.query<{ tenant_id: number }>(
    `SELECT DISTINCT tenant_id FROM public.dim_shop WHERE tenant_id IS NOT NULL ORDER BY tenant_id`,
  )
  const ids = rows.map((r) => Number(r.tenant_id))
  return ids.length > 0 ? ids : [1]
}

export async function runScheduledReview(date?: string): Promise<Record<string, any>> {
  const pool = getPool()
  const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? date
    : shanghaiDate(-1)

  const tenantIds = await listBusinessTenantIds(pool)
  let sessions = 0
  let created = 0
  let skipped = 0
  let insufficient = 0

  for (const tenantId of tenantIds) {
    // live_sessions 无租户列，统一经 live_rooms → dim_shop 归属租户
    const { rows } = await pool.query(
      `SELECT ls.id FROM public.live_sessions ls
         JOIN public.live_rooms lr ON lr.id = ls.room_id
         JOIN public.dim_shop ds ON ds.id = lr.shop_id
        WHERE ls.status = 'completed' AND ls.date = $1::date AND ds.tenant_id = $2
        ORDER BY ls.id ASC`,
      [targetDate, tenantId],
    )
    sessions += rows.length

    for (const row of rows) {
      const attribution = await getSessionAttribution(pool, tenantId, Number(row.id))
      if (!attribution || attribution.insufficient) {
        insufficient++
        continue
      }
      const res = await generateDecisionCasesFromReview(pool, tenantId, null, attribution, `scheduled_review:${targetDate}`)
      created += res.created
      skipped += res.skipped
    }
  }

  return { date: targetDate, tenants: tenantIds.length, sessions, created, skipped, insufficient }
}

export async function runAlertScan(date?: string): Promise<Record<string, any>> {
  const pool = getPool()
  const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : shanghaiDate(0)

  const tenantIds = await listBusinessTenantIds(pool)
  const results: Record<string, any>[] = []

  for (const tenantId of tenantIds) {
    results.push(await runTenantAlertScan(pool, tenantId, targetDate))
  }

  return {
    date: targetDate,
    tenants: tenantIds.length,
    alerted: results.filter((r) => r.alerted).length,
    results,
  }
}

/** 单租户的公司 GMV 日目标缺口扫描（SQL 全部带租户条件） */
async function runTenantAlertScan(
  pool: ReturnType<typeof getPool>,
  tenantId: number,
  targetDate: string,
): Promise<Record<string, any>> {
  const { rows: targetRows } = await pool.query(
    `SELECT target_value, (period_end - period_start + 1)::int AS days
       FROM public.biz_targets
      WHERE tenant_id = $1 AND metric_code = 'gmv' AND status = 'active'
        AND scope_type = 'company'
        AND period_start <= $2::date AND period_end >= $2::date
      ORDER BY period_start DESC LIMIT 1`,
    [tenantId, targetDate],
  )
  if (targetRows.length === 0) {
    return { tenantId, date: targetDate, skipped: true, reason: '未配置公司 GMV 目标' }
  }
  const dailyTarget = round2(Number(targetRows[0].target_value) / Math.max(1, Number(targetRows[0].days)))

  const { rows: actualRows } = await pool.query(
    `SELECT COALESCE(SUM(ls.gmv), 0)::numeric AS actual
       FROM public.live_sessions ls
       JOIN public.live_rooms lr ON lr.id = ls.room_id
       JOIN public.dim_shop ds ON ds.id = lr.shop_id
      WHERE ds.tenant_id = $1 AND ls.date = $2::date AND ls.status IN ('completed', 'live')`,
    [tenantId, targetDate],
  )
  const actual = round2(Number(actualRows[0]?.actual) || 0)
  if (dailyTarget <= 0) {
    return { tenantId, date: targetDate, skipped: true, reason: '目标值为 0' }
  }
  const gapRatio = (actual - dailyTarget) / dailyTarget

  if (gapRatio >= -0.1) {
    return { tenantId, date: targetDate, dailyTarget, actual, gapRatio: round2(gapRatio * 100) / 100, alerted: false }
  }

  const title = `GMV 目标缺口告警 ${targetDate}`
  const { rows: existing } = await pool.query(
    `SELECT id FROM public.alert_events
      WHERE tenant_id = $1 AND title = $2 AND created_at >= now() - INTERVAL '24 hours' LIMIT 1`,
    [tenantId, title],
  )
  if (existing.length > 0) {
    return { tenantId, date: targetDate, dailyTarget, actual, gapRatio, alerted: false, deduped: true }
  }

  const severity = gapRatio < -0.3 ? 'critical' : 'warning'
  await pool.query(
    `INSERT INTO public.alert_events (tenant_id, severity, title, description, event_time, status, ack_status)
     VALUES ($1, $2, $3, $4, now(), 'pending', 'pending')`,
    [
      tenantId,
      severity,
      title,
      `当日实际 GMV ¥${actual.toLocaleString()}，日目标 ¥${dailyTarget.toLocaleString()}，缺口 ${(gapRatio * 100).toFixed(1)}%。目标来源：biz_targets。`,
    ],
  )
  return { tenantId, date: targetDate, dailyTarget, actual, gapRatio, alerted: true, severity }
}

export async function runActionMeasure(): Promise<Record<string, any>> {
  const pool = getPool()
  // 决策案自带 tenant_id，按其归属租户度量，不再硬编码租户 1
  const { rows } = await pool.query(
    `SELECT DISTINCT dt.decision_case_id, dc.tenant_id
       FROM public.improvement_tasks dt
       JOIN public.decision_cases dc ON dc.id = dt.decision_case_id
      WHERE dt.decision_case_id IS NOT NULL
        AND dt.measure_at IS NOT NULL
        AND dt.measure_at <= CURRENT_DATE
        AND (dt.outcome_status IS NULL OR dt.outcome_status = 'pending')
      LIMIT 100`,
  )
  let measured = 0
  let inconclusive = 0
  let failed = 0
  for (const row of rows) {
    const tenantId = Number(row.tenant_id) || 1
    try {
      const res = await measureDecisionCase(pool, tenantId, Number(row.decision_case_id))
      if (!res.ok) {
        failed++
        continue
      }
      if (res.caseRow.outcomeStatus === 'measured') measured++
      else inconclusive++
    } catch (err) {
      logger.warn({ err, tenantId, caseId: row.decision_case_id }, '[ops-jobs] measure failed')
      failed++
    }
  }
  return { candidates: rows.length, measured, inconclusive, failed }
}
