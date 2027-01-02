/**
 * routes/ai-services.ts — 外部 AI 引擎（OpenViking 记忆 / WeKnora 知识库）检测、一键部署与自动接线
 */

import type { FastifyInstance } from 'fastify'
import { sendError, sendOk } from '../lib/http.js'
import { requireRole } from '../lib/guard.js'
import { withRlsContext } from '../lib/db.js'
import { invalidateKbConfigCache } from '../lib/kb-client.js'
import {
  autoWireExternalAiServices,
  DEPLOY_TARGETS,
  inspectExternalAiServices,
  startAiServiceDeploy,
  type DeployTarget,
} from '../services/ai-services-manager.js'

export async function aiServicesRoutes(app: FastifyInstance) {
  app.get(
    '/api/v1/system/ai-services/status',
    { preHandler: [requireRole(['super_admin'])] },
    async (_request, reply) => {
      try {
        const status = await inspectExternalAiServices()
        return sendOk(reply, status)
      } catch (err) {
        return sendError(reply, 500, (err as Error)?.message || '检测外部 AI 服务失败')
      }
    },
  )

  app.post(
    '/api/v1/system/ai-services/deploy',
    { preHandler: [requireRole(['super_admin'])] },
    async (request, reply) => {
      const body = (request.body || {}) as { target?: string; bindWeKnora?: boolean; baseUrl?: string }
      const target = body.target as DeployTarget | undefined
      if (!target || !DEPLOY_TARGETS.includes(target)) {
        return sendError(reply, 400, `部署目标仅支持 ${DEPLOY_TARGETS.join(' / ')}`)
      }

      const res = startAiServiceDeploy(target)
      if (!res.accepted) {
        const code = res.message.includes('正在运行') ? 409 : 400
        return sendError(reply, code, res.message)
      }

      // 可选：同步把 WeKnora 接入地址预写进 ai_config
      if (body.bindWeKnora && (target === 'all' || target.startsWith('weknora'))) {
        const targetUrl = (body.baseUrl || 'http://127.0.0.1:18080').replace(/\/+$/, '')
        await withRlsContext(request, async (client) => {
          await client.query(
            `INSERT INTO ai_config (config_key, config_value)
             VALUES ('kb.provider', 'weknora'), ('kb.baseUrl', $1)
             ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = now()`,
            [targetUrl],
          )
        }).catch(() => undefined)
        invalidateKbConfigCache()
      }

      return sendOk(reply, res)
    },
  )

  app.post(
    '/api/v1/system/ai-services/auto-wire',
    { preHandler: [requireRole(['super_admin'])] },
    async (_request, reply) => {
      try {
        const wired = await autoWireExternalAiServices()
        return sendOk(reply, wired)
      } catch (err) {
        return sendError(reply, 500, (err as Error)?.message || '自动接入外部 AI 服务失败')
      }
    },
  )
}
