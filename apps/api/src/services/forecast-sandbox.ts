/**
 * forecast-sandbox.ts — 预测沙盘（Wave 3）
 *
 * 原则：
 *   1. 基线只取已完结场次的真实数据，不预测、不补零；
 *   2. 情景模拟是确定性乘法模型，弹性系数作为显式假设随结果返回；
 *   3. 输出 80% 区间（基于历史日 GMV 波动），并标记 isPrediction；
 *   4. 样本不足（<14 场或 <7 天）直接 NOT_EVALUABLE，不给数字。
 */

import type { Queryable } from './attribution-engine.js'

export interface ForecastBaseline {
  windowDays: number
  sessionCount: number
  activeDays: number
  totalGmv: number
  totalAdSpend: number
  totalRefund: number
  totalOrders: number
  totalViews: number
  avgSessionGmv: number
  refundRate: number
  conversionRate: number
  aov: number
  dailyGmvMean: number
  dailyGmvStd: number
  history: Array<{ date: string; gmv: number }>
}

export interface ForecastScenario {
  budgetDeltaPct: number
  conversionDeltaPct: number
  aovDeltaPct: number
  extraSessions: number
  elasticity: number
  horizonDays: number
}

export interface ForecastResult {
  gate: 'PASS' | 'NOT_EVALUABLE'
  reasons: string[]
  scenario: ForecastScenario
  projectedGmv: number | null
  projectedAdSpend: number | null
  projectedRefund: number | null
  projectedNetContribution: number | null
  projectedRoas: number | null
  interval: { lower: number; upper: number; confidence: number } | null
  assumptions: Array<{ key: string; label: string; value: string }>
  isPrediction: true
}

const round2 = (n: number) => Math.round(n * 100) / 100
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

export const DEFAULT_SCENARIO: ForecastScenario = {
  budgetDeltaPct: 0,
  conversionDeltaPct: 0,
  aovDeltaPct: 0,
  extraSessions: 0,
  elasticity: 0.5,
  horizonDays: 7,
}

export const PRESET_SCENARIOS: Array<{ key: string; label: string; scenario: ForecastScenario }> = [
  {
    key: 'steady',
    label: '稳健投放',
    scenario: { budgetDeltaPct: 10, conversionDeltaPct: 2, aovDeltaPct: 1, extraSessions: 0, elasticity: 0.5, horizonDays: 7 },
  },
  {
    key: 'balanced',
    label: '均衡增长',
    scenario: { budgetDeltaPct: 20, conversionDeltaPct: 5, aovDeltaPct: 2, extraSessions: 1, elasticity: 0.5, horizonDays: 7 },
  },
  {
    key: 'aggressive',
    label: '激进抢量',
    scenario: { budgetDeltaPct: 40, conversionDeltaPct: 8, aovDeltaPct: 3, extraSessions: 2, elasticity: 0.5, horizonDays: 7 },
  },
]

/** 读取近 N 天已完结场次基线；不足窗口的天数按 0 计入波动率 */
export async function loadForecastBaseline(
  db: Queryable,
  windowDays = 28,
  platformCode?: string | null,
): Promise<ForecastBaseline> {
  const days = clamp(Math.round(windowDays), 7, 90)
  const params: any[] = [days]
  let platformClause = ''
  if (platformCode) {
    params.push(platformCode)
    platformClause = `AND platform_code = $${params.length}`
  }

  const { rows: totals } = await db.query(
    `SELECT COUNT(*)::int AS sessions,
            COALESCE(SUM(gmv), 0)::numeric AS gmv,
            COALESCE(SUM(ad_cost), 0)::numeric AS ad_spend,
            COALESCE(SUM(return_amount), 0)::numeric AS refund,
            COALESCE(SUM(orders), 0)::int AS orders,
            COALESCE(SUM(views), 0)::int AS views
       FROM public.live_sessions
      WHERE status = 'completed'
        AND date >= CURRENT_DATE - ($1::int - 1)
        ${platformClause}`,
    params,
  )

  const { rows: daily } = await db.query(
    `WITH calendar AS (
       SELECT generate_series(
         (CURRENT_DATE - ($1::int - 1))::date,
         CURRENT_DATE,
         interval '1 day'
       )::date AS day
     ),
     agg AS (
       SELECT date::date AS day, COALESCE(SUM(gmv), 0)::numeric AS gmv
         FROM public.live_sessions
        WHERE status = 'completed'
          AND date >= CURRENT_DATE - ($1::int - 1)
          ${platformClause}
        GROUP BY date::date
     )
     SELECT to_char(c.day, 'YYYY-MM-DD') AS date,
            COALESCE(a.gmv, 0)::numeric AS gmv,
            (a.day IS NOT NULL) AS is_active
       FROM calendar c
       LEFT JOIN agg a ON a.day = c.day
      ORDER BY c.day ASC`,
    params,
  )

  const t = totals[0] || {}
  const totalGmv = Number(t.gmv) || 0
  const totalAdSpend = Number(t.ad_spend) || 0
  const totalRefund = Number(t.refund) || 0
  const totalOrders = Number(t.orders) || 0
  const totalViews = Number(t.views) || 0
  const sessionCount = Number(t.sessions) || 0

  const dailyValues: number[] = []
  const history: Array<{ date: string; gmv: number }> = []
  let activeDays = 0
  for (const row of daily) {
    const gmv = Number(row.gmv) || 0
    if (row.is_active) activeDays++
    dailyValues.push(gmv)
    history.push({ date: String(row.date), gmv: round2(gmv) })
  }

  const mean = dailyValues.reduce((a, b) => a + b, 0) / days
  const variance = dailyValues.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, days - 1)
  const std = Math.sqrt(variance)

  return {
    windowDays: days,
    sessionCount,
    activeDays,
    totalGmv: round2(totalGmv),
    totalAdSpend: round2(totalAdSpend),
    totalRefund: round2(totalRefund),
    totalOrders,
    totalViews,
    avgSessionGmv: sessionCount > 0 ? round2(totalGmv / sessionCount) : 0,
    refundRate: totalGmv > 0 ? round2((totalRefund / totalGmv) * 10000) / 10000 : 0,
    conversionRate: totalViews > 0 ? round2((totalOrders / totalViews) * 10000) / 10000 : 0,
    aov: totalOrders > 0 ? round2(totalGmv / totalOrders) : 0,
    dailyGmvMean: round2(mean),
    dailyGmvStd: round2(std),
    history,
  }
}

/** 纯函数：确定性情景模拟（可单元测试） */
export function simulateForecast(baseline: ForecastBaseline, scenarioInput: Partial<ForecastScenario>): ForecastResult {
  const scenario: ForecastScenario = {
    budgetDeltaPct: clamp(Number(scenarioInput.budgetDeltaPct ?? 0), -80, 200),
    conversionDeltaPct: clamp(Number(scenarioInput.conversionDeltaPct ?? 0), -50, 100),
    aovDeltaPct: clamp(Number(scenarioInput.aovDeltaPct ?? 0), -50, 100),
    extraSessions: clamp(Math.round(Number(scenarioInput.extraSessions ?? 0)), 0, 30),
    elasticity: clamp(Number(scenarioInput.elasticity ?? 0.5), 0, 1.5),
    horizonDays: clamp(Math.round(Number(scenarioInput.horizonDays ?? 7)), 1, 30),
  }

  const reasons: string[] = []
  if (baseline.sessionCount < 14) reasons.push(`已完结场次仅 ${baseline.sessionCount} 场（需 ≥14 场）`)
  if (baseline.activeDays < 7) reasons.push(`有效经营天数仅 ${baseline.activeDays} 天（需 ≥7 天）`)
  const gate: 'PASS' | 'NOT_EVALUABLE' = reasons.length > 0 ? 'NOT_EVALUABLE' : 'PASS'

  const budget = scenario.budgetDeltaPct / 100
  const trafficLift = budget * scenario.elasticity
  const convLift = scenario.conversionDeltaPct / 100
  const aovLift = scenario.aovDeltaPct / 100
  const factor = (1 + trafficLift) * (1 + convLift) * (1 + aovLift)
  const horizon = scenario.horizonDays

  const assumptions = [
    { key: 'elasticity', label: '预算流量弹性', value: `${scenario.elasticity}（预算 +10% → 流量 +${round2(scenario.elasticity * 10)}%）` },
    { key: 'refund_rate', label: '退款率', value: `${round2(baseline.refundRate * 10000) / 100}%` },
    { key: 'baseline', label: '基线窗口', value: `近 ${baseline.windowDays} 天 · ${baseline.sessionCount} 场` },
    { key: 'is_prediction', label: '结果性质', value: '预测，非事实；区间为 80% 置信带' },
  ]

  if (gate !== 'PASS') {
    return {
      gate,
      reasons,
      scenario,
      projectedGmv: null,
      projectedAdSpend: null,
      projectedRefund: null,
      projectedNetContribution: null,
      projectedRoas: null,
      interval: null,
      assumptions,
      isPrediction: true,
    }
  }

  const projectedGmv = baseline.dailyGmvMean * horizon * factor + scenario.extraSessions * baseline.avgSessionGmv
  const projectedAdSpend = (baseline.totalAdSpend / baseline.windowDays) * (1 + budget) * horizon
  const projectedRefund = projectedGmv * baseline.refundRate
  const projectedNetContribution = projectedGmv - projectedRefund - projectedAdSpend
  const projectedRoas = projectedAdSpend > 0 ? projectedGmv / projectedAdSpend : null
  const std = baseline.dailyGmvStd * Math.sqrt(horizon) * Math.max(0.05, Math.abs(factor))
  const margin = 1.28 * std

  return {
    gate,
    reasons,
    scenario,
    projectedGmv: round2(projectedGmv),
    projectedAdSpend: round2(projectedAdSpend),
    projectedRefund: round2(projectedRefund),
    projectedNetContribution: round2(projectedNetContribution),
    projectedRoas: projectedRoas == null ? null : round2(projectedRoas),
    interval: {
      lower: round2(Math.max(0, projectedGmv - margin)),
      upper: round2(projectedGmv + margin),
      confidence: 0.8,
    },
    assumptions,
    isPrediction: true,
  }
}
