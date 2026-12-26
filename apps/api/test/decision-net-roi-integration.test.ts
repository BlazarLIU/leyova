/**
 * test/decision-net-roi-integration.test.ts
 *
 * WP-D 净利链路验收：
 * 1. calculateNetRoi() 已接入生产查询 GET /sessions/:id/pnl 与 GET /sessions/:id/full-trace
 * 2. 真实租户场次（tenant 1 / shop 9001 / session 9001）跑出可逐项复算净利样例
 * 3. 成本版本或关键成本缺失时只输出 ROAS，netRoi 标记 NOT_EVALUABLE 并给出缺失清单
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool } from '../src/lib/db.js'
import { env } from '../src/config/env.js'

describe('WP-D 净利链路与单场盈亏闭环测试', () => {
  let app: FastifyInstance
  let adminCookie: string

  before(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    const pool = getPool()
    const sessionId = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 3600_000)
    await pool.query(
      `INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, 1, $2)`,
      [sessionId, expiresAt],
    )
    adminCookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`
  })

  after(async () => {
    await app.close()
  })

  test('成本项齐备场次：GMV → 净利逐项严格复算（含坑位费）', async () => {
    const pool = getPool()
    // 复算基准：场次 9001 当日生效成本版本
    const costRes = await pool.query(
      `SELECT sp.sold_count, cv.unit_cost
       FROM session_plan_products sp
       JOIN dim_product p ON p.id::text = sp.product_id::text
       JOIN dim_product_cost_versions cv ON cv.product_id = p.id
         AND sp.business_date >= cv.effective_from::date
         AND (cv.effective_to IS NULL OR sp.business_date <= cv.effective_to::date)
       WHERE sp.session_id = 9001 AND sp.business_date = CURRENT_DATE - 1
       ORDER BY cv.effective_from DESC
       LIMIT 1`,
    )
    const soldCount = Number(costRes.rows[0].sold_count)
    const unitCost = Number(costRes.rows[0].unit_cost)
    const expectedCogs = Number((soldCount * unitCost).toFixed(2))

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/sessions/9001/pnl',
      headers: { cookie: adminCookie },
    })

    assert.equal(res.statusCode, 200)
    const json = res.json()
    assert.equal(json.success, true)
    const d = json.data

    // 收入与退款口径
    assert.equal(d.gmv, 10000)
    assert.equal(d.returnAmount, 500)
    assert.equal(d.netRevenue, 9500)
    assert.equal(d.sources.revenue, 'live_sessions.gmv')
    assert.equal(d.sources.refund, 'live_sessions.return_amount')

    // 五类成本逐项可复算
    assert.equal(d.cogs, expectedCogs)
    assert.equal(d.adSpend, 1000)
    assert.equal(d.platformFee, 500)
    assert.equal(d.anchorCommission, 750)
    assert.equal(d.pitFee, 500)
    assert.equal(d.costVersionPresent, true)
    assert.equal(d.isComplete, true)
    assert.deepEqual(d.missingCosts, [])

    // 总成本、净利、净利率
    const expectedTotalCosts = Number((expectedCogs + 1000 + 500 + 750 + 500).toFixed(2))
    const expectedNetProfit = Number((9500 - expectedTotalCosts).toFixed(2))
    assert.equal(d.totalCosts, expectedTotalCosts)
    assert.equal(d.netProfit, expectedNetProfit)
    assert.equal(d.netProfitMarginPct, Number(((expectedNetProfit / 10000) * 100).toFixed(2)))

    // ROAS 与 Net ROI 同源同口径
    assert.equal(d.roas, 10)
    assert.equal(d.roasDetail.metricCode, 'roas')
    assert.equal(d.netRoi.metricCode, 'net_roi')
    assert.equal(d.netRoi.status, 'FACT')
    assert.equal(d.netRoi.value, Number((expectedNetProfit / 1000).toFixed(2)))
    assert.equal(d.netRoi.value, Number((d.netProfit / d.adSpend).toFixed(2)))

    // 成本来源必须显式返回，便于审计逐项复算
    assert.ok(d.sources.cogs)
    assert.ok(d.sources.adSpend)
    assert.ok(d.sources.platformFee)
    assert.ok(d.sources.anchorCommission)
  })

  test('无成本版本场次：只输出 ROAS，净利为 null 且 netRoi 为 NOT_EVALUABLE', async () => {
    // 场次 1（2026-12-01）有投流与订单，但计划商品未全部命中生效成本版本，且缺平台结算
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/sessions/1/pnl',
      headers: { cookie: adminCookie },
    })

    assert.equal(res.statusCode, 200)
    const d = res.json().data

    assert.equal(d.costVersionPresent, false)
    assert.equal(d.isComplete, false)
    assert.equal(d.netProfit, null)
    assert.equal(d.totalCosts, null)
    assert.equal(d.netRoi.status, 'NOT_EVALUABLE')
    assert.ok(d.netRoi.missingInputs.some((m: string) => m.includes('cogs')))

    // 无成本版本时仍必须输出 ROAS
    assert.ok(d.roas !== null)
    assert.equal(d.roas, Number((d.gmv / d.adSpend).toFixed(2)))
    assert.ok(d.missingCosts.includes('cogs'))
    assert.ok(d.missingCosts.length > 0)
  })

  test('GET /sessions/:id/full-trace 与 /pnl 使用同一净利引擎', async () => {
    const pnlRes = await app.inject({
      method: 'GET',
      url: '/api/v1/sessions/9001/pnl',
      headers: { cookie: adminCookie },
    })
    const traceRes = await app.inject({
      method: 'GET',
      url: '/api/v1/sessions/9001/full-trace',
      headers: { cookie: adminCookie },
    })

    assert.equal(pnlRes.statusCode, 200)
    assert.equal(traceRes.statusCode, 200)
    const pnl = pnlRes.json().data
    const trace = traceRes.json().data.pnl

    assert.equal(trace.netProfit, pnl.netProfit)
    assert.equal(trace.totalCosts, pnl.totalCosts)
    assert.equal(trace.netRoi.value, pnl.netRoi.value)
    assert.equal(trace.sources.platformFee, pnl.sources.platformFee)
  })
})