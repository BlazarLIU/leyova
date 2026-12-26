/**
 * routes/forecast-sandbox.ts — 预测沙盘 API（Wave 3）
 */

import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth } from '../lib/guard.js'
import {
  DEFAULT_SCENARIO,
  PRESET_SCENARIOS,
  loadForecastBaseline,
  simulateForecast,
} from '../services/forecast-sandbox.js'

const scenarioSchema = z.object({
  budgetDeltaPct: z.number().finite().optional(),
  conversionDeltaPct: z.number().finite().optional(),
  aovDeltaPct: z.number().finite().optional(),
  extraSessions: z.number().finite().optional(),
  elasticity: z.number().finite().optional(),
  horizonDays: z.number().finite().optional(),
  days: z.number().int().min(7).max(90).optional(),
  platformCode: z.string().max(32).optional(),
})

export async function forecastSandboxRoutes(app: FastifyInstance) {
  app.get('/api/v1/forecast/baseline', { preHandler: [requireAuth] }, async (request, reply) => {
    const q = request.query as { days?: string; platformCode?: string }
    try {
      const days = q.days ? Number(q.days) : 28
      const baseline = await withRlsContext(request, (client) =>
        loadForecastBaseline(client, Number.isFinite(days) ? days : 28, q.platformCode || null),
      )
      return sendOk(reply, { baseline, defaultScenario: DEFAULT_SCENARIO, presets: PRESET_SCENARIOS })
    } catch (err: any) {
      request.log.warn({ err }, 'forecast baseline failed')
      return sendError(reply, 500, err?.message || '加载预测基线失败')
    }
  })

  app.post('/api/v1/forecast/sandbox', { preHandler: [requireAuth] }, async (request, reply) => {
    const parsed = scenarioSchema.safeParse(request.body || {})
    if (!parsed.success) {
      return sendError(reply, 400, parsed.error.issues[0]?.message || '参数不合法')
    }
    const body = parsed.data
    try {
      const data = await withRlsContext(request, async (client) => {
        const baseline = await loadForecastBaseline(client, body.days ?? 28, body.platformCode || null)
        const scenario = {
          ...DEFAULT_SCENARIO,
          ...body,
        }
        const result = simulateForecast(baseline, scenario)
        const presets = PRESET_SCENARIOS.map((preset) => ({
          ...preset,
          result: simulateForecast(baseline, { ...preset.scenario, horizonDays: scenario.horizonDays }),
        }))
        return { baseline, scenario, result, presets }
      })
      return sendOk(reply, data)
    } catch (err: any) {
      request.log.warn({ err }, 'forecast sandbox failed')
      return sendError(reply, 500, err?.message || '预测沙盘计算失败')
    }
  })
}
