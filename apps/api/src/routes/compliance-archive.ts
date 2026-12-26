/**
 * routes/compliance-archive.ts — 合规 3 年归档管理（Wave 3）
 */

import type { FastifyInstance } from 'fastify'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth, requireRole, type AuthUser } from '../lib/guard.js'
import { requireTenantId } from '../lib/tenant-context.js'
import { writeAuditLog } from '../lib/audit.js'
import {
  archiveExpiredRules,
  archiveStats,
  purgeBeyondRetention,
} from '../services/compliance-archive.js'

const ARCHIVE_ROLES = ['super_admin', 'ops_director', 'ops_staff']

export async function complianceArchiveRoutes(app: FastifyInstance) {
  app.get('/api/v1/compliance/archive/stats', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = (request as any).user as AuthUser
    try {
      const tenantId = requireTenantId(user.tenantId, 'compliance.archive.stats')
      const stats = await withRlsContext(request, (client) => archiveStats(client, tenantId))
      return sendOk(reply, stats)
    } catch (err: any) {
      request.log.warn({ err }, 'compliance archive stats failed')
      return sendError(reply, 500, err?.message || '获取归档统计失败')
    }
  })

  app.post(
    '/api/v1/compliance/archive/sweep',
    { preHandler: [requireRole(ARCHIVE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const body = (request.body || {}) as { limit?: number }
      try {
        const tenantId = requireTenantId(user.tenantId, 'compliance.archive.sweep')
        const result = await withRlsContext(request, async (client) => {
          const res = await archiveExpiredRules(client, tenantId, {
            limit: body.limit,
            operatedBy: user.id,
          })
          await writeAuditLog(client, {
            request,
            action: 'compliance.archive.sweep',
            resourceType: 'compliance_rule_snapshot',
            afterData: { archived: res.archived },
          })
          return res
        })
        return sendOk(reply, result)
      } catch (err: any) {
        request.log.warn({ err }, 'compliance archive sweep failed')
        return sendError(reply, 500, err?.message || '归档执行失败')
      }
    },
  )

  app.post(
    '/api/v1/compliance/archive/purge',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const body = (request.body || {}) as { confirm?: boolean; limit?: number }
      try {
        const tenantId = requireTenantId(user.tenantId, 'compliance.archive.purge')
        const result = await withRlsContext(request, async (client) => {
          const res = await purgeBeyondRetention(client, tenantId, {
            dryRun: body.confirm !== true,
            limit: body.limit,
            operatedBy: user.id,
          })
          if (!res.dryRun) {
            await writeAuditLog(client, {
              request,
              action: 'compliance.archive.purge',
              resourceType: 'compliance_rule_snapshot',
              afterData: { purged: res.purged, candidates: res.candidates.map((c) => c.id) },
            })
          }
          return res
        })
        return sendOk(reply, result)
      } catch (err: any) {
        request.log.warn({ err }, 'compliance archive purge failed')
        return sendError(reply, 500, err?.message || '归档清理失败')
      }
    },
  )
}
