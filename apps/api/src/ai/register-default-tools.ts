import { z } from 'zod'
import { registerTool } from './tool-registry.js'
import { withSystemRlsContext } from '../lib/db.js'
import { requireTenantId } from '../lib/tenant-context.js'
import { invokeExternalMcpTool, type McpPluginRow } from '../services/mcp-plugin-manager.js'
import {
  fetchComplianceRulesContext,
  fetchDecisionCasesContext,
  fetchNetRoiSummaryContext,
  fetchInventoryContext,
  fetchAfterSalesContext,
  fetchAnchorScheduleContext,
  fetchAlertsAndTasksContext,
  fetchDataQualityContext,
} from './cross-page-tools.js'
import { queryBusinessLiveSummary, formatBusinessLiveSummary } from './business-data.js'

// Read-only BI / anchor / live tools for OpenClaw planning.

registerTool({
  name: 'get_live_summary',
  description: 'Get a summary of business live sessions; excludes live management grouping data.',
  inputSchema: z.object({
    date: z.string().optional(),
    roomId: z.number().int().positive().optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const summary = await queryBusinessLiveSummary(ctx.pool, { date: params.date, roomId: params.roomId })
    return summary ? formatBusinessLiveSummary(summary) : '当前没有可用的业务直播数据。'
  },
})

registerTool({
  name: 'get_room_health',
  description: 'Get room health metrics for a room or the current user scope.',
  inputSchema: z.object({
    roomId: z.number().int().positive().optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const roomId = params.roomId ?? ctx.scope.roomScope[0]
    if (!roomId) return { rows: [] }
    const { rows } = await ctx.pool.query(
      `SELECT *
       FROM room_health
       WHERE room_id = $1
       ORDER BY created_at DESC
       LIMIT 20`,
      [roomId]
    )
    return rows
  },
})

registerTool({
  name: 'get_anchor_rank',
  description: 'Get the ranking of anchors by performance.',
  inputSchema: z.object({
    period: z.string().optional(),
    limit: z.number().int().positive().max(100).default(10),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const { rows } = await ctx.pool.query(
      `SELECT a.name,
              COALESCE(SUM(ls.gmv), 0) AS total_gmv,
              COALESCE(SUM(ls.orders), 0) AS total_orders,
              COALESCE(AVG(ls.uv_value), 0) AS avg_uv,
              COALESCE(AVG(ls.interaction_rate), 0) AS avg_interaction
       FROM anchors a
       JOIN live_sessions ls ON ls.anchor_id = a.id AND ls.status = 'completed'
       GROUP BY a.id, a.name
       ORDER BY total_gmv DESC
       LIMIT $1`,
      [params.limit]
    )
    return rows
  },
})

registerTool({
  name: 'get_anchor_profile',
  description: 'Get anchor profile and capability overview.',
  inputSchema: z.object({
    anchorId: z.number().int().positive(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const { rows } = await ctx.pool.query(
      `SELECT a.id, a.name, a.platform, a.level, a.status,
              p.tags, p.followers, p.join_date
       FROM anchors a
       LEFT JOIN anchor_profiles p ON p.id = a.id
       WHERE a.id = $1`,
      [params.anchorId]
    )
    return rows[0] ?? null
  },
})

registerTool({
  name: 'analyze_anchor',
  description: 'Analyze anchor performance and summarize strengths and weaknesses.',
  inputSchema: z.object({
    anchorId: z.number().int().positive(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const { rows } = await ctx.pool.query(
      `SELECT a.name,
              COALESCE(SUM(ls.gmv), 0) AS total_gmv,
              COALESCE(SUM(ls.orders), 0) AS total_orders,
              COALESCE(AVG(ls.uv_value), 0) AS avg_uv,
              COALESCE(AVG(ls.interaction_rate), 0) AS avg_interaction,
              COALESCE(AVG(ls.retention_rate), 0) AS avg_retention
       FROM anchors a
       JOIN live_sessions ls ON ls.anchor_id = a.id AND ls.status = 'completed'
       WHERE a.id = $1
       GROUP BY a.id, a.name`,
      [params.anchorId]
    )
    return rows[0] ?? null
  },
})

registerTool({
  name: 'get_bi_dashboard',
  description: 'Get BI dashboard metrics such as GMV, orders, refund and trend overview.',
  inputSchema: z.object({
    date: z.string().optional(),
  }),
  riskLevel: 'read_only',
  execute: async (_params, ctx) => {
    const { rows } = await ctx.pool.query(
      `SELECT
         COALESCE(SUM(gmv), 0) AS total_gmv,
         COALESCE(SUM(orders), 0) AS total_orders,
         COALESCE(SUM(views), 0) AS total_views
       FROM live_sessions
       WHERE status = 'completed'`,
      []
    )
    return rows[0] ?? null
  },
})

registerTool({
  name: 'get_compliance_rules',
  description: 'Query active compliance rule snapshots by platform or keyword.',
  inputSchema: z.object({
    platformCode: z.string().optional(),
    keyword: z.string().optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchComplianceRulesContext(ctx.pool, {
      tenantId: ctx.tenantId,
      platformCode: params.platformCode,
      keyword: params.keyword,
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_decision_cases',
  description: 'Query decision cases with status, risk tier, expected impact, and gate status.',
  inputSchema: z.object({
    status: z.string().optional(),
    domain: z.string().optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchDecisionCasesContext(ctx.pool, {
      tenantId: ctx.tenantId,
      status: params.status,
      domain: params.domain,
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_net_roi_summary',
  description: 'Query daily Net ROI, settled GMV, COGS, platform fee, ad spend, and cost coverage.',
  inputSchema: z.object({
    platformCode: z.string().optional(),
    days: z.number().int().min(1).max(90).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchNetRoiSummaryContext(ctx.pool, {
      tenantId: ctx.tenantId,
      platformCode: params.platformCode,
      days: params.days,
    }),
})

registerTool({
  name: 'get_inventory_context',
  description: 'Query warehouse SKU inventory levels, locked/in-transit quantities, and low-stock alerts.',
  inputSchema: z.object({
    warehouseCode: z.string().optional(),
    lowStockOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchInventoryContext(ctx.pool, {
      warehouseCode: params.warehouseCode,
      lowStockOnly: params.lowStockOnly,
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_after_sales_context',
  description: 'Query recent RMA refund items and customer service response/satisfaction summaries.',
  inputSchema: z.object({
    platformCode: z.string().optional(),
    days: z.number().int().min(1).max(90).optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchAfterSalesContext(ctx.pool, {
      tenantId: ctx.tenantId,
      platformCode: params.platformCode,
      days: params.days,
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_anchor_schedule_context',
  description: 'Query active anchors and recent/scheduled live sessions within platform scope.',
  inputSchema: z.object({
    platformCode: z.string().optional(),
    days: z.number().int().min(1).max(60).optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchAnchorScheduleContext(ctx.pool, {
      platformCode: params.platformCode,
      days: params.days,
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_alerts_and_tasks_context',
  description: 'Query pending alert events and active improvement tasks.',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(30).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchAlertsAndTasksContext(ctx.pool, {
      limit: params.limit,
    }),
})

registerTool({
  name: 'get_data_quality_context',
  description: 'Query recent manual data upload batches, row counts, and failure reasons.',
  inputSchema: z.object({
    platformCode: z.string().optional(),
    limit: z.number().int().min(1).max(30).optional(),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) =>
    fetchDataQualityContext(ctx.pool, {
      tenantId: ctx.tenantId,
      platformCode: params.platformCode,
      limit: params.limit,
    }),
})

registerTool({
  name: 'external_mcp_call',
  description: 'Invoke a read-only tool on an enabled & healthy external/builtin MCP plugin registered in mcp_plugins.',
  inputSchema: z.object({
    pluginId: z.number().int().positive(),
    tool: z.string().min(1).max(120),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
  riskLevel: 'read_only',
  execute: async (params, ctx) => {
    const tenantId = requireTenantId(ctx.tenantId, 'ai.external_mcp_call')
    return withSystemRlsContext(tenantId, async (client) => {
      const { rows } = await client.query<Pick<McpPluginRow, 'tools_json'>>(
        `SELECT tools_json FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
        [tenantId, params.pluginId],
      )
      const tools = Array.isArray(rows[0]?.tools_json) ? rows[0].tools_json : []
      const meta = tools.find((t) => t?.name === params.tool)
      if (!meta || meta.readOnlyHint !== true) {
        return {
          ok: false,
          requiresApproval: true,
          message: `工具 ${params.tool} 未声明只读标记（readOnlyHint=true），请改用受控写工具 external_mcp_write 提交人工审批`,
        }
      }
      return invokeExternalMcpTool(client, tenantId, params.pluginId, params.tool, params.arguments || {})
    })
  },
})

registerTool({
  name: 'external_mcp_write',
  description: 'Invoke a write or state-mutating tool on an enabled & healthy MCP plugin (always guarded by HITL approval).',
  inputSchema: z.object({
    pluginId: z.number().int().positive(),
    tool: z.string().min(1).max(120),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
  riskLevel: 'write_with_approval',
  execute: async (params, ctx) => {
    const tenantId = requireTenantId(ctx.tenantId, 'ai.external_mcp_write')
    return withSystemRlsContext(tenantId, (client) =>
      invokeExternalMcpTool(client, tenantId, params.pluginId, params.tool, params.arguments || {}),
    )
  },
})
