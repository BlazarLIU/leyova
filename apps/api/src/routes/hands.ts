/**
 * routes/hands.ts — Hands 定时自驱 Agent 的查询、手动触发与 Webhook 配置
 *
 *   GET  /api/v1/ai/hands/runs              最近运行记录
 *   POST /api/v1/ai/hands/:kind/run         手动触发（超管）
 *   GET  /api/v1/ai/hands/config            推送配置（超管）
 *   PUT  /api/v1/ai/hands/config            upsert 推送配置（超管）
 */

import type { FastifyInstance } from 'fastify'
import { tenantIdOf } from '../lib/tenant-context.js'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/guard.js'
import { HAND_LABELS, listHandRuns, runHand, validateSafeWebhookUrl, type HandKind } from '../ai/hands.js'

const HAND_KINDS: HandKind[] = ['pre_live_brief', 'stream_anomaly_attribution', 'compliance_digest']

function normalizeKind(value: string): HandKind | null {
  return HAND_KINDS.includes(value as HandKind) ? (value as HandKind) : null
}

export async function handsRoutes(app: FastifyInstance) {
  app.get('/api/v1/ai/hands/runs', async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    const query = request.query as { limit?: string }
    try {
      const items = await withRlsContext(request, (client) =>
        listHandRuns(client, {
          tenantId: tenantIdOf(user),
          limit: Number(query.limit || 30) || 30,
        })
      )
      return sendOk(reply, { items, total: items.length, kinds: HAND_LABELS })
    } catch (err) {
      request.log.warn({ err }, 'hands runs list failed')
      return sendError(reply, 500, '查询 Hands 运行记录失败')
    }
  })

  app.post(
    '/api/v1/ai/hands/:kind/run',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const { kind: rawKind } = request.params as { kind: string }
      const kind = normalizeKind(rawKind)
      if (!kind) return sendError(reply, 400, '未知的 Hand 类型')

      const body = (request.body || {}) as { push?: boolean; force?: boolean }
      try {
        const result = await withRlsContext(request, (client) =>
          runHand(kind, {
            tenantId: tenantIdOf(user),
            db: client,
            push: Boolean(body.push),
            force: Boolean(body.force),
          })
        )
        return sendOk(reply, result)
      } catch (err) {
        request.log.warn({ err, kind }, 'hand run failed')
        return sendError(reply, 500, (err as Error)?.message || 'Hand 执行失败')
      }
    }
  )

  app.get(
    '/api/v1/ai/hands/config',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      try {
        const rows = await withRlsContext(request, async (client) => {
          const res = await client.query(
            `SELECT hand_key, webhook_url, webhook_type, is_enabled, updated_at
               FROM public.ai_hand_config
              WHERE tenant_id = $1
              ORDER BY hand_key ASC`,
            [tenantIdOf(user)]
          )
          return res.rows
        })
        return sendOk(reply, { items: rows, kinds: HAND_LABELS })
      } catch (err) {
        request.log.warn({ err }, 'hands config list failed')
        return sendError(reply, 500, '查询 Hands 推送配置失败')
      }
    }
  )

  app.put(
    '/api/v1/ai/hands/config',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const body = (request.body || {}) as {
        handKey?: string
        webhookUrl?: string
        webhookType?: string
        isEnabled?: boolean
      }
      const handKey = body.handKey === '*' || !body.handKey ? '*' : normalizeKind(String(body.handKey))
      if (!handKey) return sendError(reply, 400, '未知的 Hand 类型')
      const webhookCheck = await validateSafeWebhookUrl(String(body.webhookUrl || ''))
      if (!webhookCheck.ok) return sendError(reply, 400, webhookCheck.reason)
      const webhookUrl = webhookCheck.url
      const webhookType = ['feishu', 'dingtalk', 'generic'].includes(String(body.webhookType))
        ? String(body.webhookType)
        : 'feishu'

      try {
        const saved = await withRlsContext(request, async (client) => {
          const res = await client.query(
            `INSERT INTO public.ai_hand_config
               (tenant_id, hand_key, webhook_url, webhook_type, is_enabled)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (tenant_id, hand_key) DO UPDATE SET
               webhook_url = EXCLUDED.webhook_url,
               webhook_type = EXCLUDED.webhook_type,
               is_enabled = EXCLUDED.is_enabled,
               updated_at = now()
             RETURNING hand_key, webhook_url, webhook_type, is_enabled, updated_at`,
            [tenantIdOf(user), handKey, webhookUrl, webhookType, body.isEnabled !== false]
          )
          return res.rows[0]
        })
        return sendOk(reply, saved)
      } catch (err) {
        request.log.warn({ err }, 'hands config save failed')
        return sendError(reply, 500, '保存 Hands 推送配置失败')
      }
    }
  )
}
