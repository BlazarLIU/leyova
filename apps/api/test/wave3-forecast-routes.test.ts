/**
 * test/wave3-forecast-routes.test.ts
 *
 * 预测沙盘 API 契约：
 *   1. 未登录拒绝；
 *   2. 基线只读指定平台，按自然日零填充；
 *   3. 情景计算返回 PASS 结果、区间与预设；
 *   4. 空样本返回 NOT_EVALUABLE 且不出数；
 *   5. 非数字参数被 400 拒绝。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool } from '../src/lib/db.js'
import { env } from '../src/config/env.js'

const TEST_PLATFORM = 'forecastroute'
const BASE_ID = 881000

describe('预测沙盘 API', () => {
  let app: FastifyInstance
  const pool = getPool()
  let cookie = ''
  let userId = 0
  let sessionId = ''

  before(async () => {
    app = await buildApp()
    await app.ready()

    await pool.query(
      `INSERT INTO public.system_platform_configs (platform_code, platform_name, category)
       VALUES ($1, '预测沙盘路由测试', 'ecommerce')
       ON CONFLICT (platform_code) DO NOTHING`,
      [TEST_PLATFORM],
    )
    for (let i = 1; i <= 14; i++) {
      await pool.query(
        `INSERT INTO public.live_sessions
           (id, title, date, status, gmv, orders, views, return_amount, ad_cost, platform_code, data_source)
         VALUES ($1, $2, CURRENT_DATE - $3::int, 'completed', 1000, 10, 1000, 100, 25, $4, 'manual_upload')
         ON CONFLICT (id) DO NOTHING`,
        [BASE_ID + i, `预测沙盘路由 ${i}`, i <= 10 ? i : 10, TEST_PLATFORM],
      )
    }

    const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', '预测沙盘测试', 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [`__forecast_${suffix}`],
    )
    userId = Number(rows[0].id)
    sessionId = crypto.randomUUID()
    await pool.query(`INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`, [
      sessionId,
      userId,
      new Date(Date.now() + 3600_000),
    ])
    cookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`
  })

  after(async () => {
    if (sessionId) await pool.query(`DELETE FROM user_sessions WHERE id = $1`, [sessionId]).catch(() => undefined)
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined)
    await pool.query(`DELETE FROM public.live_sessions WHERE platform_code = $1`, [TEST_PLATFORM]).catch(() => undefined)
    await pool.query(`DELETE FROM public.system_platform_configs WHERE platform_code = $1`, [TEST_PLATFORM]).catch(() => undefined)
    await app.close()
  })

  test('未登录访问返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/forecast/baseline' })
    assert.equal(res.statusCode, 401)
  })

  test('基线按平台聚合，并按自然日零填充', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/forecast/baseline?days=14&platformCode=${TEST_PLATFORM}`,
      headers: { cookie },
    })
    assert.equal(res.statusCode, 200)
    const data = res.json().data
    assert.equal(data.baseline.sessionCount, 14)
    assert.equal(data.baseline.activeDays, 10)
    assert.equal(data.baseline.totalGmv, 14000)
    assert.equal(data.baseline.totalAdSpend, 350)
    assert.equal(data.baseline.history.length, 14)
    assert.equal(data.baseline.history.filter((h: any) => h.gmv === 0).length, 4)
    assert.equal(data.presets.length, 3)
  })

  test('情景计算返回 PASS、区间与预测标记', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/forecast/sandbox',
      headers: { cookie },
      payload: {
        days: 14,
        platformCode: TEST_PLATFORM,
        budgetDeltaPct: 20,
        conversionDeltaPct: 5,
        aovDeltaPct: 2,
        extraSessions: 1,
        elasticity: 0.5,
        horizonDays: 7,
      },
    })
    assert.equal(res.statusCode, 200)
    const { baseline, result, presets } = res.json().data
    assert.equal(result.gate, 'PASS')
    assert.equal(result.isPrediction, true)
    assert.ok(result.interval.lower <= result.projectedGmv)
    assert.ok(result.interval.upper >= result.projectedGmv)
    assert.equal(result.interval.confidence, 0.8)
    assert.ok(result.assumptions.some((a: any) => a.key === 'elasticity'))
    assert.ok(result.projectedNetContribution < result.projectedGmv)

    const expected =
      baseline.dailyGmvMean * 7 * (1 + 0.2 * 0.5) * (1 + 0.05) * (1 + 0.02) + 1 * baseline.avgSessionGmv
    assert.ok(
      Math.abs(result.projectedGmv - expected) < 0.5,
      `预计 GMV ${result.projectedGmv} 应接近公式值 ${expected}`,
    )
    assert.equal(presets.length, 3)
    assert.ok(presets.every((p: any) => p.result.gate === 'PASS'))
  })

  test('空平台样本返回 NOT_EVALUABLE 且不出数', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/forecast/sandbox',
      headers: { cookie },
      payload: { platformCode: 'forecast-route-empty', horizonDays: 7 },
    })
    assert.equal(res.statusCode, 200)
    const { result } = res.json().data
    assert.equal(result.gate, 'NOT_EVALUABLE')
    assert.equal(result.projectedGmv, null)
    assert.equal(result.interval, null)
    assert.ok(result.reasons.length >= 2)
  })

  test('非数字参数被 400 拒绝', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/forecast/sandbox',
      headers: { cookie },
      payload: { budgetDeltaPct: '20' },
    })
    assert.equal(res.statusCode, 400)
  })
})
