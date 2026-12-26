/**
 * test/alerts-session-filter.test.ts
 *
 * 盯盘告警场次过滤：
 *   1. 未登录拒绝；
 *   2. 显式挂场次的告警按 session_id 命中；
 *   3. 未挂场次的跨场风险按事件时间落入场次时段；
 *   4. 其他场次/时段外的告警不串场；
 *   5. 非法/不存在场次参数被拒绝。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool } from '../src/lib/db.js'
import { env } from '../src/config/env.js'

const TEST_PLATFORM = 'alertfilter'
const SESSION_A = 885001
const SESSION_B = 885002

describe('盯盘告警场次过滤 API', () => {
  let app: FastifyInstance
  const pool = getPool()
  let cookie = ''
  let userId = 0
  let authSessionId = ''
  const alertIds: Record<string, number> = {}

  before(async () => {
    app = await buildApp()
    await app.ready()

    await pool.query(
      `INSERT INTO public.system_platform_configs (platform_code, platform_name, category)
       VALUES ($1, '告警场次过滤测试', 'ecommerce')
       ON CONFLICT (platform_code) DO NOTHING`,
      [TEST_PLATFORM],
    )
    await pool.query(
      `INSERT INTO public.live_sessions (id, title, date, start_time, end_time, status, gmv, platform_code, data_source)
       VALUES
         ($1, '告警过滤场次 A', '2026-01-10'::date, '18:00', '23:00', 'completed', 1000, $3, 'manual_upload'),
         ($2, '告警过滤场次 B', '2026-01-11'::date, '18:00', '23:00', 'completed', 1000, $3, 'manual_upload')
       ON CONFLICT (id) DO NOTHING`,
      [SESSION_A, SESSION_B, TEST_PLATFORM],
    )

    const insertAlert = async (title: string, eventTime: string, sessionId: number | null) => {
      const { rows } = await pool.query<{ id: number }>(
        `INSERT INTO public.alert_events (tenant_id, severity, title, description, event_time, status, session_id)
         VALUES (1, 'warning', $1, '场次过滤测试', $2, 'processing', $3)
         RETURNING id`,
        [title, eventTime, sessionId],
      )
      return rows[0].id
    }
    // 显式挂到 A 场次，但事件时间在 A 时段之外
    alertIds.explicit = await insertAlert('过滤-A-显式关联', '2026-01-08T00:00:00Z', SESSION_A)
    // 未挂场次，事件时间落在 A 场次时段（北京时间 19:00）
    alertIds.windowA = await insertAlert('过滤-A-时段归属', '2026-01-10T11:00:00Z', null)
    // 未挂场次，事件时间落在 B 场次时段
    alertIds.windowB = await insertAlert('过滤-B-时段归属', '2026-01-11T11:00:00Z', null)
    // 未挂场次，且不在任何测试场次时段
    alertIds.global = await insertAlert('过滤-全局', '2026-01-05T00:00:00Z', null)

    const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', '告警过滤测试', 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [`__alertfilter_${suffix}`],
    )
    userId = Number(rows[0].id)
    authSessionId = crypto.randomUUID()
    await pool.query(`INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`, [
      authSessionId,
      userId,
      new Date(Date.now() + 3600_000),
    ])
    cookie = `${env.SESSION_COOKIE_NAME}=${authSessionId}`
  })

  after(async () => {
    const ids = Object.values(alertIds)
    if (ids.length > 0) {
      await pool.query(`DELETE FROM public.alert_events WHERE id = ANY($1::int[])`, [ids]).catch(() => undefined)
    }
    await pool.query(`DELETE FROM public.live_sessions WHERE id = ANY($1::int[])`, [
      [SESSION_A, SESSION_B],
    ]).catch(() => undefined)
    await pool.query(`DELETE FROM public.system_platform_configs WHERE platform_code = $1`, [TEST_PLATFORM]).catch(
      () => undefined,
    )
    if (authSessionId) await pool.query(`DELETE FROM user_sessions WHERE id = $1`, [authSessionId]).catch(() => undefined)
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined)
    await app.close()
  })

  async function fetchAlerts(query: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/alerts/events?${query}`,
      headers: { cookie },
    })
    return res
  }

  test('未登录访问返回 401', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/alerts/events?sessionId=885001' })
    assert.equal(res.statusCode, 401)
  })

  test('按场次 A 过滤：命中显式关联与时段归属，不串到 B 与全局', async () => {
    const res = await fetchAlerts(`status=processing&sessionId=${SESSION_A}`)
    assert.equal(res.statusCode, 200)
    const items = res.json().data.items as Array<{ id: number; scope: string }>
    const ids = items.map((item) => item.id)
    assert.ok(ids.includes(alertIds.explicit), '显式挂到 A 的告警应命中')
    assert.ok(ids.includes(alertIds.windowA), '事件时间落在 A 时段的跨场风险应命中')
    assert.ok(!ids.includes(alertIds.windowB), 'B 场次告警不应串入 A')
    assert.ok(!ids.includes(alertIds.global), '时段外全局告警不应串入 A')

    assert.equal(items.find((item) => item.id === alertIds.explicit)?.scope, 'session')
    assert.equal(items.find((item) => item.id === alertIds.windowA)?.scope, 'window')
  })

  test('按场次 B 过滤：只命中 B 时段，不含 A 的告警', async () => {
    const res = await fetchAlerts(`status=processing&sessionId=${SESSION_B}`)
    assert.equal(res.statusCode, 200)
    const ids = (res.json().data.items as Array<{ id: number }>).map((item) => item.id)
    assert.ok(ids.includes(alertIds.windowB))
    assert.ok(!ids.includes(alertIds.windowA))
    assert.ok(!ids.includes(alertIds.explicit))
  })

  test('不传场次时保留全量并标注全局范围', async () => {
    const res = await fetchAlerts('status=processing')
    assert.equal(res.statusCode, 200)
    const items = res.json().data.items as Array<{ id: number; scope: string }>
    const ids = items.map((item) => item.id)
    for (const key of ['explicit', 'windowA', 'windowB', 'global']) {
      assert.ok(ids.includes(alertIds[key]), `${key} 应出现在全量结果中`)
    }
    assert.equal(items.find((item) => item.id === alertIds.global)?.scope, 'global')
  })

  test('非法或不存在场次参数被拒绝', async () => {
    const bad = await fetchAlerts('sessionId=abc')
    assert.equal(bad.statusCode, 400)

    const missing = await fetchAlerts('sessionId=99999999')
    assert.equal(missing.statusCode, 404)
  })
})
