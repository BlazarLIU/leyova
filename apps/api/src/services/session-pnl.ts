/**
 * session-pnl.ts — 单场盈亏（P&L）统一核算服务
 *
 * WP-D 净利链路口径（同一场直播 GMV 与净利可逐项复算）：
 * - 收入：live_sessions.gmv
 * - 退款：live_sessions.return_amount（T+0 已发生退款，用于得到结算收入口径）
 * - 投流：fact_ad_spend_daily.ad_spend（按同店铺同日场次均摊），缺失时回退 live_sessions.ad_cost
 * - 平台费：fact_settlement_cycles.platform_fee（按同店铺同日场次均摊）
 * - 佣金/坑位费：fact_kol_cooperation.commission_amount / pit_fee（按同店铺同日场次均摊）
 * - COGS：session_plan_products.sold_count × dim_product_cost_versions.unit_cost，
 *   仅当全部计划商品命中生效成本版本时才计入，否则视为缺失
 *
 * 履约成本不纳入净利口径：履约SLA模块（/ops/fulfillment）已下线，
 * fact_fulfillment_waybill 无成本字段且无存量数据，不做假设费率补算。
 *
 * 红线：任一成本项缺失时 netProfit / netRoi 返回 null，禁止补零或按比例估算；
 * 无成本版本（或任一致命成本缺失）时只输出 ROAS。
 */

import { DecisionMetricsService, type MetricContractResult } from './decision-metrics.js'

type Queryable = {
  query: (text: string, params?: any[]) => Promise<{ rows: any[] }>
}

export interface SessionPnlContext {
  sessionId: number
  /** full-trace 场景下允许按排品计划归属商品 */
  planId?: number | null
  roomId: number
  shopId: number | null
  date: string
  gmv: number
  returnAmount: number
  /** live_sessions.ad_cost，作为平台日消耗缺失时的场次级回退 */
  adCost: number | null
  costMasked: boolean
}

export interface SessionPnlResult {
  gmv: number
  returnAmount: number
  netRevenue: number
  cogs: number | null
  adSpend: number | null
  platformFee: number | null
  anchorCommission: number | null
  pitFee: number | null
  totalCosts: number | null
  netProfit: number | null
  netProfitMarginPct: number | null
  roas: number | null
  roasDetail: MetricContractResult<number | null> | null
  netRoi: MetricContractResult<number | null> | null
  isComplete: boolean
  missingCosts: string[]
  costMasked: boolean
  costVersionPresent: boolean
  sources: {
    revenue: string
    refund: string
    cogs: string | null
    adSpend: string | null
    platformFee: string | null
    anchorCommission: string | null
  }
}

const MASKED_MISSING = ['cogs', 'ad_spend', 'platform_fee', 'anchor_commission']

export async function computeSessionPnl(
  client: Queryable,
  ctx: SessionPnlContext,
): Promise<SessionPnlResult> {
  const gmv = Number(ctx.gmv) || 0
  const returnAmount = Number(ctx.returnAmount) || 0
  const netRevenue = Number((gmv - returnAmount).toFixed(2))

  const base = {
    gmv,
    returnAmount,
    netRevenue,
  }

  if (ctx.costMasked) {
    return {
      ...base,
      cogs: null,
      adSpend: null,
      platformFee: null,
      anchorCommission: null,
      pitFee: null,
      totalCosts: null,
      netProfit: null,
      netProfitMarginPct: null,
      roas: null,
      roasDetail: null,
      netRoi: null,
      isComplete: false,
      missingCosts: [...MASKED_MISSING],
      costMasked: true,
      costVersionPresent: false,
      sources: {
        revenue: 'live_sessions.gmv',
        refund: 'live_sessions.return_amount',
        cogs: null,
        adSpend: null,
        platformFee: null,
        anchorCommission: null,
      },
    }
  }

  // 日级共享成本（平台费/佣金/广告消耗）按同店铺同日场次均摊；无店铺时退回同直播间口径
  let sessionCount = 1
  if (ctx.shopId) {
    const cntRes = await client.query(
      `SELECT count(*)::int AS count
       FROM live_sessions ls
       JOIN live_rooms lr ON lr.id = ls.room_id
       WHERE lr.shop_id = $1 AND ls.date = $2::date`,
      [ctx.shopId, ctx.date],
    )
    sessionCount = Math.max(Number(cntRes.rows[0]?.count) || 1, 1)
  } else {
    const cntRes = await client.query(
      `SELECT count(*)::int AS count FROM live_sessions WHERE room_id = $1 AND date = $2::date`,
      [ctx.roomId, ctx.date],
    )
    sessionCount = Math.max(Number(cntRes.rows[0]?.count) || 1, 1)
  }

  // 投流成本
  let adSpend: number | null = null
  let adSpendSource: string | null = null
  if (ctx.shopId) {
    const adRes = await client.query(
      `SELECT sum(ad_spend) AS ad_spend
       FROM fact_ad_spend_daily
       WHERE shop_id = $1 AND biz_date = $2::date`,
      [ctx.shopId, ctx.date],
    )
    if (adRes.rows[0]?.ad_spend !== null && adRes.rows[0]?.ad_spend !== undefined) {
      adSpend = Number((Number(adRes.rows[0].ad_spend) / sessionCount).toFixed(2))
      adSpendSource = `fact_ad_spend_daily（同店铺同日 ${sessionCount} 场均摊）`
    }
  }
  if (adSpend === null && ctx.adCost !== null && Number(ctx.adCost) > 0) {
    adSpend = Number(ctx.adCost)
    adSpendSource = 'live_sessions.ad_cost'
  }

  // 平台技术服务费
  let platformFee: number | null = null
  let platformFeeSource: string | null = null
  if (ctx.shopId) {
    const feeRes = await client.query(
      `SELECT sum(platform_fee) AS platform_fee
       FROM fact_settlement_cycles
       WHERE shop_id = $1 AND order_date = $2::date`,
      [ctx.shopId, ctx.date],
    )
    if (feeRes.rows[0]?.platform_fee !== null && feeRes.rows[0]?.platform_fee !== undefined) {
      platformFee = Number((Number(feeRes.rows[0].platform_fee) / sessionCount).toFixed(2))
      platformFeeSource = `fact_settlement_cycles.platform_fee（同店铺同日 ${sessionCount} 场均摊）`
    }
  }

  // 主播/KOL 佣金与坑位费
  let anchorCommission: number | null = null
  let pitFee: number | null = null
  let kolSource: string | null = null
  if (ctx.shopId) {
    const kolRes = await client.query(
      `SELECT sum(commission_amount) AS commission_amount, sum(pit_fee) AS pit_fee
       FROM fact_kol_cooperation
       WHERE shop_id = $1 AND publish_date = $2::date`,
      [ctx.shopId, ctx.date],
    )
    if (kolRes.rows[0]?.commission_amount !== null && kolRes.rows[0]?.commission_amount !== undefined) {
      anchorCommission = Number((Number(kolRes.rows[0].commission_amount) / sessionCount).toFixed(2))
      pitFee = kolRes.rows[0].pit_fee !== null
        ? Number((Number(kolRes.rows[0].pit_fee) / sessionCount).toFixed(2))
        : null
      kolSource = `fact_kol_cooperation.commission_amount/pit_fee（同店铺同日 ${sessionCount} 场均摊）`
    }
  }

  // COGS：只统计命中生效成本版本的计划商品
  const costVersionCheck = await client.query(
    `SELECT count(sp.id)::int AS total_products,
            count(v.id)::int AS versioned_products,
            COALESCE(sum(COALESCE(sp.sold_count, 0)::numeric * v.unit_cost), 0)::numeric AS versioned_cogs
     FROM session_plan_products sp
     LEFT JOIN LATERAL (
       SELECT cv.id, cv.unit_cost
       FROM dim_product p
       JOIN dim_product_cost_versions cv ON cv.product_id = p.id
         AND sp.business_date >= cv.effective_from::date
         AND (cv.effective_to IS NULL OR sp.business_date <= cv.effective_to::date)
       WHERE p.id::text = sp.product_id::text OR p.sku_code::text = sp.product_code::text
       ORDER BY cv.effective_from DESC
       LIMIT 1
     ) v ON TRUE
     WHERE (sp.session_id = $1 OR ($2::int IS NOT NULL AND sp.plan_id = $2::int))
       AND sp.business_date = $3::date`,
    [ctx.sessionId, ctx.planId ?? null, ctx.date],
  )
  const totalProducts = Number(costVersionCheck.rows[0]?.total_products ?? 0)
  const versionedProducts = Number(costVersionCheck.rows[0]?.versioned_products ?? 0)
  const costVersionPresent = totalProducts > 0 && versionedProducts === totalProducts
  let cogs: number | null = null
  let cogsSource: string | null = null
  if (costVersionPresent) {
    cogs = Number(Number(costVersionCheck.rows[0]?.versioned_cogs ?? 0).toFixed(2))
    cogsSource = 'session_plan_products.sold_count × dim_product_cost_versions.unit_cost'
  }

  // 履约成本不纳入净利口径（履约SLA模块已下线且无成本数据源）

  const missingCosts: string[] = []
  if (cogs === null) missingCosts.push('cogs')
  if (adSpend === null) missingCosts.push('ad_spend')
  if (platformFee === null) missingCosts.push('platform_fee')
  if (anchorCommission === null) missingCosts.push('anchor_commission')

  const isComplete = missingCosts.length === 0 && costVersionPresent
  const totalCosts = isComplete
    ? Number(((cogs ?? 0) + (adSpend ?? 0) + (platformFee ?? 0) + (anchorCommission ?? 0) + (pitFee ?? 0)).toFixed(2))
    : null
  const netProfit = isComplete ? Number((netRevenue - totalCosts!).toFixed(2)) : null
  const netProfitMarginPct = isComplete && gmv > 0 ? Number(((netProfit! / gmv) * 100).toFixed(2)) : null

  // 无成本版本或成本项不齐时，netRoi 由 calculateNetRoi 返回 NOT_EVALUABLE，仅保留 ROAS
  const roasDetail = DecisionMetricsService.calculateRoas(gmv, adSpend ?? 0)
  const netRoi = DecisionMetricsService.calculateNetRoi({
    revenue: netRevenue,
    adSpend: adSpend ?? 0,
    cogs,
    platformFee,
    // 达人佣金缺失时显式传 null，避免算出不含佣金的净 ROI
    otherCosts: anchorCommission === null ? null : anchorCommission + (pitFee ?? 0),
  })

  return {
    ...base,
    cogs,
    adSpend,
    platformFee,
    anchorCommission,
    pitFee,
    totalCosts,
    netProfit,
    netProfitMarginPct,
    roas: roasDetail.value,
    roasDetail,
    netRoi,
    isComplete,
    missingCosts,
    costMasked: false,
    costVersionPresent,
    sources: {
      revenue: 'live_sessions.gmv',
      refund: 'live_sessions.return_amount',
      cogs: cogsSource,
      adSpend: adSpendSource,
      platformFee: platformFeeSource,
      anchorCommission: kolSource,
    },
  }
}