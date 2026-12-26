/**
 * test/alerts-tenant-isolation.test.ts
 *
 * B8/M5 告警域租户隔离与去重契约：
 *  1. alert_events 带 tenant_id，detectAnomalies 写入的告警归属正确租户；
 *  2. RLS：租户 B 会话看不到/改不了租户 A 的告警，super_admin 可跨租户读；
 *  3. 场次级规则告警按 (规则, 场次) 去重——同规则后续场次不被吞、各自携带 session_id；
 *  4. markAlertsPushed 设置 pushed_at 水位，防 10 分钟轮询重复推送。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../src/lib/db.js'
import { detectAnomalies } from '../src/cron/detect-anomalies.js'
import { markAlertsPushed } from '../src/ai/hands.js'

const TENANT_A = 9910
const TENANT_B = 9911
const TAG = `alert-${Date.now()}`

test('B8/M5：告警租户隔离、场次级去重与推送水位', async () => {
  const pool = getPool()
  const baseId = 9_100_000 + (Date.now() % 100_000)

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Alert A', $2), ($3, 'Alert B', $4)
     ON CONFLICT (id) DO NOTHING`,
    [TENANT_A, `alert-a-${TAG}`, TENANT_B, `alert-b-${TAG}`]
  )
  const shopA = await pool.query<{ id: number }>(
    `INSERT INTO public.dim_shop (id, tenant_id, platform_code, shop_name)
     VALUES ($1, $2, 'douyin', $3) RETURNING id`,
    [baseId, TENANT_A, TAG]
  )
  const shopB = await pool.query<{ id: number }>(
    `INSERT INTO public.dim_shop (id, tenant_id, platform_code, shop_name)
     VALUES ($1, $2, 'douyin', $3) RETURNING id`,
    [baseId + 10, TENANT_B, TAG]
  )
  const roomA = await pool.query<{ id: number }>(
    `INSERT INTO public.live_rooms (id, name, platform_code, shop_id)
     VALUES ($1, $2, 'douyin', $3) RETURNING id`,
    [baseId + 1, TAG, shopA.rows[0].id]
  )
  // 同规则下两场低 GMV 完成场次：第一轮应告警更低的一场，第二轮覆盖另一场
  const sessionLow = await pool.query<{ id: number }>(
    `INSERT INTO public.live_sessions (id, date, room_id, status, gmv, title)
     VALUES ($1, CURRENT_DATE, $2, 'completed', 100, $3) RETURNING id`,
    [baseId + 2, roomA.rows[0].id, `${TAG}-low`]
  )
  const sessionMid = await pool.query<{ id: number }>(
    `INSERT INTO public.live_sessions (id, date, room_id, status, gmv, title)
     VALUES ($1, CURRENT_DATE, $2, 'completed', 500, $3) RETURNING id`,
    [baseId + 3, roomA.rows[0].id, `${TAG}-mid`]
  )
  // 租户 A 的单场 GMV 规则（阈值 1000，两场均触发）
  await pool.query(
    `INSERT INTO public.alert_rules (tenant_id, name, shop_id, platform_code, metric, condition, threshold, notify_channels, severity, enabled)
     VALUES ($1, $2, $3, 'douyin', 'gmv', 'lt', 1000, '[]'::jsonb, 'warning', true)`,
    [TENANT_A, `${TAG}-单场GMV规则`, shopA.rows[0].id]
  )
  // 租户 A 的一条告警（用于 RLS 隔离验证）
  await pool.query(
    `INSERT INTO public.alert_events (tenant_id, severity, title, description, event_time, status)
     VALUES ($1, 'warning', $2, $3, NOW(), 'pending')`,
    [TENANT_A, `租户A专属 ${TAG}`, `租户A专属告警 ${TAG}`]
  )

  try {
    // ── 1. 第一轮检测：只跑租户 A，告警归属本租户且命中更低的场次 ──
    await detectAnomalies(TENANT_A)
    const tagEvents = await pool.query<{ tenant_id: number; session_id: number | null; title: string }>(
      `SELECT tenant_id, session_id, title
         FROM public.alert_events
        WHERE (description LIKE $1 OR title LIKE $1)`,
      [`%${TAG}%`]
    )
    assert.ok(tagEvents.rows.length >= 2, '规则告警 + 手工插入的隔离样例均应存在')
    for (const row of tagEvents.rows) {
      assert.equal(Number(row.tenant_id), TENANT_A, '告警必须归属调用租户')
    }
    const ruleFirst = tagEvents.rows.find((r) => r.title.endsWith('单场GMV规则'))
    assert.ok(ruleFirst, '单场 GMV 规则应产生告警')
    assert.equal(Number(ruleFirst.session_id), sessionLow.rows[0].id, '首轮应命中 GMV 最低的场次')

    // ── 2. RLS：租户 B 会话读不到/改不了租户 A 的告警 ──
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE leyova_app')
      await client.query(
        `SELECT set_config('app.user_id', '1', true),
                set_config('app.tenant_id', $1, true),
                set_config('app.user_role', 'ops_staff', true),
                set_config('app.user_type', 'agency_staff', true)`,
        [TENANT_B]
      )
      const crossRead = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.alert_events WHERE title LIKE $1`,
        [`%${TAG}%`]
      )
      assert.equal(crossRead.rows[0].cnt, 0, '租户 B 会话不得读取租户 A 的告警')

      const crossWrite = await client.query(
        `UPDATE public.alert_events SET status = 'acknowledged' WHERE tenant_id = $1 RETURNING id`,
        [TENANT_A]
      )
      assert.equal(crossWrite.rowCount, 0, '租户 B 会话不得修改租户 A 的告警')

      // super_admin 跨租户读可见
      await client.query(
        `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_role', 'super_admin', true)`,
        [TENANT_A]
      )
      const adminRead = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM public.alert_events WHERE title LIKE $1`,
        [`%${TAG}%`]
      )
      assert.ok(adminRead.rows[0].cnt >= 1, 'super_admin 应可跨租户读取')

      await client.query('ROLLBACK')
    } finally {
      client.release()
    }

    // ── 3. 第二轮检测：同规则的另一场次独立告警（不再被按 title 吞掉）──
    await detectAnomalies(TENANT_A)
    const ruleAlerts2 = await pool.query<{ session_id: number | null }>(
      `SELECT session_id FROM public.alert_events WHERE title LIKE $1 AND session_id IS NOT NULL ORDER BY session_id`,
      [`%${TAG}-单场GMV规则%`]
    )
    const sessionIds = ruleAlerts2.rows.map((r) => Number(r.session_id))
    assert.ok(sessionIds.includes(sessionLow.rows[0].id), '低场次告警保留')
    assert.ok(sessionIds.includes(sessionMid.rows[0].id), 'M5：同规则第二场次必须独立告警，不得被吞')

    // ── 4. 第三轮检测：两场均已告警，24h 内不得重复 ──
    const beforeThird = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.alert_events WHERE title LIKE $1`,
      [`%${TAG}-单场GMV规则%`]
    )
    await detectAnomalies(TENANT_A)
    const afterThird = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.alert_events WHERE title LIKE $1`,
      [`%${TAG}-单场GMV规则%`]
    )
    assert.equal(afterThird.rows[0].cnt, beforeThird.rows[0].cnt, '场次级去重：重复执行不得新增规则告警')

    // ── 5. 推送水位：markAlertsPushed 后不再处于未推送状态 ──
    const unpushed = await pool.query<{ id: number }>(
      `SELECT id FROM public.alert_events WHERE tenant_id = $1 AND pushed_at IS NULL AND title LIKE $2 LIMIT 3`,
      [TENANT_A, `%${TAG}%`]
    )
    assert.ok(unpushed.rows.length > 0, '前置：应有未推送告警')
    await markAlertsPushed(pool, unpushed.rows.map((r) => r.id))
    const stillUnpushed = await pool.query<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM public.alert_events WHERE id = ANY($1::bigint[]) AND pushed_at IS NULL`,
      [unpushed.rows.map((r) => r.id)]
    )
    assert.equal(stillUnpushed.rows[0].cnt, '0', '推送水位必须落盘，防止轮询重复推送')
  } finally {
    await pool.query(`DELETE FROM public.alert_events WHERE tenant_id IN ($1, $2) AND (description LIKE $3 OR title LIKE $3)`, [
      TENANT_A, TENANT_B, `%${TAG}%`,
    ])
    await pool.query(`DELETE FROM public.live_sessions WHERE id IN ($1, $2)`, [sessionLow.rows[0].id, sessionMid.rows[0].id])
    await pool.query(`DELETE FROM public.live_rooms WHERE id = $1`, [roomA.rows[0].id])
    await pool.query(`DELETE FROM public.alert_rules WHERE tenant_id = $1 AND name LIKE $2`, [TENANT_A, `%${TAG}%`])
    await pool.query(`DELETE FROM public.dim_shop WHERE id IN ($1, $2)`, [shopA.rows[0].id, shopB.rows[0].id])
    await pool.query(`DELETE FROM public.tenants WHERE id IN ($1, $2)`, [TENANT_A, TENANT_B])
  }
})
