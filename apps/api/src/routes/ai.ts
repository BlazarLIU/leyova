import type { FastifyInstance } from 'fastify'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext, withRlsPool, type DbExecutor } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/guard.js'
import { tenantIdOf } from '../lib/tenant-context.js'
import { buildOpenVikingIdentity } from '../lib/openviking-client.js'
import { writeAuditLog } from '../lib/audit.js'
import { env } from '../config/env.js'
import { shanghaiDate } from '../services/ops-jobs.js'
import type { AiScopeContext } from '../lib/ai-types.js'
import {
  isAdminRole,
  buildSessionsQuery,
  assertConversationOwnership,
  resolveApprovalAction,
  resolveRejectAction,
} from '../lib/ai-access.js'
import { runAnalysis } from '../ai/orchestrator.js'
import { createAssistantRun, executeAssistantRun } from '../ai/run/engine.js'
import { listTools } from '../ai/tool-registry.js'
import { getLlmProvider, buildLlmProvider, getPublicLlmConfig, saveLlmConfig, testLlmConfig } from '../ai/llm/index.js'
import { isLocalOrPrivateHost } from '../ai/llm/provider.js'
import { loadModelProfiles } from '../ai/llm/gateway.js'
import { decryptCredential, encryptCredential, maskCredential } from '../modules/data-governance/security.js'
import { formatAnalysisToMarkdown } from '../ai/run/format.js'

export async function aiRoutes(app: FastifyInstance) {
  // ── GET /api/v1/assistant/capabilities ── 模型与工具能力清单（按角色过滤） ──
  app.get('/api/v1/assistant/capabilities', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = request.user as { role?: string } | undefined
    const role = user?.role || 'ops_staff'

    let permissions: Array<{ resource: string; action: string }> = []
    try {
      const { rows } = await withRlsContext(request, (client) =>
        client.query<{ resource: string; action: string }>(
          `SELECT resource, action
             FROM public.sys_role_permission
            WHERE role_code = $1 AND effect = 'allow'`,
          [role]
        )
      )
      permissions = rows
    } catch (err) {
      request.log.warn({ err }, 'assistant/capabilities permission lookup failed')
    }

    const tools = listTools()
      .filter((t) => t.riskLevel !== 'forbidden')
      .map((t) => {
        let available = true
        const permission = t.requiredPermission
        if (t.riskLevel === 'admin_only' && role !== 'super_admin') {
          available = false
        } else if (permission && role !== 'super_admin') {
          if (permission.startsWith('module:')) {
            available = permissions.some((p) => p.resource === permission)
          } else {
            const idx = permission.lastIndexOf(':')
            const resource = idx > 0 ? permission.slice(0, idx) : permission
            const action = idx > 0 ? permission.slice(idx + 1) : '*'
            available = permissions.some(
              (p) =>
                (p.resource === resource || p.resource === '*') &&
                (p.action === action || p.action === '*')
            )
          }
        }
        return {
          name: t.name,
          description: t.description,
          riskLevel: t.riskLevel,
          requiredPermission: permission || null,
          available,
        }
      })

    const { config, provider } = await getLlmProvider()
    const health = await provider.healthCheck()

    return sendOk(reply, {
      role,
      engine: config.enabled ? 'rule+llm' : 'rule',
      llm: {
        enabled: config.enabled,
        protocol: config.protocol,
        provider: config.protocol === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible',
        baseUrlHost: health.baseUrlHost,
        models: config.model
          ? [
              {
                id: config.model,
                label: config.model,
                default: true,
                available: health.available,
              },
            ]
          : [],
        health,
      },
      tools: {
        total: tools.length,
        available: tools.filter((t) => t.available).length,
        items: tools,
      },
      generatedAt: new Date().toISOString(),
    })
  })

  // ── 模型配置（超管）：OpenAI / Anthropic 兼容协议可选 ──
  app.get('/api/v1/assistant/llm-config', { preHandler: [requireRole(['super_admin'])] }, async (_request, reply) => {
    return sendOk(reply, await getPublicLlmConfig())
  })

  app.put('/api/v1/assistant/llm-config', { preHandler: [requireRole(['super_admin'])] }, async (request, reply) => {
    const user = request.user as { id?: number } | undefined
    const body = (request.body || {}) as Record<string, any>
    try {
      const saved = await saveLlmConfig(
        {
          enabled: body.enabled !== false,
          protocol: String(body.protocol || ''),
          apiBase: String(body.apiBase || ''),
          model: String(body.model || ''),
          apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
          clearApiKey: body.clearApiKey === true,
        },
        user?.id
      )
      await withRlsContext(request, (client) =>
        writeAuditLog(client, {
          request,
          action: 'assistant.llm_config.update',
          resourceType: 'llm_provider_config',
          resourceId: '1',
          afterData: {
            enabled: saved.enabled,
            protocol: saved.protocol,
            apiBase: saved.apiBase,
            model: saved.model,
            keySource: saved.keySource,
          },
        })
      ).catch(() => undefined)
      return sendOk(reply, saved)
    } catch (err) {
      return sendError(reply, 400, (err as Error)?.message || '保存失败')
    }
  })

  app.post('/api/v1/assistant/llm/test', { preHandler: [requireRole(['super_admin'])] }, async (request, reply) => {
    const body = (request.body || {}) as Record<string, any>
    try {
      const health = await testLlmConfig({
        protocol: body.protocol,
        apiBase: body.apiBase,
        model: body.model,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
      })
      return sendOk(reply, health)
    } catch (err) {
      return sendError(reply, 400, (err as Error)?.message || '探活失败')
    }
  })

  // ── 模型能力槽位（超管）：列出 ai_model_profile、多模态槽位配置与真实探活 ──
  app.get('/api/v1/assistant/llm-profiles', { preHandler: [requireRole(['super_admin'])] }, async (request, reply) => {
    try {
      const tenantId = tenantIdOf(request.user as any)
      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `SELECT id, profile_key AS "profileKey", name, protocol, api_base AS "apiBase", model,
                  api_key_enc AS "apiKeyEnc", capability, input_modalities AS "inputModalities",
                  supports_tools AS "supportsTools", supports_stream AS "supportsStream",
                  context_window AS "contextWindow", is_default_for_capability AS "isDefaultForCapability",
                  is_enabled AS "isEnabled", priority, updated_at AS "updatedAt"
             FROM public.ai_model_profile
            WHERE tenant_id = $1
            ORDER BY capability, priority, id`,
          [tenantId],
        ),
      )
      const sanitized = rows.map(({ apiKeyEnc, ...rest }: any) => {
        let masked = ''
        if (apiKeyEnc) {
          try {
            masked = maskCredential(decryptCredential(String(apiKeyEnc)))
          } catch {
            masked = '****'
          }
        }
        return {
          ...rest,
          hasApiKey: Boolean(apiKeyEnc),
          apiKeyMasked: masked,
        }
      })
      return sendOk(reply, sanitized)
    } catch (err) {
      return sendError(reply, 500, '获取模型能力槽位失败')
    }
  })

  app.put('/api/v1/assistant/llm-profiles/multimodal', { preHandler: [requireRole(['super_admin'])] }, async (request, reply) => {
    const user = request.user as { id?: number } | undefined
    const body = (request.body || {}) as Record<string, any>
    const protocol = body.protocol === 'anthropic' ? 'anthropic' : 'openai'
    const apiBase = String(body.apiBase || '').trim().replace(/\/+$/, '')
    const model = String(body.model || '').trim()
    const enabled = body.enabled !== false
    const clearApiKey = body.clearApiKey === true
    const rawKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''

    if (!apiBase || !model) return sendError(reply, 400, '多模态模型 API Base URL 与模型 ID 不能为空')
    if (isLocalOrPrivateHost(apiBase)) return sendError(reply, 400, '拒绝内网或本机 API 地址')

    try {
      const tenantId = tenantIdOf(user as any)
      const saved = await withRlsContext(request, async (client) => {
        const existing = await client.query<{ api_key_enc: string | null }>(
          `SELECT api_key_enc FROM public.ai_model_profile WHERE tenant_id = $1 AND profile_key = 'multimodal' LIMIT 1`,
          [tenantId],
        )
        const prevEnc = existing.rows[0]?.api_key_enc || ''
        const nextEnc = clearApiKey ? '' : rawKey ? encryptCredential(rawKey) : prevEnc

        const { rows } = await client.query(
          `INSERT INTO public.ai_model_profile
             (tenant_id, profile_key, name, protocol, api_base, api_key_enc, model,
              priority, capability, input_modalities, supports_tools, supports_stream,
              is_default_for_capability, is_fallback, is_enabled)
           VALUES ($1, 'multimodal', '多模态理解大模型', $2, $3, $4, $5,
                   50, 'multimodal', ARRAY['text','image']::text[], FALSE, TRUE, TRUE, FALSE, $6)
           ON CONFLICT (tenant_id, profile_key) DO UPDATE SET
             protocol = EXCLUDED.protocol,
             api_base = EXCLUDED.api_base,
             api_key_enc = EXCLUDED.api_key_enc,
             model = EXCLUDED.model,
             capability = 'multimodal',
             input_modalities = ARRAY['text','image']::text[],
             is_default_for_capability = TRUE,
             is_enabled = EXCLUDED.is_enabled,
             updated_at = now()
           RETURNING id, profile_key AS "profileKey", name, protocol, api_base AS "apiBase", model,
                     capability, input_modalities AS "inputModalities",
                     is_default_for_capability AS "isDefaultForCapability",
                     is_enabled AS "isEnabled", updated_at AS "updatedAt"`,
          [tenantId, protocol, apiBase, nextEnc, model, enabled],
        )
        await writeAuditLog(client, {
          request,
          action: 'assistant.multimodal_profile.update',
          resourceType: 'ai_model_profile',
          resourceId: String(rows[0].id),
          afterData: { protocol, apiBase, model, enabled, hasApiKey: Boolean(nextEnc) },
        }).catch(() => undefined)
        return {
          ...rows[0],
          hasApiKey: Boolean(nextEnc),
          apiKeyMasked: nextEnc ? (rawKey ? maskCredential(rawKey) : '****') : '',
        }
      })
      return sendOk(reply, saved)
    } catch (err) {
      return sendError(reply, 400, (err as Error)?.message || '保存多模态模型配置失败')
    }
  })

  app.post('/api/v1/assistant/llm-profiles/multimodal/test', { preHandler: [requireRole(['super_admin'])] }, async (request, reply) => {
    const body = (request.body || {}) as Record<string, any>
    try {
      const tenantId = tenantIdOf(request.user as any)
      const existing = await withRlsContext(request, (client) =>
        client.query<{ protocol: string; api_base: string; model: string; api_key_enc: string | null }>(
          `SELECT protocol, api_base, model, api_key_enc
             FROM public.ai_model_profile
            WHERE tenant_id = $1 AND profile_key = 'multimodal'
            LIMIT 1`,
          [tenantId],
        ),
      )
      const row = existing.rows[0]
      const protocol = (body.protocol === 'anthropic' || body.protocol === 'openai')
        ? body.protocol
        : (row?.protocol === 'anthropic' ? 'anthropic' : 'openai')
      const apiBase = String(body.apiBase || row?.api_base || '').trim().replace(/\/+$/, '')
      const model = String(body.model || row?.model || '').trim()
      let apiKey = typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : ''
      if (!apiKey && row?.api_key_enc) {
        apiKey = decryptCredential(row.api_key_enc)
      }
      if (!apiBase || !model) return sendError(reply, 400, '请先填写多模态 API Base URL 与模型 ID')
      if (isLocalOrPrivateHost(apiBase)) return sendError(reply, 400, '拒绝内网或本机 API 地址')

      const provider = buildLlmProvider({ enabled: true, protocol, apiBase, apiKey, model })
      const health = await provider.healthCheck(true)
      return sendOk(reply, health)
    } catch (err) {
      return sendError(reply, 400, (err as Error)?.message || '多模态模型探活失败')
    }
  })

  app.post<{ Params: { profileKey: string } }>(
    '/api/v1/assistant/llm-profiles/:profileKey/probe',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      try {
        const tenantId = tenantIdOf(request.user as any)
        const profileKey = String(request.params.profileKey || '')
        const profiles = await withRlsContext(request, (client) => loadModelProfiles(client, tenantId))
        const profile = profiles.find((p) => p.key === profileKey)
        if (!profile) return sendError(reply, 404, `模型槽位 ${profileKey} 不存在、已禁用或地址被拒绝`)
        const provider = buildLlmProvider({
          enabled: true,
          protocol: profile.protocol,
          apiBase: profile.apiBase,
          apiKey: profile.apiKey,
          model: profile.model,
        })
        const health = await provider.healthCheck(true)
        return sendOk(reply, {
          profileKey,
          capability: profile.capability || 'chat',
          inputModalities: profile.inputModalities || ['text'],
          model: profile.model,
          health,
        })
      } catch (err) {
        return sendError(reply, 400, (err as Error)?.message || '模型探活失败')
      }
    },
  )

  // ── GET /api/v1/ai/daily-report ── 数据驱动日报简报
  app.get('/api/v1/ai/daily-report', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      // P2-D6：默认「今天/昨天」按上海时区取日期，避免 UTC 切日导致日报错位一天
      const today = shanghaiDate()
      const yesterday = shanghaiDate(-1)
      const { ts, ys, anchorPerf, channelPerf, alerts } = await withRlsContext(request, async (client) => {
        const { rows: todayStats } = await client.query(
          `SELECT
             COALESCE(SUM(gmv), 0) AS total_gmv,
             COALESCE(SUM(orders), 0) AS total_orders,
             COALESCE(SUM(views), 0) AS total_views,
             COALESCE(AVG(uv_value), 0) AS avg_uv_value,
             COALESCE(AVG(interaction_rate), 0) AS avg_interaction_rate,
             COALESCE(AVG(retention_rate), 0) AS avg_retention_rate,
             COUNT(*) AS session_count
           FROM live_sessions WHERE date = $1::date AND status = 'completed'`,
          [today],
        )

        const { rows: yestStats } = await client.query(
          `SELECT
             COALESCE(SUM(gmv), 0) AS total_gmv,
             COALESCE(SUM(orders), 0) AS total_orders,
             COALESCE(SUM(views), 0) AS total_views,
             COUNT(*) AS session_count
           FROM live_sessions WHERE date = $1::date AND status = 'completed'`,
          [yesterday],
        )

        const { rows: anchors } = await client.query(
          `SELECT a.name,
                  COALESCE(ls.gmv, 0) AS gmv,
                  COALESCE(ls.orders, 0) AS orders,
                  COALESCE(ls.views, 0) AS views,
                  COALESCE(ls.uv_value, 0) AS uv_value,
                  COALESCE(ls.interaction_rate, 0) AS interaction_rate,
                  COALESCE(ls.gpm, 0) AS gpm
           FROM anchors a
           LEFT JOIN live_sessions ls ON ls.anchor_id = a.id AND ls.date = $1::date AND ls.status = 'completed'
           WHERE a.status = 1
           ORDER BY ls.gmv DESC NULLS LAST`,
          [today],
        )

        const { rows: channels } = await client.query(
          `SELECT sc.channel,
                  COALESCE(SUM(sc.views), 0) AS views,
                  COALESCE(SUM(sc.orders), 0) AS orders,
                  COALESCE(SUM(sc.gmv), 0) AS gmv,
                  COALESCE(SUM(sc.ad_spend), 0) AS ad_spend,
                  COALESCE(SUM(sc.gmv) / NULLIF(SUM(sc.ad_spend), 0), 0) AS roi
           FROM session_channel_metrics sc
           JOIN live_sessions s ON s.id = sc.session_id
           WHERE s.date = $1::date
           GROUP BY sc.channel
           ORDER BY sc.channel`,
          [today],
        )

        const { rows: alertRows } = await client.query(
          `SELECT severity, title, description
           FROM alert_events
           WHERE status = 'pending'
           ORDER BY event_time DESC LIMIT 3`,
        )
        return { ts: todayStats[0], ys: yestStats[0], anchorPerf: anchors, channelPerf: channels, alerts: alertRows }
      })
      const gmvChange = ys.total_gmv > 0 ? ((ts.total_gmv - ys.total_gmv) / ys.total_gmv * 100).toFixed(1) : null
      const ordersChange = ys.total_orders > 0 ? ((ts.total_orders - ys.total_orders) / ys.total_orders * 100).toFixed(1) : null
      const viewsChange = ys.total_views > 0 ? ((ts.total_views - ys.total_views) / ys.total_views * 100).toFixed(1) : null

      const lines: string[] = []
      lines.push(`# 📊 leyova 数据日报 · ${today}`)
      lines.push('')
      lines.push(`## 今日概览`)
      lines.push(`- 直播场次：${ts.session_count} 场`)
      lines.push(`- 总 GMV：¥${(ts.total_gmv / 10000).toFixed(1)}万${gmvChange ? `（${+gmvChange >= 0 ? '↑' : '↓'}${Math.abs(+gmvChange)}%）` : ''}`)
      lines.push(`- 总订单：${ts.total_orders} 单${ordersChange ? `（${+ordersChange >= 0 ? '↑' : '↓'}${Math.abs(+ordersChange)}%）` : ''}`)
      lines.push(`- 总观看：${ts.total_views.toLocaleString()}${viewsChange ? `（${+viewsChange >= 0 ? '↑' : '↓'}${Math.abs(+viewsChange)}%）` : ''}`)
      lines.push(`- 平均 UV 价值：${parseFloat(ts.avg_uv_value).toFixed(2)}`)
      lines.push(`- 平均互动率：${parseFloat(ts.avg_interaction_rate).toFixed(1)}%`)
      lines.push(`- 平均留存率：${parseFloat(ts.avg_retention_rate).toFixed(1)}%`)
      lines.push('')
      lines.push(`## 主播表现`)
      const activeAnchors = anchorPerf.filter((a: any) => a.gmv > 0)
      if (activeAnchors.length > 0) {
        activeAnchors.forEach((a: any, i: number) => {
          lines.push(`- **${i + 1}. ${a.name}** — GMV ¥${(a.gmv / 10000).toFixed(1)}万 | 订单 ${a.orders} | UV ${parseFloat(a.uv_value).toFixed(2)} | 互动 ${parseFloat(a.interaction_rate).toFixed(1)}%`)
        })
      } else {
        lines.push('> 今日暂无活跃主播数据')
      }
      lines.push('')
      lines.push(`## 渠道表现`)
      if (channelPerf.length > 0) {
        channelPerf.forEach((c: any) => {
          const spendInfo = c.ad_spend > 0 ? ` | 投放 ¥${(c.ad_spend / 10000).toFixed(1)}万 | ROI ${parseFloat(c.roi).toFixed(2)}` : ''
          lines.push(`- **${c.channel}** — GMV ¥${(c.gmv / 10000).toFixed(1)}万 | 观看 ${c.views.toLocaleString()} | 订单 ${c.orders}${spendInfo}`)
        })
      } else {
        lines.push('> 暂无渠道数据')
      }
      lines.push('')
      if (alerts.length > 0) {
        lines.push(`## ⚠️ 待处理预警（${alerts.length} 条）`)
        alerts.forEach((a: any) => {
          const icon = a.severity === 'critical' ? '🔴' : a.severity === 'warning' ? '🟡' : '🔵'
          lines.push(`- ${icon} **${a.title}** — ${(a.description || '').slice(0, 80)}`)
        })
      }

      return sendOk(reply, {
        date: today,
        overview: {
          sessionCount: ts.session_count,
          totalGmv: parseFloat(ts.total_gmv),
          totalOrders: parseInt(ts.total_orders),
          totalViews: parseInt(ts.total_views),
          avgUvValue: parseFloat(ts.avg_uv_value),
          avgInteractionRate: parseFloat(ts.avg_interaction_rate),
          avgRetentionRate: parseFloat(ts.avg_retention_rate),
          gmvChange: gmvChange ? parseFloat(gmvChange) : null,
          ordersChange: ordersChange ? parseFloat(ordersChange) : null,
          viewsChange: viewsChange ? parseFloat(viewsChange) : null,
        },
        anchors: anchorPerf.map((a: any) => ({
          name: a.name, gmv: parseFloat(a.gmv), orders: parseInt(a.orders),
          views: parseInt(a.views), uvValue: parseFloat(a.uv_value),
          interactionRate: parseFloat(a.interaction_rate), gpm: parseFloat(a.gpm),
        })),
        channels: channelPerf.map((c: any) => ({
          channel: c.channel, views: parseInt(c.views), orders: parseInt(c.orders),
          gmv: parseFloat(c.gmv), adSpend: parseFloat(c.ad_spend),
          roi: parseFloat(c.roi),
        })),
        alerts: alerts.map((a: any) => ({
          severity: a.severity, title: a.title, description: (a.description || '').slice(0, 200),
        })),
        markdown: lines.join('\n'),
      })
    } catch (err) {
      request.log.warn({ err }, 'ai/daily-report query failed')
      return sendOk(reply, {
        // P2-D6 范围外批次：日报数据日期按上海日历日
        date: shanghaiDate(0),
        overview: { sessionCount: 0, totalGmv: 0, totalOrders: 0, totalViews: 0, avgUvValue: 0, avgInteractionRate: 0, avgRetentionRate: 0, gmvChange: null, ordersChange: null, viewsChange: null },
        anchors: [], channels: [], alerts: [],
        markdown: '# 📊 数据日报\n\n> 暂无数据，请确认今日数据是否已上传。',
      })
    }
  })

  // ── GET /api/v1/ai/sessions ── 对话列表（仅本人；系统管理员可见全部用户）
  app.get('/api/v1/ai/sessions', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    const isAdmin = isAdminRole(user.role)
    try {
      const { text, params } = buildSessionsQuery(isAdmin, user.id)
      const { rows } = await withRlsContext(request, (client) => client.query(text, params))
      return sendOk(reply, rows)
    } catch (err) {
      request.log.warn({ err }, 'ai/sessions query failed')
      return sendOk(reply, [])
    }
  })

  // ── POST /api/v1/ai/chat ── AI 回复
  app.post('/api/v1/ai/chat', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const body = request.body as { message: string; conversationId?: string; thinkingEnabled?: boolean; planMode?: boolean; subagentEnabled?: boolean }
      const message = (body?.message || '').trim()
      if (!message) {
        return sendError(reply, 400, '消息内容不能为空')
      }

      const result = await withRlsPool(request, async (pool) => {
        let convId = body.conversationId

        if (convId && convId !== 'default') {
          const ownership = await assertConversationOwnership(pool, convId, user)
          if (!ownership.ok) {
            return { errStatus: 403 as const, errMsg: '会话不可访问' }
          }
        }

        // P2-D7：建会话 → 写消息 → 更新时间戳三步合并为同一事务，
        // 避免中途失败遗留空会话或「有会话无消息」的脏数据
        const tx = await pool.connect()
        try {
          await tx.query('BEGIN')
          if (!convId || convId === 'default') {
            const title = message.slice(0, 50)
            const { rows: convRows } = await tx.query(
              `INSERT INTO ai_conversations (user_id, title, model_name, status)
               VALUES ($1, $2, $3, 'active') RETURNING id`,
              [user.id, title, 'agentic-bi-v4'],
            )
            convId = convRows[0]?.id?.toString()
            if (!convId) {
              await tx.query('ROLLBACK')
              return { errStatus: 500 as const, errMsg: '创建会话失败' }
            }
          }

          await tx.query(
            `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`,
            [convId, message],
          )
          await tx.query('UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1', [convId])
          await tx.query('COMMIT')
        } catch (err) {
          await tx.query('ROLLBACK').catch(() => undefined)
          throw err
        } finally {
          tx.release()
        }

        const { rows: bindings } = await pool.query(
          `SELECT openviking_account, openviking_user,
                  knowledge_role_workspace, knowledge_public_workspace
           FROM ai_context_bindings
           WHERE user_id = $1 AND scope_type = 'user' AND scope_id = $2
           LIMIT 1`,
          [user.id, `user:${user.id}`],
        ).catch(() => ({ rows: [] as any[] }))

        const identity = buildOpenVikingIdentity(tenantIdOf(user as any), user.id)
        const scope: AiScopeContext = {
          userId: user.id,
          username: user.username,
          role: user.role,
          scopeType: 'user',
          scopeId: `user:${user.id}`,
          roomScope: [],
          openvikingAccount: bindings[0]?.openviking_account || identity.account,
          openvikingUser: bindings[0]?.openviking_user || identity.user,
          knowledgeRoleWorkspace: bindings[0]?.knowledge_role_workspace,
          knowledgePublicWorkspace: bindings[0]?.knowledge_public_workspace,
        }

        let replyText = ''
        let provider = 'agentic-run-engine'
        let modelName = 'agentic-bi-v4'

        try {
          const run = await createAssistantRun(
            {
              question: message,
              userId: user.id,
              tenantId: tenantIdOf(user),
              conversationId: convId,
              agentKey: 'business_analyst',
              triggerType: 'chat',
            },
            pool,
          )
          await executeAssistantRun(run.runId, pool)

          const lastMsg = await pool.query<{ content: string }>(
            `SELECT content FROM ai_messages WHERE conversation_id = $1 AND role = 'assistant' ORDER BY id DESC LIMIT 1`,
            [convId],
          )
          replyText = lastMsg.rows[0]?.content || ''
        } catch (runErr) {
          request.log.warn({ runErr }, 'Assistant run execution failed, fallback to runAnalysis')
          try {
            const analysisRes = await runAnalysis(
              {
                question: message,
                role: user.role,
                userId: user.id,
                tenantId: tenantIdOf(user),
                conversationId: Number(convId),
              },
              null,
              pool,
            )
            replyText = formatAnalysisToMarkdown(analysisRes)
            provider = 'agentic-orchestrator'
          } catch (orchErr) {
            request.log.warn({ orchErr }, 'Agentic runAnalysis failed, fallback to rule engine')
            replyText = await generateDataDrivenReply(pool, message).catch(() => '')
            provider = 'fallback'
            modelName = 'rule-engine-fallback'
          }

          if (replyText) {
            await pool.query(
              `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'assistant', $2)`,
              [convId, replyText],
            )
          }
        }

        // M14：三级降级（run 引擎 → runAnalysis → 规则引擎）全部失败时如实报错，
        // 不再返回 200 + 空回复掩盖故障
        if (!replyText) {
          await logAiToolCall(pool, {
            conversationId: Number(convId),
            actorUserId: user.id,
            scope,
            toolName: 'fallback.rule_engine',
            riskLevel: 'read_only',
            inputPayload: { message },
            resultSummary: 'AI 三级降级全部失败，未产生任何回复',
            modelName,
            status: 'failed',
          })
          return { errStatus: 502 as const, errMsg: 'AI 服务暂时不可用，请稍后重试' }
        }

        await logAiToolCall(pool, {
          conversationId: Number(convId),
          actorUserId: user.id,
          scope,
          toolName: provider === 'agentic-orchestrator'
            ? 'orchestrator.chat'
            : 'fallback.rule_engine',
          riskLevel: 'read_only',
          inputPayload: { message },
          resultSummary: replyText.slice(0, 500),
          modelName,
          status: 'success',
        })

        return {
          reply: replyText,
          conversationId: convId,
          provider,
          modelName,
        }
      })

      if ('errStatus' in result && result.errStatus !== undefined) {
        return sendError(reply, result.errStatus, result.errMsg)
      }
      return sendOk(reply, result)
    } catch (err) {
      // M14：不再伪造「感谢您的提问」假回复吞掉真实故障——数据库/服务异常时如实返回 5xx
      request.log.error({ err }, 'ai/chat POST failed')
      return sendError(reply, 500, 'AI 服务异常，请稍后重试')
    }
  })

  // ── POST /api/v1/ai/chat/stream ── AI 流式回复（SSE）
  app.post('/api/v1/ai/chat/stream', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const body = request.body as { message: string; conversationId?: string; thinkingEnabled?: boolean; planMode?: boolean; subagentEnabled?: boolean }
      const message = (body?.message || '').trim()
      if (!message) {
        return sendError(reply, 400, '消息内容不能为空')
      }

      const streamOutcome = await withRlsPool(request, async (pool) => {
        let convId = body.conversationId

        if (convId && convId !== 'default') {
          const ownership = await assertConversationOwnership(pool, convId, user)
          if (!ownership.ok) {
            return { errStatus: 403 as const, errMsg: '会话不可访问' }
          }
        }

        // P2-D7：建会话 → 写消息 → 更新时间戳三步合并为同一事务，
        // 避免中途失败遗留空会话或「有会话无消息」的脏数据
        const tx = await pool.connect()
        try {
          await tx.query('BEGIN')
          if (!convId || convId === 'default') {
            const title = message.slice(0, 50)
            const { rows: convRows } = await tx.query(
              `INSERT INTO ai_conversations (user_id, title, model_name, status)
               VALUES ($1, $2, $3, 'active') RETURNING id`,
              [user.id, title, 'agentic-bi-v4'],
            )
            convId = convRows[0]?.id?.toString()
            if (!convId) {
              await tx.query('ROLLBACK')
              return { errStatus: 500 as const, errMsg: '创建会话失败' }
            }
          }

          await tx.query(
            `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`,
            [convId, message],
          )
          await tx.query('UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1', [convId])
          await tx.query('COMMIT')
        } catch (err) {
          await tx.query('ROLLBACK').catch(() => undefined)
          throw err
        } finally {
          tx.release()
        }

        reply.raw.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })

        reply.raw.write(`data: ${JSON.stringify({ type: 'conversation', conversationId: convId })}\n\n`)

        let fullReply = ''
        let provider = 'agentic-orchestrator'

        try {
          reply.raw.write(`data: ${JSON.stringify({ type: 'tool_call', tool: 'planner: 构建受控分析计划' })}\n\n`)

          const analysisRes = await runAnalysis(
            {
              question: message,
              role: user.role,
              userId: user.id,
              tenantId: tenantIdOf(user),
              conversationId: Number(convId),
            },
            null,
            pool,
          )

          for (const step of analysisRes.steps) {
            if (step.role === 'executor') {
              reply.raw.write(`data: ${JSON.stringify({ type: 'tool_call', tool: `${step.toolName}: 语义层精确取数` })}\n\n`)
            }
          }

          fullReply = formatAnalysisToMarkdown(analysisRes)

          const chunks = fullReply.match(/[\s\S]{1,15}/g) || [fullReply]
          for (const chunk of chunks) {
            reply.raw.write(`data: ${JSON.stringify({ type: 'token', content: chunk })}\n\n`)
          }
        } catch (orchErr) {
          request.log.warn({ orchErr }, 'Agentic stream runAnalysis failed, fallback to rule engine')
          provider = 'fallback'
          fullReply = await generateDataDrivenReply(pool, message)
          const chunks = fullReply.match(/[\s\S]{1,20}/g) || [fullReply]
          for (const chunk of chunks) {
            reply.raw.write(`data: ${JSON.stringify({ type: 'token', content: chunk })}\n\n`)
          }
        }

        await pool.query(
          `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'assistant', $2)`,
          [convId, fullReply],
        )

        reply.raw.write(`data: ${JSON.stringify({ type: 'done', provider, conversationId: convId })}\n\n`)
        reply.raw.end()
        return { streamed: true as const }
      })

      if ('errStatus' in streamOutcome && streamOutcome.errStatus !== undefined) {
        return sendError(reply, streamOutcome.errStatus, streamOutcome.errMsg)
      }
    } catch (err) {
      request.log.warn({ err }, 'ai/chat/stream POST failed')
      if (reply.raw.headersSent) {
        reply.raw.write(`data: ${JSON.stringify({ type: 'error', message: '生成回复失败' })}\n\n`)
        reply.raw.end()
      } else {
        return sendError(reply, 500, '生成回复失败')
      }
    }
  })

  // ── GET /api/v1/ai/messages/:conversationId ── 获取对话消息（必须校验归属）
  app.get('/api/v1/ai/messages/:conversationId', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { conversationId } = request.params as { conversationId: string }

      const out = await withRlsContext(request, async (client) => {
        const ownership = await assertConversationOwnership(client, conversationId, user)
        if (!ownership.ok) {
          return { errStatus: 403 as const, errMsg: '会话不可访问' }
        }
        const { rows } = await client.query(
          `SELECT id, role, content, created_at FROM ai_messages
           WHERE conversation_id = $1 ORDER BY created_at`,
          [conversationId],
        )
        return { rows }
      })
      if ('errStatus' in out && out.errStatus !== undefined) {
        return sendError(reply, out.errStatus, out.errMsg)
      }
      return sendOk(reply, out.rows)
    } catch (err) {
      request.log.warn({ err }, 'ai/messages query failed')
      return sendOk(reply, [])
    }
  })

  // ── DELETE /api/v1/ai/sessions/:conversationId ── 删除会话（软删除，必须校验归属）
  app.delete('/api/v1/ai/sessions/:conversationId', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { conversationId } = request.params as { conversationId: string }

      const out = await withRlsContext(request, async (client) => {
        const ownership = await assertConversationOwnership(client, conversationId, user)
        if (!ownership.ok) {
          return { errStatus: 403 as const, errMsg: '会话不可访问' }
        }
        await client.query(
          `UPDATE ai_conversations SET status = 'deleted', updated_at = NOW() WHERE id = $1`,
          [conversationId],
        )
        return { ok: true }
      })
      if ('errStatus' in out && out.errStatus !== undefined) {
        return sendError(reply, out.errStatus, out.errMsg)
      }
      return sendOk(reply, { id: conversationId }, '会话已删除')
    } catch (err) {
      request.log.warn({ err }, 'DELETE ai/sessions/:id failed')
      return sendError(reply, 500, '删除会话失败')
    }
  })

  // ── GET /api/v1/ai/tool-logs ── AI 工具调用日志（管理员审计）
  app.get('/api/v1/ai/tool-logs', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const query = request.query as { conversationId?: string; limit?: string }
      const limit = Math.min(parseInt(query.limit || '50'), 200)

      const out = await withRlsContext(request, async (client) => {
        if (query.conversationId) {
          const ownership = await assertConversationOwnership(client, query.conversationId, user)
          if (!ownership.ok) {
            return { errStatus: 403 as const, errMsg: '会话不可访问' }
          }
          const { rows } = await client.query(
            `SELECT id, conversation_id, actor_user_id, scope_type, scope_id,
                    skill_code, tool_name, risk_level, approval_status,
                    duration_ms, status, error_code, model_name, created_at
             FROM ai_tool_logs
             WHERE conversation_id = $1
             ORDER BY created_at DESC
             LIMIT $2`,
            [query.conversationId, limit],
          )
          return { rows }
        }

        const { rows } = await client.query(
          `SELECT id, conversation_id, actor_user_id, scope_type, scope_id,
                  skill_code, tool_name, risk_level, approval_status,
                  duration_ms, status, error_code, model_name, created_at
           FROM ai_tool_logs
           WHERE actor_user_id = $1
           ORDER BY created_at DESC
           LIMIT $2`,
          [user.id, limit],
        )
        return { rows }
      })

      if ('errStatus' in out && out.errStatus !== undefined) {
        return sendError(reply, out.errStatus, out.errMsg)
      }
      return sendOk(reply, out.rows)
    } catch (err) {
      request.log.warn({ err }, 'ai/tool-logs query failed')
      return sendOk(reply, [])
    }
  })

  // ── GET /api/v1/ai/pending-approvals ── 待审批的写操作列表
  app.get('/api/v1/ai/pending-approvals', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `SELECT t.id AS tool_log_id, t.tool_name, t.risk_level,
                  t.input_payload, t.result_summary, t.created_at,
                  a.id AS approval_id, a.public_id, a.status AS approval_status,
                  a.expires_at, a.requested_risk
           FROM ai_tool_logs t
           JOIN ai_action_approvals a ON a.tool_log_id = t.id
           WHERE t.actor_user_id = $1 AND a.status = 'pending'
           ORDER BY t.created_at DESC
           LIMIT 50`,
          [user.id],
        ),
      )
      return sendOk(reply, rows)
    } catch {
      return sendOk(reply, [])
    }
  })

  // ── GET /api/v1/ai/approvals/:publicId ── 审批详情（含执行回执）
  app.get('/api/v1/ai/approvals/:publicId', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    const { publicId } = request.params as { publicId: string }
    try {
      const { getApprovalByPublicId } = await import('../ai/approvals.js')
      const approval = await withRlsPool(request, (pool) =>
        getApprovalByPublicId(pool, publicId, Number(tenantIdOf(user))),
      )
      if (!approval) return sendError(reply, 404, '审批不存在')
      if (approval.requested_by !== user.id && !['super_admin'].includes(user.role)) {
        return sendError(reply, 403, '无权查看该审批')
      }
      return sendOk(reply, approval)
    } catch (err) {
      request.log.warn({ err, publicId }, 'ai approval detail failed')
      return sendError(reply, 500, '查询审批失败')
    }
  })

  // ── POST /api/v1/ai/approve/:toolLogId ── 批准一个写操作
  app.post('/api/v1/ai/approve/:toolLogId', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { toolLogId } = request.params as { toolLogId: string }
      const logId = parseInt(toolLogId)

      const out = await withRlsPool(request, async (pool) => {
        const { rows } = await pool.query(
          `SELECT t.id, t.actor_user_id, t.tool_name, t.input_payload, t.risk_level,
                  a.id AS approval_id, a.public_id, a.status AS approval_status, a.expires_at,
                  a.payload_digest, a.tenant_id, a.requested_risk
           FROM ai_tool_logs t
           JOIN ai_action_approvals a ON a.tool_log_id = t.id
           WHERE t.id = $1
             AND (t.actor_user_id = $2 OR $3 IN ('super_admin', 'ops_director'))`,
          [logId, user.id, user.role],
        )

        const action = resolveApprovalAction(rows[0])
        if (action.kind === 'not_found') {
          return { errStatus: 404 as const, errMsg: '审批请求不存在' }
        }

        const approval = rows[0]
        if (action.kind === 'not_pending') {
          return { errStatus: 400 as const, errMsg: `审批状态为 ${action.status}，无法重复操作` }
        }

        // ── 批准前重校验（fail-closed）──
        const { getTool } = await import('../ai/tool-registry.js')
        const {
          claimApproval,
          finalizeApproval,
          buildReceipt,
        } = await import('../ai/approvals.js')

        const tenantId = Number(tenantIdOf(user))
        if (Number(approval.tenant_id ?? 0) !== tenantId) {
          return { errStatus: 403 as const, errMsg: '审批不属于当前租户' }
        }
        // 职责分离：非管理员不得审批自己发起的写操作
        if (approval.actor_user_id === user.id && !['super_admin'].includes(user.role)) {
          return { errStatus: 403 as const, errMsg: '申请人不能审批自己的写操作，请交由上级审批' }
        }
        // 权限重校验：工具仍存在、未被禁用、当前角色仍有权限
        const tool = getTool(approval.tool_name)
        if (!tool || tool.riskLevel === 'forbidden') {
          return { errStatus: 403 as const, errMsg: `工具 ${approval.tool_name} 不可执行` }
        }
        if (tool.riskLevel === 'admin_only' && user.role !== 'super_admin') {
          return { errStatus: 403 as const, errMsg: `工具 ${approval.tool_name} 需要管理员权限` }
        }

        // 原子认领：同时校验状态 / 过期 / 租户 / payload 摘要，并防重放
        const claim = await claimApproval(pool, {
          toolLogId: logId,
          approverId: user.id,
          tenantId,
          payload: approval.input_payload,
        })
        if (!claim.ok) {
          switch (claim.reason) {
            case 'not_found':
              return { errStatus: 404 as const, errMsg: '审批请求不存在' }
            case 'not_pending':
              return { errStatus: 400 as const, errMsg: `审批状态为 ${claim.status || 'unknown'}，无法重复操作` }
            case 'expired':
              return { errStatus: 400 as const, errMsg: '审批已过期' }
            case 'tenant_mismatch':
              return { errStatus: 403 as const, errMsg: '审批不属于当前租户' }
            case 'digest_mismatch':
              return { errStatus: 409 as const, errMsg: '审批内容已变更，请重新发起' }
            default:
              return { errStatus: 400 as const, errMsg: '审批不可执行' }
          }
        }

        const { executeTool } = await import('../ai/tool-registry.js')
        const startedAt = Date.now()
        const result = await executeTool(approval.tool_name, approval.input_payload, {
          userId: user.id,
          role: user.role,
          scope: {
            userId: user.id,
            username: user.username,
            role: user.role,
            scopeType: 'user' as const,
            scopeId: `user:${user.id}`,
            roomScope: [],
          },
          pool,
          tenantId,
        }, { approved: true, toolLogId: logId, tenantId })

        if (!result.ok) {
          const receipt = buildReceipt({
            approvalPublicId: claim.approval.public_id,
            toolName: approval.tool_name,
            toolLogId: logId,
            ok: false,
            executedBy: user.id,
            payloadDigest: claim.approval.payload_digest || '',
            startedAt,
            error: result.error || '未知错误',
          })
          await finalizeApproval(pool, claim.approval.id, {
            status: 'failed',
            receipt,
            reason: result.error || '执行失败',
            executedBy: user.id,
          })
          await pool.query(
            `UPDATE ai_tool_logs SET approval_status = 'failed', status = 'failed' WHERE id = $1`,
            [logId],
          )
          return {
            errStatus: 500 as const,
            errMsg: `写操作执行失败：${result.error || '未知错误'}`,
          }
        }

        const receipt = buildReceipt({
          approvalPublicId: claim.approval.public_id,
          toolName: approval.tool_name,
          toolLogId: logId,
          ok: true,
          executedBy: user.id,
          payloadDigest: claim.approval.payload_digest || '',
          startedAt,
          result: result.result,
        })
        await finalizeApproval(pool, claim.approval.id, {
          status: 'executed',
          receipt,
          executedBy: user.id,
        })

        return {
          toolLogId: logId,
          approvalId: claim.approval.public_id,
          toolName: approval.tool_name,
          result,
          receipt,
        }
      })

      if ('errStatus' in out && out.errStatus !== undefined) {
        return sendError(reply, out.errStatus, out.errMsg)
      }
      return sendOk(reply, out)
    } catch (err) {
      request.log.warn({ err }, 'POST ai/approve failed')
      return sendError(reply, 500, '审批执行失败')
    }
  })

  // ── POST /api/v1/ai/reject/:toolLogId ── 拒绝一个写操作
  app.post('/api/v1/ai/reject/:toolLogId', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { toolLogId } = request.params as { toolLogId: string }
      const logId = parseInt(toolLogId)

      const out = await withRlsContext(request, async (client) => {
        const { rows } = await client.query(
          `SELECT t.actor_user_id, a.id AS approval_id, a.status AS approval_status
           FROM ai_tool_logs t
           JOIN ai_action_approvals a ON a.tool_log_id = t.id
           WHERE t.id = $1 AND t.actor_user_id = $2`,
          [logId, user.id],
        )

        const action = resolveRejectAction(rows[0])
        if (action.kind === 'not_found') {
          return { errStatus: 404 as const, errMsg: '审批请求不存在' }
        }

        if (action.kind === 'not_pending') {
          return { errStatus: 400 as const, errMsg: `审批状态为 ${action.status}，无法操作` }
        }

        const { rejectApproval } = await import('../ai/approvals.js')
        const rejected = await rejectApproval(client, {
          approvalId: rows[0].approval_id,
          rejectedBy: user.id,
          reason: '申请人主动拒绝',
        })
        if (!rejected) {
          return { errStatus: 400 as const, errMsg: '审批状态已变更，无法操作' }
        }
        await client.query(
          `UPDATE ai_tool_logs SET approval_status = 'rejected', status = 'rejected' WHERE id = $1`,
          [logId],
        )
        return { toolLogId: logId, status: 'rejected' }
      })

      if ('errStatus' in out && out.errStatus !== undefined) {
        return sendError(reply, out.errStatus, out.errMsg)
      }
      return sendOk(reply, out)
    } catch (err) {
      request.log.warn({ err }, 'POST ai/reject failed')
      return sendError(reply, 500, '拒绝操作失败')
    }
  })

  // ── GET /api/v1/ai/context-bindings ── 查看当前用户的外部服务绑定
  app.get('/api/v1/ai/context-bindings', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `SELECT id, scope_type, scope_id,
                  openviking_account, openviking_user,
                  knowledge_role_workspace, knowledge_public_workspace,
                  visibility, created_at, updated_at
           FROM ai_context_bindings
           WHERE user_id = $1
           ORDER BY created_at ASC`,
          [user.id],
        ),
      )
      return sendOk(reply, rows)
    } catch (err) {
      request.log.warn({ err }, 'GET ai/context-bindings failed')
      return sendOk(reply, [])
    }
  })

  // ── POST /api/v1/ai/context-bindings ── 创建或更新外部服务绑定
  app.post('/api/v1/ai/context-bindings', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const body = request.body as {
        scopeType?: string
        scopeId?: string
        openvikingAccount?: string
        openvikingUser?: string
        knowledgeRoleWorkspace?: string
        knowledgePublicWorkspace?: string
        visibility?: string
      }

      const scopeType = body.scopeType || 'user'
      const scopeId = body.scopeId || `user:${user.id}`
      const openvikingAccount = body.openvikingAccount || 'leyova'
      const openvikingUser = body.openvikingUser || `leyova_${user.id}`
      const knowledgeRoleWorkspace = body.knowledgeRoleWorkspace || null
      const knowledgePublicWorkspace = body.knowledgePublicWorkspace || null
      const visibility = body.visibility || 'private'

      if ((scopeType !== 'user' || visibility !== 'private') && user.role !== 'super_admin') {
        return sendError(reply, 403, '仅管理员可创建角色/全局范围的 AI 上下文绑定')
      }

      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `INSERT INTO ai_context_bindings
             (user_id, scope_type, scope_id,
              openviking_account, openviking_user,
              knowledge_role_workspace, knowledge_public_workspace, visibility)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id, scope_type, scope_id) DO UPDATE SET
             openviking_account = EXCLUDED.openviking_account,
             openviking_user = EXCLUDED.openviking_user,
             knowledge_role_workspace = EXCLUDED.knowledge_role_workspace,
             knowledge_public_workspace = EXCLUDED.knowledge_public_workspace,
             visibility = EXCLUDED.visibility,
             updated_at = NOW()
           RETURNING *`,
          [user.id, scopeType, scopeId, openvikingAccount, openvikingUser,
            knowledgeRoleWorkspace, knowledgePublicWorkspace, visibility],
        ),
      )

      return sendOk(reply, rows[0], '绑定已保存')
    } catch (err) {
      request.log.warn({ err }, 'POST ai/context-bindings failed')
      return sendError(reply, 500, '保存绑定失败')
    }
  })

  // ── DELETE /api/v1/ai/context-bindings/:id ── 删除绑定
  app.delete('/api/v1/ai/context-bindings/:id', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    try {
      const { id } = request.params as { id: string }

      const { rowCount } = await withRlsContext(request, (client) =>
        client.query(
          `DELETE FROM ai_context_bindings WHERE id = $1 AND user_id = $2`,
          [id, user.id],
        ),
      )

      if (rowCount === 0) {
        return sendError(reply, 404, '绑定记录不存在或无权删除')
      }

      return sendOk(reply, { id }, '绑定已删除')
    } catch (err) {
      request.log.warn({ err }, 'DELETE ai/context-bindings failed')
      return sendError(reply, 500, '删除绑定失败')
    }
  })
}

// 注：会话归属校验 assertConversationOwnership 已迁移至 src/lib/ai-access.ts

// ── 记录 AI 工具调用审计日志 ──
async function logAiToolCall(
  pool: DbExecutor,
  params: {
    conversationId: number
    actorUserId: number
    scope: AiScopeContext
    toolName: string
    riskLevel: 'read_only' | 'write_with_approval' | 'admin_only' | 'forbidden'
    inputPayload: Record<string, unknown>
    resultSummary: string
    modelName: string
    status: 'success' | 'failed' | 'rejected' | 'timeout'
  }
): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO ai_tool_logs
         (conversation_id, actor_user_id, scope_type, scope_id,
          tool_name, risk_level, input_payload, result_summary,
          approval_status, status, model_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'auto', $9, $10)`,
      [
        params.conversationId,
        params.actorUserId,
        params.scope.scopeType,
        params.scope.scopeId,
        params.toolName,
        params.riskLevel,
        JSON.stringify(params.inputPayload),
        params.resultSummary,
        params.status,
        params.modelName,
      ]
    )
  } catch {
    // 表不存在时静默跳过（兼容未执行迁移的环境）
  }
}

// ── 数据驱动回复（只读 fallback，OpenClaw 不可用时使用） ──
async function generateDataDrivenReply(pool: DbExecutor, message: string): Promise<string> {
  const msg = message.toLowerCase()

  if (msg.includes('主播') || msg.includes('排行') || msg.includes('主播排名')) {
    const { rows } = await pool.query(
      `SELECT a.name,
              COALESCE(SUM(ls.gmv), 0) AS total_gmv,
              COALESCE(SUM(ls.orders), 0) AS total_orders,
              COALESCE(AVG(ls.uv_value), 0) AS avg_uv,
              COALESCE(AVG(ls.interaction_rate), 0) AS avg_interaction
       FROM anchors a
       JOIN live_sessions ls ON ls.anchor_id = a.id AND ls.status = 'completed'
       WHERE a.status = 1
       GROUP BY a.id, a.name
       ORDER BY total_gmv DESC`
    )
    if (rows.length === 0) {
      return '当前暂无主播数据。请确认是否已导入主播分析数据。'
    }
    let reply = '**🎤 主播业绩排行**\n\n'
    rows.forEach((r: any, i: number) => {
      reply += `${i + 1}. **${r.name}** — GMV ¥${(r.total_gmv / 10000).toFixed(1)}万 | 订单 ${r.total_orders} | UV ${parseFloat(r.avg_uv).toFixed(2)} | 互动 ${parseFloat(r.avg_interaction).toFixed(1)}%\n`
    })
    reply += '\n> 数据来源：live_sessions（全部已完成场次）'
    return reply
  }

  if (msg.includes('渠道') || msg.includes('投放') || msg.includes('feed') || msg.includes('短视频')) {
    const { rows } = await pool.query(
      `SELECT sc.channel,
              COALESCE(SUM(sc.gmv), 0) AS total_gmv,
              COALESCE(SUM(sc.orders), 0) AS total_orders,
              COALESCE(SUM(sc.views), 0) AS total_views,
              COALESCE(SUM(sc.ad_spend), 0) AS total_spend,
              COALESCE(SUM(sc.gmv) / NULLIF(SUM(sc.ad_spend), 0), 0) AS roi
       FROM session_channel_metrics sc
       GROUP BY sc.channel
       ORDER BY total_gmv DESC`
    )
    if (rows.length === 0) {
      return '当前暂无渠道数据。请确认是否已导入渠道分析数据。'
    }
    let reply = '**📡 渠道表现总览**\n\n'
    rows.forEach((r: any) => {
      const spendInfo = r.total_spend > 0 ? ` | 投放 ¥${(r.total_spend / 10000).toFixed(1)}万 | ROI ${parseFloat(r.roi).toFixed(2)}` : ''
      reply += `- **${r.channel}** — GMV ¥${(r.total_gmv / 10000).toFixed(1)}万 | 订单 ${r.total_orders} | 观看 ${r.total_views.toLocaleString()}${spendInfo}\n`
    })
    reply += '\n> 数据来源：session_channel_metrics（全部数据）'
    return reply
  }

  if (msg.includes('互动') || msg.includes('留存') || msg.includes('uv')) {
    const { rows } = await pool.query(
      `SELECT a.name,
              COALESCE(AVG(ls.interaction_rate), 0) AS avg_interaction,
              COALESCE(AVG(ls.retention_rate), 0) AS avg_retention,
              COALESCE(AVG(ls.uv_value), 0) AS avg_uv,
              COALESCE(AVG(ls.gpm), 0) AS avg_gpm
       FROM anchors a
       JOIN live_sessions ls ON ls.anchor_id = a.id AND ls.status = 'completed'
       GROUP BY a.id, a.name
       ORDER BY avg_interaction DESC`
    )
    let reply = '**📈 互动与留存数据**\n\n'
    reply += `| 主播 | 互动率 | 留存率 | UV价值 | GPM |\n`
    reply += `|------|--------|--------|--------|------|\n`
    rows.forEach((r: any) => {
      reply += `| ${r.name} | ${parseFloat(r.avg_interaction).toFixed(1)}% | ${parseFloat(r.avg_retention).toFixed(1)}% | ${parseFloat(r.avg_uv).toFixed(2)} | ¥${parseFloat(r.avg_gpm).toFixed(0)} |\n`
    })
    return reply
  }

  if (msg.includes('gmv') || msg.includes('销售') || msg.includes('业绩') || msg.includes('营收')) {
    const { rows } = await pool.query(
      `SELECT COALESCE(SUM(gmv), 0) AS total_gmv,
              COALESCE(SUM(orders), 0) AS total_orders,
              COALESCE(COUNT(*), 0) AS sessions
       FROM live_sessions WHERE status = 'completed'`
    )
    const r = rows[0]
    return `**📊 整体业绩数据**\n\n` +
      `- 总 GMV：**¥${(r.total_gmv / 10000).toFixed(1)}万**\n` +
      `- 总订单：**${r.total_orders} 单**\n` +
      `- 直播场次：**${r.sessions} 场**\n\n` +
      `> 数据来源：live_sessions 表（所有已完成场次）`
  }

  if (msg.includes('你好') || msg.includes('嗨') || msg.includes('hello') || msg.includes('hi')) {
    return `你好！👋 我是 **leyova AI 助手**，可以帮你查询以下实时数据：\n\n` +
      `- **📊 GMV/业绩** — 查询整体销售数据和订单量\n` +
      `- **🎤 主播排行** — 查看主播业绩排名和关键指标\n` +
      `- **📡 渠道分析** — 了解各渠道投放效果和 ROI\n` +
      `- **📈 互动留存** — 查看互动率、留存率、UV价值\n` +
      `- **⚠️ 异常检测** — 了解当前未处理的预警事件\n` +
      `- **📋 日报简报** — 生成今日数据日报\n\n` +
      `请问你想查询什么？`
  }

  if (msg.includes('帮助') || msg.includes('功能') || msg.includes('能力')) {
    return `**🔍 可用分析能力**\n\n` +
      `1. **业绩查询** — 输入"GMV"、"业绩"、"销售" → 查看整体数据\n` +
      `2. **主播排行** — 输入"主播"、"排行"、"表现" → 查看主播排名\n` +
      `3. **渠道分析** — 输入"渠道"、"投放"、"feed" → 查看渠道效果\n` +
      `4. **互动数据** — 输入"互动"、"留存"、"UV" → 查看互动指标\n` +
      `5. **日报简报** — 输入"日报"、"简报" → 生成今日数据日报\n` +
      `6. **异常预警** — 输入"异常"、"预警"、"告警" → 查看待处理事件\n\n` +
      `> 所有数据均来自数据库实时查询，确保分析结果的准确性。`
  }

  if (msg.includes('异常') || msg.includes('预警') || msg.includes('告警')) {
    const { rows } = await pool.query(
      `SELECT severity, title, description, event_time
       FROM alert_events WHERE status = 'pending'
       ORDER BY event_time DESC LIMIT 5`
    )
    if (rows.length === 0) {
      return '✅ 当前没有待处理的预警事件，系统运行正常。'
    }
    let reply = `**⚠️ 待处理预警（${rows.length} 条）**\n\n`
    rows.forEach((r: any) => {
      const icon = r.severity === 'critical' ? '🔴' : r.severity === 'warning' ? '🟡' : '🔵'
      reply += `${icon} **${r.title}**\n  ${(r.description || '').slice(0, 100)}\n`
    })
    reply += '\n> 前往"异常中心"可查看更多详情和处理。'
    return reply
  }

  if (msg.includes('日报') || msg.includes('简报') || msg.includes('summary')) {
    // P2-D6 范围外批次：与 overview/daily-report 读取口径对齐（cron 日报 key 为上海日历日）
    const today = shanghaiDate(0)
    // 优先返回后台 cron（每日 01:15）生成的「leyova 经营日报」
    const { rows: stored } = await pool.query(
      `SELECT m.content FROM ai_conversations c
       JOIN ai_messages m ON m.conversation_id = c.id
       WHERE c.title = $1 AND m.role = 'assistant'
       ORDER BY m.created_at DESC LIMIT 1`,
      [`daily-${today}`]
    )
    if (stored[0]?.content) {
      return stored[0].content
    }
    // 尚未生成时回退到实时简版，保证用户能看到数据
    const { rows } = await pool.query(
      `SELECT
         COALESCE(SUM(gmv), 0) AS total_gmv,
         COALESCE(SUM(orders), 0) AS total_orders,
         COALESCE(SUM(views), 0) AS total_views,
         COALESCE(AVG(uv_value), 0) AS avg_uv_value,
         COALESCE(AVG(interaction_rate), 0) AS avg_interaction_rate,
         COALESCE(AVG(retention_rate), 0) AS avg_retention_rate,
         COUNT(*) AS session_count
       FROM live_sessions WHERE date = CURRENT_DATE AND status = 'completed'`
    )
    const r = rows[0]
    return `# 📊 leyova 数据日报\n\n` +
      `## 今日概览\n` +
      `- 直播场次：${r.session_count} 场\n` +
      `- 总 GMV：¥${(r.total_gmv / 10000).toFixed(1)}万\n` +
      `- 总订单：${r.total_orders} 单\n` +
      `- 总观看：${r.total_views.toLocaleString()}\n` +
      `- 平均 UV 价值：${parseFloat(r.avg_uv_value).toFixed(2)}\n` +
      `- 平均互动率：${parseFloat(r.avg_interaction_rate).toFixed(1)}%\n` +
      `- 平均留存率：${parseFloat(r.avg_retention_rate).toFixed(1)}%\n\n` +
      `> 📅 ${shanghaiDate(0)} | 数据来自实时查询`
  }

  // 默认回复
  const { rows: summary } = await pool.query(
    `SELECT COUNT(*)::int AS total_sessions,
            COALESCE(SUM(gmv), 0) AS total_gmv
     FROM live_sessions WHERE status = 'completed'`
  )
  return `已收到您的消息：**"${message}"**\n\n` +
    `当前系统共有 **${summary[0].total_sessions} 场** 已完成直播，累计 GMV **¥${(summary[0].total_gmv / 10000).toFixed(1)}万**。\n\n` +
    `您可以向我询问以下内容：\n` +
    `- **GMV/业绩** — 查询整体销售数据\n` +
    `- **主播排行** — 各主播业绩排名\n` +
    `- **渠道分析** — 各渠道投放效果\n` +
    `- **互动留存** — 互动率、留存率、UV价值\n` +
    `- **异常预警** — 待处理的异常事件\n` +
    `- **日报简报** — 今日数据日报`
}
