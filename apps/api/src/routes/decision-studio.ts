/**
 * routes/decision-studio.ts — Decision Studio 三步工作台 API（Wave 2）
 *
 *   1. GET  /api/v1/decision-studio/context   目标与约束（真实场次/目标证据）
 *   2. POST /api/v1/decision-studio/generate  五类生成器产方案 + DecisionMatrix，可选落库为决策案
 *
 * 约束：所有经营数值来自库内真实数据；缺失即 NOT_EVALUABLE；选定方案仍走 /decision-cases/:id/select-option。
 */

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth, requireRole } from '../lib/guard.js'
import { requireTenantId } from '../lib/tenant-context.js'
import { writeAuditLog } from '../lib/audit.js'
import { loadSessionFacts, resolveTargetForSession } from '../services/attribution-engine.js'
import { createDecisionCase, transitionDecisionCase, type DecisionDomain, type RiskLevel } from '../services/decision-cases.js'
import {
  generateScenarioOptions,
  optionsForCase,
  SCENE_KEY,
  type StudioContextInput,
  type StudioEvidence,
  type StudioScene,
} from '../services/decision-options.js'

const WRITE_ROLES = ['super_admin', 'ops_director', 'ops_staff']

type AuthUser = { id: number; role: string; tenantId?: number | null }
const tenantOf = (user: AuthUser) => requireTenantId(user.tenantId, 'routes.decision-studio')

const sceneEnum = z.enum(['schedule', 'assortment', 'script', 'ads', 'compliance'])

const generateSchema = z.object({
  scene: sceneEnum,
  sessionId: z.number().int().positive().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  targetGmv: z.number().finite().optional(),
  actualGmv: z.number().finite().optional(),
  orders: z.number().finite().optional(),
  aov: z.number().finite().optional(),
  refundRate: z.number().finite().optional(),
  adCost: z.number().finite().optional(),
  budgetCap: z.number().finite().optional(),
  roas: z.number().finite().optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
  writeback: z.record(z.string(), z.unknown()).optional(),
  persist: z.boolean().optional(),
})

const DOMAIN_BY_SCENE: Record<StudioScene, DecisionDomain> = {
  schedule: 'live',
  assortment: 'assortment',
  script: 'live',
  ads: 'ads',
  compliance: 'governance',
}

const RISK_ORDER: RiskLevel[] = ['R0', 'R1', 'R2', 'R3', 'R4']

function maxRisk(risks: RiskLevel[]): RiskLevel {
  return risks.reduce<RiskLevel>((acc, r) => (RISK_ORDER.indexOf(r) > RISK_ORDER.indexOf(acc) ? r : acc), 'R0')
}

async function buildSessionContext(
  db: Parameters<typeof loadSessionFacts>[0],
  tenantId: number,
  sessionId: number,
): Promise<Partial<StudioContextInput>> {
  const facts = await loadSessionFacts(db, tenantId, sessionId)
  if (!facts) return {}
  const target = await resolveTargetForSession(db, tenantId, facts)
  const evidence: StudioEvidence[] = []
  evidence.push({
    metricCode: 'gmv',
    metricName: '场次支付 GMV',
    value: facts.gmv,
    unit: 'CNY',
    timeWindow: facts.date,
    source: `live_sessions#${facts.id}`,
    qualityStatus: 'PASS',
  })
  if (target) {
    evidence.push({
      metricCode: 'gmv_target',
      metricName: '场次目标 GMV',
      value: target.sessionValue,
      unit: 'CNY',
      timeWindow: facts.date,
      source: `biz_targets#${target.id}（${target.source}）`,
      qualityStatus: 'PASS',
    })
  }
  if (facts.adCost > 0) {
    evidence.push({
      metricCode: 'ad_cost',
      metricName: '广告消耗',
      value: facts.adCost,
      unit: 'CNY',
      timeWindow: facts.date,
      source: `live_sessions#${facts.id}`,
      qualityStatus: 'PASS',
    })
  }
  const orders = facts.orders
  const aov = orders > 0 ? Math.round((facts.gmv / orders) * 100) / 100 : undefined
  const refundRate = facts.gmv > 0 ? Math.round((facts.returnAmount / facts.gmv) * 10000) / 10000 : undefined
  const roas = facts.adCost > 0 ? Math.round((facts.gmv / facts.adCost) * 100) / 100 : undefined
  return {
    date: facts.date,
    targetGmv: target?.sessionValue,
    actualGmv: facts.gmv,
    orders,
    aov,
    refundRate,
    adCost: facts.adCost,
    roas,
    evidence,
  }
}

export async function decisionStudioRoutes(app: FastifyInstance) {
  app.get('/api/v1/decision-studio/context', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = (request as any).user as AuthUser
    const q = request.query as { scene?: string; sessionId?: string }
    const scene = sceneEnum.safeParse(q.scene)
    if (!scene.success) return sendError(reply, 400, 'scene 必须是 schedule|assortment|script|ads|compliance')
    const sessionId = q.sessionId ? Number(q.sessionId) : null
    try {
      const data = await withRlsContext(request, async (client) => {
        const base: StudioContextInput = { scene: scene.data, sessionId, evidence: [] }
        if (sessionId && Number.isInteger(sessionId)) {
          Object.assign(base, await buildSessionContext(client, tenantOf(user), sessionId))
        }
        return {
          scene: scene.data,
          sceneKey: SCENE_KEY[scene.data],
          sessionId,
          context: base,
          requiredWriteback:
            scene.data === 'schedule'
              ? ['roomId', 'anchorId', 'planDate']
              : scene.data === 'assortment'
                ? ['sessionId', 'productId', 'businessDate']
                : scene.data === 'script'
                  ? ['content']
                  : [],
        }
      })
      return sendOk(reply, data)
    } catch (err) {
      request.log.warn({ err }, 'decision-studio context failed')
      return sendError(reply, 500, '加载决策上下文失败')
    }
  })

  // 人工选定方案（必填 ≥20 字理由），写入后仍走既有 submit → approve → apply 审批链
  app.post(
    '/api/v1/decision-studio/cases/:id/select',
    { preHandler: [requireRole(WRITE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const { id } = request.params as { id: string }
      const body = (request.body || {}) as { chosenOption?: string; reason?: string }
      try {
        const result = await withRlsContext(request, async (client) => {
          const r = await transitionDecisionCase(client, tenantOf(user), Number(id), 'select_option', user.id, undefined, {
            chosenOption: String(body.chosenOption || ''),
            reason: String(body.reason || ''),
          })
          if (r.ok) {
            await writeAuditLog(client, {
              request,
              action: 'decision_studio.select_option',
              resourceType: 'decision_cases',
              resourceId: Number(id),
              afterData: { chosenOption: body.chosenOption, reason: body.reason },
            })
          }
          return r
        })
        if (!result.ok) return sendError(reply, result.code, result.message)
        return sendOk(reply, { case: result.caseRow })
      } catch (err: any) {
        request.log.warn({ err }, 'decision-studio select failed')
        return sendError(reply, 500, err?.message || '选定方案失败')
      }
    },
  )

  app.post(
    '/api/v1/decision-studio/generate',
    { preHandler: [requireRole(WRITE_ROLES)] },
    async (request, reply) => {
      const user = (request as any).user as AuthUser
      const parsed = generateSchema.safeParse(request.body)
      if (!parsed.success) return sendError(reply, 400, parsed.error.issues[0]?.message || '参数不合法')
      const body = parsed.data

      try {
        const result = await withRlsContext(request, async (client) => {
          const tenantId = tenantOf(user)
          const input: StudioContextInput = { ...body, evidence: [] }
          if (body.sessionId) {
            Object.assign(input, await buildSessionContext(client, tenantId, body.sessionId))
            // 显式入参优先于库内推导
            const overrides: Partial<StudioContextInput> = {}
            if (body.targetGmv != null) overrides.targetGmv = body.targetGmv
            if (body.actualGmv != null) overrides.actualGmv = body.actualGmv
            if (body.orders != null) overrides.orders = body.orders
            if (body.aov != null) overrides.aov = body.aov
            if (body.refundRate != null) overrides.refundRate = body.refundRate
            if (body.adCost != null) overrides.adCost = body.adCost
            if (body.roas != null) overrides.roas = body.roas
            Object.assign(input, overrides)
          }
          const generation = generateScenarioOptions(input)

          if (!body.persist) return { generation, caseRow: null, created: false }

          const actionable = generation.options.filter((o) => o.key !== 'no_action')
          const caseRowResult = await createDecisionCase(client, {
            tenantId,
            title: generation.title.slice(0, 200),
            problemStatement: generation.problemStatement,
            domain: DOMAIN_BY_SCENE[body.scene],
            sceneKey: generation.sceneKey,
            dataGateStatus: generation.gate,
            evidence: generation.evidence,
            options: optionsForCase(generation),
            expectedImpact: {
              core_question: generation.problemStatement,
              facts: generation.evidence.map(
                (e) => `【事实】${e.metricName || e.metricCode}：${e.value ?? '缺失'} ${e.unit || ''}（${e.timeWindow || '未标注'}，${e.source || '库内' }）`,
              ),
              hypotheses: [`【假设】${generation.scene}场景下按方案力度分摊目标缺口`],
              forecasts: generation.matrix
                .filter((m) => m.optionKey !== 'no_action')
                .map(
                  (m) =>
                    `【预测】${m.label}：GMV 增量 ${m.expectedGmvDelta ?? '不可评估'}，综合推荐分 ${m.score ?? '不可评估'}`,
                ),
              matrix: generation.matrix,
              writeback: body.writeback || {},
              metricCode: generation.options[0]?.expectedImpact.metricCode,
              from: generation.options[0]?.expectedImpact.from,
              to: generation.options[0]?.expectedImpact.to,
              unit: generation.options[0]?.expectedImpact.unit,
            },
            riskLevel: maxRisk(actionable.map((o) => o.riskLevel)),
            measureAfterDays: 7,
            fingerprint: `studio:${body.scene}:${body.sessionId || body.date || 'global'}:${body.sessionId ? `s${body.sessionId}` : (body.date || '')}`,
            createdByAgent: 'decision-studio',
            createdBy: user.id,
            status: 'PROPOSED',
          })

          await writeAuditLog(client, {
            request,
            action: 'decision_studio.generate',
            resourceType: 'decision_cases',
            resourceId: caseRowResult.caseRow.id,
            afterData: {
              scene: body.scene,
              gate: generation.gate,
              options: generation.options.length,
              created: caseRowResult.created,
            },
          })

          return { generation, caseRow: caseRowResult.caseRow, created: caseRowResult.created }
        })
        return sendOk(reply, result)
      } catch (err: any) {
        request.log.warn({ err }, 'decision-studio generate failed')
        return sendError(reply, 500, err?.message || '生成决策方案失败')
      }
    },
  )
}
