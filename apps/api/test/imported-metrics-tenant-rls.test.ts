import test from 'node:test'
import assert from 'node:assert/strict'
import type { PoolClient } from 'pg'
import { getPool } from '../src/lib/db.js'

/**
 * 导入数据表（主播/渠道日指标）租户隔离：
 * - 同一日期/主播（渠道）在两个租户下可并存；
 * - 租户 2 只能看到自己的行；
 * - 租户 2 删除租户 1 的行不生效；
 * - 租户 2 不能写入 tenant_id=1 的行；
 * - super_admin 可跨租户查看。
 */

const TENANT = 9903

async function asTenant<T>(
  pool: ReturnType<typeof getPool>,
  tenantId: number,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL ROLE leyova_app')
    await client.query(
      `SELECT set_config('app.user_id','9003',true),
              set_config('app.tenant_id',$1,true),
              set_config('app.user_role','ops_director',true),
              set_config('app.user_type','agency_staff',true),
              set_config('app.allowed_platforms','*',true)`,
      [String(tenantId)]
    )
    return await fn(client)
  } finally {
    await client.query('ROLLBACK').catch(() => undefined)
    client.release()
  }
}

test('导入数据表按租户隔离且不能跨租户删除', async () => {
  const pool = getPool()
  const tag = `IMP-${Date.now()}`
  const bizDate = new Date().toISOString().slice(0, 10)

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Import RLS Test', $2)
     ON CONFLICT (id) DO NOTHING`,
    [TENANT, `import-rls-test-${TENANT}`]
  )

  const insertAnchor = async (tenantId: number) =>
    (
      await pool.query<{ id: number }>(
        `INSERT INTO public.douyin_anchor_daily_metrics
           (tenant_id, business_date, account_name, anchor_name)
         VALUES ($1, $2::date, $3, $4)
         RETURNING id`,
        [tenantId, bizDate, tag, tag]
      )
    ).rows[0].id

  const insertChannel = async (tenantId: number) =>
    (
      await pool.query<{ id: number }>(
        `INSERT INTO public.douyin_channel_daily_metrics
           (tenant_id, business_date, channel_name)
         VALUES ($1, $2::date, $3)
         RETURNING id`,
        [tenantId, bizDate, tag]
      )
    ).rows[0].id

  const a1 = await insertAnchor(1)
  const a2 = await insertAnchor(TENANT)
  const c1 = await insertChannel(1)
  const c2 = await insertChannel(TENANT)

  try {
    const own = await asTenant(pool, TENANT, async (client) => {
      const anchor = await client.query(
        `SELECT tenant_id FROM public.douyin_anchor_daily_metrics WHERE anchor_name = $1`,
        [tag]
      )
      const channel = await client.query(
        `SELECT tenant_id FROM public.douyin_channel_daily_metrics WHERE channel_name = $1`,
        [tag]
      )
      return {
        anchor: anchor.rows.map((row) => row.tenant_id),
        channel: channel.rows.map((row) => row.tenant_id),
      }
    })
    assert.deepEqual(own.anchor, [TENANT])
    assert.deepEqual(own.channel, [TENANT])

    // 跨租户删除不生效
    const deleted = await asTenant(pool, TENANT, (client) =>
      client.query(`DELETE FROM public.douyin_anchor_daily_metrics WHERE id = $1`, [a1])
    )
    assert.equal(deleted.rowCount, 0)
    const stillThere = await pool.query(
      `SELECT 1 FROM public.douyin_anchor_daily_metrics WHERE id = $1`,
      [a1]
    )
    assert.equal(stillThere.rowCount, 1)

    // 不能写入其他租户
    await assert.rejects(
      asTenant(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO public.douyin_channel_daily_metrics
             (tenant_id, business_date, channel_name)
           VALUES (1, $1::date, $2)`,
          [bizDate, `${tag}-cross`]
        )
      ),
      /row-level security|violates/i
    )

    const admin = await asTenant(pool, 1, async (client) => {
      await client.query(`SELECT set_config('app.user_role','super_admin',true)`)
      const anchor = await client.query(
        `SELECT tenant_id FROM public.douyin_anchor_daily_metrics WHERE anchor_name = $1 ORDER BY tenant_id`,
        [tag]
      )
      const channel = await client.query(
        `SELECT tenant_id FROM public.douyin_channel_daily_metrics WHERE channel_name = $1 ORDER BY tenant_id`,
        [tag]
      )
      return {
        anchor: anchor.rows.map((row) => row.tenant_id),
        channel: channel.rows.map((row) => row.tenant_id),
      }
    })
    assert.deepEqual(admin.anchor, [1, TENANT])
    assert.deepEqual(admin.channel, [1, TENANT])
  } finally {
    await pool.query(
      `DELETE FROM public.douyin_anchor_daily_metrics WHERE id = ANY($1::int[])`,
      [[a1, a2]]
    )
    await pool.query(
      `DELETE FROM public.douyin_channel_daily_metrics WHERE id = ANY($1::int[])`,
      [[c1, c2]]
    )
    await pool.query(`DELETE FROM public.tenants WHERE id = $1`, [TENANT])
  }
})
