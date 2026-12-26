/**
 * ai/cross-page-tools.ts — 跨页面只读查库工具（合规 / 决策案 / 净利 ROI）
 *
 * 复用在 tool-registry（MCP/Agent）与 deterministic executor（Run Engine）两处，
 * 严禁绕过 tenant_id 与平台权限范围。
 */

import type { DbExecutor } from '../lib/db.js'
import { requireTenantId } from '../lib/tenant-context.js'
import { effectivePlatforms } from '../lib/platform-scope.js'

async function resolveTenantId(db: DbExecutor, explicit?: number | null): Promise<number> {
  if (explicit != null) return requireTenantId(explicit, 'cross-page-tools')
  const { rows } = await db.query<{ tenant_id: number | null }>(
    `SELECT COALESCE(
              NULLIF(current_setting('app.tenant_id', true), '')::int,
              NULLIF(current_setting('app.current_tenant_id', true), '')::int
            ) AS tenant_id`,
  )
  return requireTenantId(rows[0]?.tenant_id, 'rls-session')
}

export async function fetchComplianceRulesContext(
  db: DbExecutor,
  params: {
    tenantId?: number | null
    allowedPlatforms?: string[] | null
    platformCode?: string
    keyword?: string
    limit?: number
  },
) {
  const tenantId = await resolveTenantId(db, params.tenantId)
  const eff = effectivePlatforms(params.platformCode, params.allowedPlatforms ?? null)
  const limit = Math.min(20, Math.max(1, Number(params.limit) || 8))
  const conds: string[] = [
    's.tenant_id = $1',
    's.archived_at IS NULL',
    '(s.expired_at IS NULL OR s.expired_at > now())',
  ]
  const args: unknown[] = [tenantId]
  let idx = 2

  if (eff !== null) {
    conds.push(`s.platform_code = ANY($${idx++}::text[])`)
    args.push(eff)
  }
  if (params.keyword?.trim()) {
    conds.push(`(s.title ILIKE $${idx} OR s.ai_summary ILIKE $${idx} OR s.category ILIKE $${idx})`)
    args.push(`%${params.keyword.trim()}%`)
    idx++
  }
  args.push(limit)

  const { rows } = await db.query(
    `SELECT s.id, s.platform_code, s.external_id, s.title, s.category, s.risk_level,
            s.effective_at::text AS effective_at, s.expired_at::text AS expired_at,
            LEFT(COALESCE(NULLIF(s.ai_summary, ''), s.content_text), 220) AS summary,
            jsonb_array_length(COALESCE(s.media_assets, '[]'::jsonb))::int AS media_count
       FROM public.compliance_rule_snapshot s
      WHERE ${conds.join(' AND ')}
      ORDER BY s.fetched_at DESC
      LIMIT $${idx}`,
    args,
  )
  return { rows, rowCount: rows.length }
}

export async function fetchDecisionCasesContext(
  db: DbExecutor,
  params: {
    tenantId?: number | null
    status?: string
    domain?: string
    limit?: number
  },
) {
  const tenantId = await resolveTenantId(db, params.tenantId)
  const limit = Math.min(20, Math.max(1, Number(params.limit) || 8))
  const conds = ['tenant_id = $1']
  const args: unknown[] = [tenantId]
  let idx = 2

  if (params.status) {
    conds.push(`status = $${idx++}`)
    args.push(params.status)
  }
  if (params.domain) {
    conds.push(`domain = $${idx++}`)
    args.push(params.domain)
  }
  args.push(limit)

  const { rows } = await db.query(
    `SELECT id, case_no, title, domain, risk_level, status,
            chosen_option, data_gate_status, amount_state,
            expected_impact, created_at::text AS created_at
       FROM public.decision_cases
      WHERE ${conds.join(' AND ')}
      ORDER BY created_at DESC
      LIMIT $${idx}`,
    args,
  )
  return { rows, rowCount: rows.length }
}

export async function fetchNetRoiSummaryContext(
  db: DbExecutor,
  params: {
    tenantId?: number | null
    allowedPlatforms?: string[] | null
    platformCode?: string
    days?: number
  },
) {
  const tenantId = await resolveTenantId(db, params.tenantId)
  const eff = effectivePlatforms(params.platformCode, params.allowedPlatforms ?? null)
  const days = Math.min(90, Math.max(1, Number(params.days) || 14))
  const conds = ['tenant_id = $1', `biz_date >= CURRENT_DATE - ($2::int * INTERVAL '1 day')`]
  const args: unknown[] = [tenantId, days]
  let idx = 3
  if (eff !== null) {
    conds.push(`platform_code = ANY($${idx++}::text[])`)
    args.push(eff)
  }

  const { rows } = await db.query(
    `SELECT platform_code, shop_id, biz_date::text AS biz_date,
            gmv, refund_amount, settled_gmv, platform_fee, cogs_amount, ad_spend,
            cost_coverage_status, cost_covered, net_profit, net_roi
       FROM public.v_net_roi_daily
      WHERE ${conds.join(' AND ')}
      ORDER BY biz_date DESC
      LIMIT 30`,
    args,
  )
  return { rows, rowCount: rows.length }
}

export async function fetchInventoryContext(
  db: DbExecutor,
  params: {
    warehouseCode?: string
    lowStockOnly?: boolean
    limit?: number
  },
) {
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 12))
  const conds: string[] = ['1=1']
  const args: unknown[] = []
  let idx = 1

  if (params.warehouseCode?.trim()) {
    conds.push(`s.warehouse_code = $${idx++}`)
    args.push(params.warehouseCode.trim())
  }
  if (params.lowStockOnly) {
    conds.push(`s.available_qty < GREATEST(s.safety_stock, COALESCE(p.safety_stock, 0))`)
  }
  args.push(limit)

  const { rows } = await db.query(
    `SELECT s.id, s.product_id, p.spu_code, p.sku_code, p.product_name, p.category,
            s.warehouse_code, s.warehouse_name, s.shop_id,
            s.on_hand_qty, s.locked_qty, s.in_transit_qty, s.available_qty,
            GREATEST(s.safety_stock, COALESCE(p.safety_stock, 0))::int AS safety_stock,
            (s.available_qty < GREATEST(s.safety_stock, COALESCE(p.safety_stock, 0))) AS is_low_stock,
            s.updated_at::text AS updated_at
       FROM public.fact_inventory_stock s
       LEFT JOIN public.dim_product p ON p.id = s.product_id
      WHERE ${conds.join(' AND ')}
      ORDER BY (s.available_qty < GREATEST(s.safety_stock, COALESCE(p.safety_stock, 0))) DESC,
               s.available_qty ASC,
               s.updated_at DESC
      LIMIT $${idx}`,
    args,
  )

  const summary = {
    totalRows: rows.length,
    lowStockCount: rows.filter((r: any) => Boolean(r.is_low_stock)).length,
    totalOnHand: rows.reduce((sum: number, r: any) => sum + Number(r.on_hand_qty || 0), 0),
    totalAvailable: rows.reduce((sum: number, r: any) => sum + Number(r.available_qty || 0), 0),
  }
  return { rows, summary, rowCount: rows.length }
}

export async function fetchAfterSalesContext(
  db: DbExecutor,
  params: {
    tenantId?: number | null
    allowedPlatforms?: string[] | null
    platformCode?: string
    days?: number
    limit?: number
  },
) {
  const tenantId = await resolveTenantId(db, params.tenantId)
  const eff = effectivePlatforms(params.platformCode, params.allowedPlatforms ?? null)
  const days = Math.min(90, Math.max(1, Number(params.days) || 14))
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 12))

  const rmaConds = ['tenant_id = $1', `biz_date >= CURRENT_DATE - ($2::int * INTERVAL '1 day')`]
  const rmaArgs: unknown[] = [tenantId, days]
  let idx = 3
  if (eff !== null) {
    rmaConds.push(`source_platform = ANY($${idx++}::text[])`)
    rmaArgs.push(eff)
  }
  rmaArgs.push(limit)

  const { rows: rmaRows } = await db.query(
    `SELECT rma_no, biz_date::text AS biz_date, source_platform, store_id,
            product_name, rma_type, return_quantity, refund_amount,
            reason_category, inspection_status, status
       FROM public.fact_order_rma_item
      WHERE ${rmaConds.join(' AND ')}
      ORDER BY biz_date DESC, refund_amount DESC
      LIMIT $${idx}`,
    rmaArgs,
  )

  const csConds = [`session_date >= CURRENT_DATE - ($1::int * INTERVAL '1 day')`]
  const csArgs: unknown[] = [days]
  let csIdx = 2
  if (eff !== null) {
    csConds.push(`platform_code = ANY($${csIdx++}::text[])`)
    csArgs.push(eff)
  }
  const { rows: csRows } = await db.query(
    `SELECT platform_code,
            COALESCE(SUM(total_sessions), 0)::int AS total_sessions,
            COALESCE(SUM(timeout_sessions), 0)::int AS timeout_sessions,
            ROUND(COALESCE(AVG(avg_first_response_sec), 0)::numeric, 2) AS avg_first_response_sec,
            ROUND(COALESCE(AVG(satisfaction_rate), 0)::numeric, 2) AS avg_satisfaction_rate,
            COALESCE(SUM(converted_gmv), 0)::numeric(14,2) AS converted_gmv
       FROM public.fact_cs_session
      WHERE ${csConds.join(' AND ')}
      GROUP BY platform_code
      ORDER BY total_sessions DESC`,
    csArgs,
  )

  return { rmaRows, csSummary: csRows, rowCount: rmaRows.length + csRows.length }
}

export async function fetchAnchorScheduleContext(
  db: DbExecutor,
  params: {
    allowedPlatforms?: string[] | null
    platformCode?: string
    days?: number
    limit?: number
  },
) {
  const eff = effectivePlatforms(params.platformCode, params.allowedPlatforms ?? null)
  const days = Math.min(60, Math.max(1, Number(params.days) || 14))
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 12))

  const anchorConds = ['1=1']
  const anchorArgs: unknown[] = []
  let aIdx = 1
  if (eff !== null) {
    anchorConds.push(`(platform_code IS NULL OR platform_code = ANY($${aIdx++}::text[]))`)
    anchorArgs.push(eff)
  }
  anchorArgs.push(limit)

  const { rows: anchors } = await db.query(
    `SELECT id, name, platform, platform_code, level, status
       FROM public.anchors
      WHERE ${anchorConds.join(' AND ')}
      ORDER BY status DESC, id DESC
      LIMIT $${aIdx}`,
    anchorArgs,
  )

  const sessConds = [`ls.date >= CURRENT_DATE - ($1::int * INTERVAL '1 day')`]
  const sessArgs: unknown[] = [days]
  let sIdx = 2
  if (eff !== null) {
    sessConds.push(`(ls.platform_code IS NULL OR ls.platform_code = ANY($${sIdx++}::text[]))`)
    sessArgs.push(eff)
  }
  sessArgs.push(limit)

  const { rows: sessions } = await db.query(
    `SELECT ls.id, ls.room_id, ls.anchor_id, a.name AS anchor_name,
            ls.title, ls.date::text AS date, ls.status, ls.platform_code,
            ls.gmv, ls.orders, ls.online_peak, ls.duration_min,
            ls.gmv_per_hour, ls.retention_rate, ls.interaction_rate, ls.gpm, ls.views
       FROM public.live_sessions ls
       LEFT JOIN public.anchors a ON a.id = ls.anchor_id
      WHERE ${sessConds.join(' AND ')}
      ORDER BY ls.date DESC, ls.id DESC
      LIMIT $${sIdx}`,
    sessArgs,
  )

  return { anchors, sessions, rowCount: sessions.length || anchors.length }
}

export async function fetchAlertsAndTasksContext(
  db: DbExecutor,
  params: {
    limit?: number
  },
) {
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 12))

  const { rows: alerts } = await db.query(
    `SELECT id, severity, title, LEFT(COALESCE(description, ''), 180) AS description,
            event_time::text AS event_time, status, ack_status, session_id
       FROM public.alert_events
      ORDER BY (status = 'pending') DESC, (ack_status = 'pending') DESC, event_time DESC
      LIMIT $1`,
    [limit],
  )

  const { rows: tasks } = await db.query(
    `SELECT id, title, priority, assignee, due_date::text AS due_date,
            progress, status, decision_case_id
       FROM public.improvement_tasks
      ORDER BY (status <> 'completed') DESC, due_date ASC NULLS LAST, id DESC
      LIMIT $1`,
    [limit],
  )

  return { alerts, tasks, rowCount: alerts.length + tasks.length }
}

export async function fetchDataQualityContext(
  db: DbExecutor,
  params: {
    tenantId?: number | null
    allowedPlatforms?: string[] | null
    platformCode?: string
    limit?: number
  },
) {
  const tenantId = await resolveTenantId(db, params.tenantId)
  const eff = effectivePlatforms(params.platformCode, params.allowedPlatforms ?? null)
  const limit = Math.min(30, Math.max(1, Number(params.limit) || 12))

  const conds = ['(tenant_id = $1 OR tenant_id IS NULL)']
  const args: unknown[] = [tenantId]
  let idx = 2
  if (eff !== null) {
    conds.push(`(platform_code IS NULL OR platform_code = '' OR platform_code = ANY($${idx++}::text[]))`)
    args.push(eff)
  }
  args.push(limit)

  const { rows: uploads } = await db.query(
    `SELECT id, file_name, file_type, status, row_count, data_type,
            business_date::text AS business_date, LEFT(COALESCE(error_message, ''), 180) AS error_message,
            platform_code, shop_id, upload_time::text AS upload_time
       FROM public.data_uploads
      WHERE ${conds.join(' AND ')}
      ORDER BY upload_time DESC
      LIMIT $${idx}`,
    args,
  )

  const statusSummary = uploads.reduce<Record<string, number>>((acc, row: any) => {
    const k = String(row.status || 'unknown')
    acc[k] = (acc[k] || 0) + 1
    return acc
  }, {})

  return { uploads, statusSummary, rowCount: uploads.length }
}
