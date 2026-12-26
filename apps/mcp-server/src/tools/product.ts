import { z } from 'zod'
import { registerTool } from '../registry.js'
import { queryWithTenant } from '../db.js'

const productTenantScope = (paramIdx: number) => `EXISTS (
  SELECT 1 FROM live_sessions ls
  JOIN live_rooms lr ON lr.id = ls.room_id
  JOIN dim_shop ds ON ds.id = lr.shop_id
  WHERE ls.id = sp.session_id AND ds.tenant_id = $${paramIdx}
)`

registerTool({
  name: 'get_product_sales',
  description: 'Get product sales data including GMV, units sold, and click-to-deal conversion by product.',
  inputSchema: z.object({
    sessionId: z.number().int().positive().optional(),
    limit: z.number().int().positive().max(100).default(20),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const conditions: string[] = [productTenantScope(1)]
    const values: unknown[] = [ctx.tenantId]
    let idx = 2
    if (params.sessionId) {
      conditions.push(`sp.session_id = $${idx++}`)
      values.push(params.sessionId)
    }
    const where = `WHERE ${conditions.join(' AND ')}`
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT dp.id, dp.product_name AS name, dp.sku_code AS sku, dp.category,
              COALESCE(SUM(sp.sold_count), 0) AS units_sold,
              COALESCE(SUM(sp.payment_amount), 0) AS total_gmv,
              COALESCE(AVG(sp.click_deal_rate), 0) AS avg_conversion
       FROM session_plan_products sp
       JOIN dim_product dp ON dp.id::text = sp.product_id::text OR dp.sku_code = sp.product_code
       ${where}
       GROUP BY dp.id, dp.product_name, dp.sku_code, dp.category
       ORDER BY total_gmv DESC
       LIMIT $${idx}`,
      [...values, params.limit]
    )
    return rows
  },
})

registerTool({
  name: 'get_product_conversion',
  description: 'Get product conversion funnel data: impressions, clicks, orders, and GMV.',
  inputSchema: z.object({
    productId: z.number().int().positive().optional(),
    sessionId: z.number().int().positive().optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const conditions: string[] = [productTenantScope(1)]
    const values: unknown[] = [ctx.tenantId]
    let idx = 2
    if (params.productId) {
      conditions.push(`sp.product_id::text = $${idx++}::text`)
      values.push(params.productId)
    }
    if (params.sessionId) {
      conditions.push(`sp.session_id = $${idx++}`)
      values.push(params.sessionId)
    }
    const where = `WHERE ${conditions.join(' AND ')}`
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT sp.product_id,
              COALESCE(SUM(sp.exposure_users), 0) AS views,
              COALESCE(SUM(sp.click_users), 0) AS clicks,
              COALESCE(SUM(sp.order_count), 0) AS orders,
              COALESCE(AVG(sp.click_deal_rate), 0) AS avg_conversion
       FROM session_plan_products sp
       ${where}
       GROUP BY sp.product_id
       ORDER BY orders DESC`,
      values
    )
    return rows
  },
})

registerTool({
  name: 'get_product_mix',
  description: 'Get product mix performance by category and contribution.',
  inputSchema: z.object({
    sessionId: z.number().int().positive().optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const conditions: string[] = [productTenantScope(1)]
    const values: unknown[] = [ctx.tenantId]
    let idx = 2
    if (params.sessionId) {
      conditions.push(`sp.session_id = $${idx++}`)
      values.push(params.sessionId)
    }
    const where = `WHERE ${conditions.join(' AND ')}`
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT dp.category,
              COUNT(DISTINCT dp.id) AS product_count,
              COALESCE(SUM(sp.payment_amount), 0) AS total_gmv,
              COALESCE(SUM(sp.order_count), 0) AS total_orders
       FROM session_plan_products sp
       JOIN dim_product dp ON dp.id::text = sp.product_id::text OR dp.sku_code = sp.product_code
       ${where}
       GROUP BY dp.category
       ORDER BY total_gmv DESC`,
      values
    )
    return rows
  },
})
