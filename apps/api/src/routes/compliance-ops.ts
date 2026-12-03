/**
 * routes/compliance-ops.ts — 合规巡检健康与类目订阅（P1 页面）
 */

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth, requireRole, type AuthUser } from '../lib/guard.js'
import { requireTenantId } from '../lib/tenant-context.js'
import { writeAuditLog } from '../lib/audit.js'
import {
  deleteSubscription,
  listScanRuns,
  listSubscriptions,
  setSubscriptionEnabled,
  upsertSubscription,
} from '../services/compliance-ops.js'

const WRITE_ROLES = ['super_admin', 'ops_director', 'ops_staff']

const subscriptionSchema = z.object({
  scopeType: z.enum(['role', 'user', 'shop']),
  scopeKey: z.string().trim().min(1).max(80),
  categoryCode: z.string().trim().max(60).optional(),
  isEnabled: z.boolean().optional(),
})

export async function complianceOpsRoutes(app: FastifyInstance) {
  app.get('/api/v1/compliance/scan-runs', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = (request as any).user as AuthUser
    const query = (request.query || {}) as { limit?: string }
    try {
      const tenantId = requireTenantId(user.tenantId, 'compliance.scan-runs')
      const limit = query.limit ? Number(query.limit) : 50
      const data = await withRlsContext(request, (client) =>
        listScanRuns(client, tenantId, Number.isFinite(limit) ? limit : 50),
      )
      return sendOk(reply, data)
    } catch (err: any) {
      request.log.warn({ err }, 'list scan runs failed')
      return sendError(reply, 500, err?.message || '获取巡检记录失败')
    }
  })

  app.get('/api/v1/compliance/subscriptions', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = (request as any).user as AuthUser
    try {
      const tenantId = requireTenantId(user.tenantId, 'compliance.subscriptions')
      const items = await withRlsContext(request, (client) => listSubscriptions(client, tenantId))
      return sendOk(reply, { items })
    } catch (err: any) {
      request.log.warn({ err }, 'list subscriptions failed')
      return sendError(reply, 500, err?.message || '获取类目订阅失败')
    }
  })

  app.post(
    '/api/v1/compliance/subscriptions',
    { preHandler: [requireRole(WRITE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const parsed = subscriptionSchema.safeParse(request.body || {})
      if (!parsed.success) return sendError(reply, 400, parsed.error.issues[0]?.message || '参数不合法')
      try {
        const tenantId = requireTenantId(user.tenantId, 'compliance.subscriptions.upsert')
        const item = await withRlsContext(request, async (client) => {
          const saved = await upsertSubscription(client, tenantId, parsed.data)
          await writeAuditLog(client, {
            request,
            action: 'compliance.subscription.upsert',
            resourceType: 'compliance_subscription',
            resourceId: String(saved.id),
            afterData: saved as unknown as Record<string, unknown>,
          })
          return saved
        })
        return sendOk(reply, item)
      } catch (err: any) {
        request.log.warn({ err }, 'upsert subscription failed')
        return sendError(reply, 500, err?.message || '保存类目订阅失败')
      }
    },
  )

  app.patch(
    '/api/v1/compliance/subscriptions/:id',
    { preHandler: [requireRole(WRITE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const { id } = request.params as { id: string }
      const parsed = z.object({ isEnabled: z.boolean() }).safeParse(request.body || {})
      if (!parsed.success) return sendError(reply, 400, 'isEnabled 必须为布尔值')
      const subId = Number(id)
      if (!Number.isInteger(subId) || subId <= 0) return sendError(reply, 400, '订阅 ID 不合法')
      try {
        const tenantId = requireTenantId(user.tenantId, 'compliance.subscriptions.patch')
        const item = await withRlsContext(request, (client) =>
          setSubscriptionEnabled(client, tenantId, subId, parsed.data.isEnabled),
        )
        if (!item) return sendError(reply, 404, '订阅不存在')
        return sendOk(reply, item)
      } catch (err: any) {
        request.log.warn({ err }, 'toggle subscription failed')
        return sendError(reply, 500, err?.message || '更新订阅失败')
      }
    },
  )

  app.delete(
    '/api/v1/compliance/subscriptions/:id',
    { preHandler: [requireRole(WRITE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const { id } = request.params as { id: string }
      const subId = Number(id)
      if (!Number.isInteger(subId) || subId <= 0) return sendError(reply, 400, '订阅 ID 不合法')
      try {
        const tenantId = requireTenantId(user.tenantId, 'compliance.subscriptions.delete')
        const removed = await withRlsContext(request, async (client) => {
          const ok = await deleteSubscription(client, tenantId, subId)
          if (ok) {
            await writeAuditLog(client, {
              request,
              action: 'compliance.subscription.delete',
              resourceType: 'compliance_subscription',
              resourceId: String(subId),
            })
          }
          return ok
        })
        if (!removed) return sendError(reply, 404, '订阅不存在')
        return sendOk(reply, { id: subId, deleted: true })
      } catch (err: any) {
        request.log.warn({ err }, 'delete subscription failed')
        return sendError(reply, 500, err?.message || '删除订阅失败')
      }
    },
  )
}
