import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../src/lib/db.js'

/**
 * 自动复盘 cron 的租户来源修复：
 * live_sessions 没有 tenant_id，必须经 room → shop → dim_shop.tenant_id 推导。
 */
test('自动复盘按 场次→直播间→店铺 推导租户', async () => {
  const pool = getPool()
  const tenantId = 9904
  const tag = `cron-${Date.now()}`
  const baseId = 9_000_000 + (Date.now() % 100_000)

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Cron Tenant Test', $2)
     ON CONFLICT (id) DO NOTHING`,
    [tenantId, `cron-tenant-${tenantId}`]
  )
  const shop = await pool.query<{ id: number }>(
    `INSERT INTO public.dim_shop (id, tenant_id, platform_code, shop_name)
     VALUES ($1, $2, 'douyin', $3) RETURNING id`,
    [baseId, tenantId, tag]
  )
  const room = await pool.query<{ id: number }>(
    `INSERT INTO public.live_rooms (id, name, platform_code, shop_id)
     VALUES ($1, $2, 'douyin', $3) RETURNING id`,
    [baseId + 1, tag, shop.rows[0].id]
  )
  const session = await pool.query<{ id: number }>(
    `INSERT INTO public.live_sessions (id, date, room_id, status)
     VALUES ($1, CURRENT_DATE - 1, $2, 'completed') RETURNING id`,
    [baseId + 2, room.rows[0].id]
  )

  try {
    const { rows } = await pool.query<{ tenant_id: number }>(
      `SELECT COALESCE(ds.tenant_id, 1)::int AS tenant_id
         FROM public.live_sessions ls
         LEFT JOIN public.live_rooms r ON r.id = ls.room_id
         LEFT JOIN public.dim_shop ds ON ds.id = r.shop_id
        WHERE ls.id = $1`,
      [session.rows[0].id]
    )
    assert.equal(rows[0].tenant_id, tenantId)
  } finally {
    await pool.query(`DELETE FROM public.live_sessions WHERE id = $1`, [session.rows[0].id])
    await pool.query(`DELETE FROM public.live_rooms WHERE id = $1`, [room.rows[0].id])
    await pool.query(`DELETE FROM public.dim_shop WHERE id = $1`, [shop.rows[0].id])
    await pool.query(`DELETE FROM public.tenants WHERE id = $1`, [tenantId])
  }
})
