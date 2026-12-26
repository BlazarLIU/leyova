import { z } from 'zod'
import { registerTool } from '../registry.js'
import { queryWithTenant } from '../db.js'

const roomTenantScope = (column: string, paramIdx: number) => `EXISTS (
  SELECT 1 FROM live_rooms lr
  JOIN dim_shop ds ON ds.id = lr.shop_id
  WHERE lr.id = ${column} AND ds.tenant_id = $${paramIdx}
)`

registerTool({
  name: 'generate_review',
  description: 'Generate a structured review draft for a completed live session, including key metrics, issues, and suggestions.',
  inputSchema: z.object({
    sessionId: z.number().int().positive(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const allowAd = ['super_admin', 'admin', 'ops_director', 'finance', 'ad_buyer'].includes(ctx.role)
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT ls.id, ls.date, ls.status, ls.gmv, ls.orders, ls.views,
              ls.uv_value, ls.interaction_rate, ls.retention_rate, ls.gpm,
              ls.conversion_rate, ls.refund_rate,
              a.name AS anchor_name, a.id AS anchor_id,
              r.name AS room_name, r.id AS room_id
       FROM live_sessions ls
       LEFT JOIN anchors a ON a.id = ls.anchor_id
       LEFT JOIN live_rooms r ON r.id = ls.room_id
       WHERE ls.id = $2 AND ls.status = 'completed' AND ${roomTenantScope('ls.room_id', 1)}`,
      [ctx.tenantId, params.sessionId]
    )
    if (rows.length === 0) return { error: 'Session not found or not completed' }
    const s = rows[0]

    const { rows: channelRows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT sc.channel, sc.views, sc.orders, sc.gmv, sc.ad_spend,
              COALESCE(sc.gmv / NULLIF(sc.ad_spend, 0), 0) AS roi
       FROM session_channel_metrics sc
       WHERE sc.session_id = $1
       ORDER BY sc.gmv DESC`,
      [params.sessionId]
    )

    const { rows: anomalyRows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT severity, title, description, event_time
       FROM alert_events
       WHERE status = 'pending' AND tenant_id = $1
       ORDER BY event_time DESC
       LIMIT 5`,
      [ctx.tenantId]
    ).catch(() => ({ rows: [] as any[] }))

    return {
      session: s,
      channels: allowAd ? channelRows : channelRows.map((c: any) => ({ ...c, ad_spend: null, roi: null })),
      anomalies: anomalyRows,
      summary: {
        gmv: parseFloat(s.gmv),
        orders: parseInt(s.orders),
        views: parseInt(s.views),
        uvValue: parseFloat(s.uv_value),
        interactionRate: parseFloat(s.interaction_rate),
        retentionRate: parseFloat(s.retention_rate),
        gpm: parseFloat(s.gpm),
      },
    }
  },
})

registerTool({
  name: 'compare_sessions',
  description: 'Compare two completed live sessions side by side to identify differences in performance.',
  inputSchema: z.object({
    sessionIdA: z.number().int().positive(),
    sessionIdB: z.number().int().positive(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT ls.id, ls.date, ls.gmv, ls.orders, ls.views,
              ls.uv_value, ls.interaction_rate, ls.retention_rate, ls.gpm,
              a.name AS anchor_name
       FROM live_sessions ls
       LEFT JOIN anchors a ON a.id = ls.anchor_id
       WHERE ls.id IN ($2, $3) AND ls.status = 'completed' AND ${roomTenantScope('ls.room_id', 1)}
       ORDER BY ls.id`,
      [ctx.tenantId, params.sessionIdA, params.sessionIdB]
    )
    if (rows.length < 2) return { error: 'One or both sessions not found or not completed' }

    const [a, b] = rows
    const diffs: Record<string, { a: number; b: number; change: number; changePct: number | null }> = {}

    for (const key of ['gmv', 'orders', 'views', 'uv_value', 'interaction_rate', 'retention_rate', 'gpm']) {
      const va = parseFloat(a[key])
      const vb = parseFloat(b[key])
      const change = vb - va
      const changePct = va > 0 ? (change / va) * 100 : null
      diffs[key] = { a: va, b: vb, change, changePct }
    }

    return { sessionA: a, sessionB: b, diffs }
  },
})

registerTool({
  name: 'get_session_anomalies',
  description: 'Get anomalies and alerts for a specific live session or recent unresolved ones.',
  inputSchema: z.object({
    sessionId: z.number().int().positive().optional(),
    limit: z.number().int().positive().max(50).default(10),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const conditions = ["status = 'pending'", 'tenant_id = $1']
    const values: unknown[] = [ctx.tenantId]
    let idx = 2
    if (params.sessionId) {
      conditions.push(`session_id = $${idx++}`)
      values.push(params.sessionId)
    }
    const { rows } = await queryWithTenant(
      ctx.tenantId,
      `SELECT severity, title, description, event_time, status
       FROM alert_events
       WHERE ${conditions.join(' AND ')}
       ORDER BY event_time DESC
       LIMIT $${idx}`,
      [...values, params.limit]
    )
    return rows
  },
})
