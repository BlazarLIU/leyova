/**
 * routes/mcp-plugins.ts — 内置与第三方 MCP 插件管理路由
 */

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { sendError, sendOk } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireRole } from '../lib/guard.js'
import { writeAuditLog } from '../lib/audit.js'
import { tenantIdOf } from '../lib/tenant-context.js'
import {
  createOrUpdateMcpPlugin,
  deleteMcpPlugin,
  listMcpPlugins,
  testAndSaveMcpPlugin,
  toggleMcpPlugin,
} from '../services/mcp-plugin-manager.js'

const createPluginSchema = z.object({
  slug: z.string().trim().max(80).optional(),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  transport: z.enum(['http', 'sse']).default('http'),
  endpointUrl: z.string().trim().min(1).max(1000),
  authType: z.enum(['none', 'bearer', 'header']).default('none'),
  authToken: z.string().trim().max(2000).optional(),
  headers: z.record(z.string().max(100), z.string().max(2000)).optional(),
})

export async function mcpPluginRoutes(app: FastifyInstance) {
  app.get(
    '/api/v1/mcp-plugins',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      try {
        const tenantId = tenantIdOf((request as any).user, 'mcp-plugins')
        const plugins = await withRlsContext(request, (client) => listMcpPlugins(client, tenantId))
        return sendOk(reply, plugins)
      } catch (err) {
        return sendError(reply, 500, (err as Error)?.message || '读取 MCP 插件失败')
      }
    },
  )

  app.post(
    '/api/v1/mcp-plugins',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const parsed = createPluginSchema.safeParse(request.body)
      if (!parsed.success) {
        return sendError(reply, 400, parsed.error.issues[0]?.message || 'MCP 插件参数不合法')
      }
      try {
        const tenantId = tenantIdOf((request as any).user, 'mcp-plugins')
        const userId = Number((request as any).user?.id) || null
        const created = await withRlsContext(request, async (client) => {
          const plugin = await createOrUpdateMcpPlugin(client, {
            tenantId,
            userId,
            ...parsed.data,
          })
          await writeAuditLog(client, {
            action: 'mcp_plugin.upsert',
            resourceType: 'mcp_plugins',
            resourceId: plugin.id,
            afterData: { slug: plugin.slug, name: plugin.name, transport: plugin.transport, authType: plugin.authType },
            request,
          })
          return plugin
        })
        reply.code(201)
        return sendOk(reply, created)
      } catch (err) {
        return sendError(reply, 400, (err as Error)?.message || '保存 MCP 插件失败')
      }
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/v1/mcp-plugins/:id/test',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const pluginId = Number(request.params.id)
      if (!Number.isInteger(pluginId) || pluginId <= 0) return sendError(reply, 400, '无效插件 ID')
      try {
        const tenantId = tenantIdOf((request as any).user, 'mcp-plugins')
        const res = await withRlsContext(request, async (client) => {
          const tested = await testAndSaveMcpPlugin(client, tenantId, pluginId)
          await writeAuditLog(client, {
            action: 'mcp_plugin.test',
            resourceType: 'mcp_plugins',
            resourceId: pluginId,
            afterData: { ok: tested.ok, latencyMs: tested.latencyMs, toolCount: tested.plugin.toolCount },
            request,
          })
          return tested
        })
        return sendOk(reply, res)
      } catch (err) {
        return sendError(reply, 400, (err as Error)?.message || 'MCP 插件检测失败')
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { enabled?: boolean } }>(
    '/api/v1/mcp-plugins/:id/toggle',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const pluginId = Number(request.params.id)
      if (!Number.isInteger(pluginId) || pluginId <= 0) return sendError(reply, 400, '无效插件 ID')
      try {
        const tenantId = tenantIdOf((request as any).user, 'mcp-plugins')
        const updated = await withRlsContext(request, async (client) => {
          const res = await toggleMcpPlugin(client, tenantId, pluginId, request.body?.enabled)
          await writeAuditLog(client, {
            action: 'mcp_plugin.toggle',
            resourceType: 'mcp_plugins',
            resourceId: pluginId,
            afterData: { enabled: res.enabled },
            request,
          })
          return res
        })
        return sendOk(reply, updated)
      } catch (err) {
        return sendError(reply, 400, (err as Error)?.message || '切换 MCP 插件状态失败')
      }
    },
  )

  app.delete<{ Params: { id: string } }>(
    '/api/v1/mcp-plugins/:id',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const pluginId = Number(request.params.id)
      if (!Number.isInteger(pluginId) || pluginId <= 0) return sendError(reply, 400, '无效插件 ID')
      try {
        const tenantId = tenantIdOf((request as any).user, 'mcp-plugins')
        await withRlsContext(request, async (client) => {
          await deleteMcpPlugin(client, tenantId, pluginId)
          await writeAuditLog(client, {
            action: 'mcp_plugin.delete',
            resourceType: 'mcp_plugins',
            resourceId: pluginId,
            request,
          })
        })
        return sendOk(reply, { deleted: true, id: pluginId })
      } catch (err) {
        return sendError(reply, 400, (err as Error)?.message || '删除 MCP 插件失败')
      }
    },
  )
}
