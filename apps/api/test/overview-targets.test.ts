/**
 * test/overview-targets.test.ts
 *
 * 首页「实时目标」数据源契约（GET /api/v1/overview/targets）：
 *   1. 命中当日 biz_targets 日目标（company 范围）时，返回目标 + 同日实际完成率；
 *   2. 当日无目标时 targetSet=false，并给出最近一次目标供前端提示，绝不编造目标值；
 *   3. 未登录返回 401（沿用全局鉴权）。
 */
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { getPool } from '../src/lib/db.js'

const TARGET_DATE = '2099-01-05'
const NO_ACTUAL_DATE = '2099-01-06'
const NO_TARGET_DATE = '2099-01-07'
const GMV_TARGET = 500000
const GMV_ACTUAL = 250000

describe('首页实时目标数据源', () => {
  let app: FastifyInstance
  let cookie = ''
  let userId = 0
  const tag = `__overview_target_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`

  before(async () => {
    app = await buildApp({ logger: false })
    await app.ready()
    const pool = getPool()

    // 临时超管账号 + 会话（沿用 rbac 测试的最小账号构造方式）
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', $2, 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [tag, '测试超管'],
    )
    userId = Number(rows[0].id)
    const sessionId = crypto.randomUUID()
    await pool.query(`INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`, [
      sessionId,
      userId,
      new Date(Date.now() + 3600_000),
    ])
    cookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`

    // 当日目标（gmv）+ 同日实际值；另一天只有目标没有实际值
    await pool.query(
      `INSERT INTO public.biz_targets
         (tenant_id, period_type, period_start, period_end, scope_type, metric_code, target_value, status, source)
       VALUES (1, 'day', $1::date, $1::date, 'company', 'gmv', $2, 'active', 'test')`,
      [TARGET_DATE, GMV_TARGET],
    )
    await pool.query(
      `INSERT INTO public.biz_targets
         (tenant_id, period_type, period_start, period_end, scope_type, metric_code, target_value, status, source)
       VALUES (1, 'day', $1::date, $1::date, 'company', 'gmv', $2, 'active', 'test')`,
      [NO_ACTUAL_DATE, GMV_TARGET],
    )
    await pool.query(
      `INSERT INTO public.overview_daily_stats
         (date, today_gmv, today_orders, active_rooms, online_viewers, growth_rate, tenant_id)
       VALUES ($1::date, $2, 100, 1, 10, 0, 1)
       ON CONFLICT (tenant_id, date) DO UPDATE SET today_gmv = EXCLUDED.today_gmv`,
      [TARGET_DATE, GMV_ACTUAL],
    )
  })

  after(async () => {
    const pool = getPool()
    await pool.query(`DELETE FROM public.biz_targets WHERE period_start IN ($1::date, $2::date)`, [
      TARGET_DATE,
      NO_ACTUAL_DATE,
    ])
    await pool.query(`DELETE FROM public.overview_daily_stats WHERE date = $1::date`, [TARGET_DATE])
    await pool.query(`DELETE FROM user_sessions WHERE user_id = $1`, [userId])
    await pool.query(`DELETE FROM users WHERE id = $1`, [userId])
    await app.close()
  })

  test('命中当日目标并计算同日完成率', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/overview/targets?date=${TARGET_DATE}`,
      headers: { cookie },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.success, true)
    assert.equal(body.data.targetSet, true)
    assert.equal(body.data.today.gmvTarget, GMV_TARGET)
    assert.equal(body.data.today.actualGmv, GMV_ACTUAL)
    assert.equal(body.data.today.gmvProgressPct, 50)
    // 未设置订单目标时保持 null，不推导
    assert.equal(body.data.today.ordersTarget, null)
  })

  test('当日无目标时 targetSet=false，并回退最近一次目标', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/overview/targets?date=${NO_TARGET_DATE}`,
      headers: { cookie },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.data.targetSet, false)
    assert.equal(body.data.today, null)
    assert.equal(body.data.latest.gmvTarget, GMV_TARGET)
    assert.equal(body.data.latest.targetDate, NO_ACTUAL_DATE)
  })

  test('有目标但同日实际值缺失时，完成率为 null 而非 0', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/overview/targets?date=${NO_ACTUAL_DATE}`,
      headers: { cookie },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.data.targetSet, true)
    assert.equal(body.data.today.actualGmv, null)
    assert.equal(body.data.today.gmvProgressPct, null)
  })

  test('未传日期时对齐业务最新数据日（与 /overview/stats 同口径）', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/overview/targets',
      headers: { cookie },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.data.date, TARGET_DATE)
    assert.equal(body.data.targetSet, true)
    assert.equal(body.data.today.gmvProgressPct, 50)
  })

  test('未登录访问返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/overview/targets' })
    assert.equal(res.statusCode, 401)
  })
})
