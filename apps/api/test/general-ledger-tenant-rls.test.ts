import test from 'node:test'
import assert from 'node:assert/strict'
import type { PoolClient } from 'pg'
import { getPool } from '../src/lib/db.js'

/**
 * 总账凭证/分录租户隔离：
 * - 同一 voucher_no 可在不同租户并存（唯一键已按租户拆分）；
 * - 租户 2 只能看到自己的凭证与分录；
 * - 租户 2 不能写入 tenant_id=1 的凭证；
 * - 分录不能挂到其他租户的凭证上（触发器 + RLS 双重拦截）；
 * - super_admin 可跨租户查看。
 */

const TENANT = 9902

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
      `SELECT set_config('app.user_id','9002',true),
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

test('总账凭证与分录按租户隔离', async () => {
  const pool = getPool()
  const tag = `GL-${Date.now()}`
  const bizDate = new Date().toISOString().slice(0, 10)
  const period = bizDate.slice(0, 7)

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'GL RLS Test', $2)
     ON CONFLICT (id) DO NOTHING`,
    [TENANT, `gl-rls-test-${TENANT}`]
  )

  const insertVoucher = async (tenantId: number) =>
    (
      await pool.query<{ id: number }>(
        `INSERT INTO public.fact_gl_voucher
           (tenant_id, voucher_no, biz_date, period, voucher_type, total_debit, total_credit, is_balanced, status)
         VALUES ($1, $2, $3::date, $4, 'manual_adjust', 100, 100, true, 'draft')
         RETURNING id`,
        [tenantId, tag, bizDate, period]
      )
    ).rows[0].id

  const v1 = await insertVoucher(1)
  const v2 = await insertVoucher(TENANT)

  const insertEntry = async (tenantId: number, voucherId: number) =>
    pool.query(
      `INSERT INTO public.fact_gl_entry
         (tenant_id, voucher_id, voucher_no, line_no, account_code, direction, debit_amount, credit_amount)
       VALUES ($1, $2, $3, 1, '1001', 'debit', 100, 0)`,
      [tenantId, voucherId, tag]
    )

  await insertEntry(1, v1)
  await insertEntry(TENANT, v2)

  try {
    const own = await asTenant(pool, TENANT, async (client) => {
      const vouchers = await client.query(
        `SELECT tenant_id FROM public.fact_gl_voucher WHERE voucher_no = $1`,
        [tag]
      )
      const entries = await client.query(
        `SELECT e.tenant_id FROM public.fact_gl_entry e
          JOIN public.fact_gl_voucher v ON v.id = e.voucher_id
         WHERE v.voucher_no = $1`,
        [tag]
      )
      return {
        vouchers: vouchers.rows.map((row) => row.tenant_id),
        entries: entries.rows.map((row) => row.tenant_id),
      }
    })

    assert.deepEqual(own.vouchers, [TENANT])
    assert.deepEqual(own.entries, [TENANT])

    // 不能写入其他租户的凭证
    await assert.rejects(
      asTenant(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO public.fact_gl_voucher
             (tenant_id, voucher_no, biz_date, period, voucher_type, total_debit, total_credit, is_balanced, status)
           VALUES (1, $1, $2::date, $3, 'manual_adjust', 1, 1, true, 'draft')`,
          [`${tag}-cross`, bizDate, period]
        )
      ),
      /row-level security|violates/i
    )

    // 不能把分录挂到其他租户的凭证上（触发器取不到凭证租户）
    await assert.rejects(
      asTenant(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO public.fact_gl_entry
             (tenant_id, voucher_id, voucher_no, line_no, account_code, direction, debit_amount, credit_amount)
           VALUES (1, $1, $2, 2, '1001', 'debit', 1, 0)`,
          [v1, tag]
        )
      ),
      /not found|row-level security|violates/i
    )

    const admin = await asTenant(pool, 1, async (client) => {
      await client.query(`SELECT set_config('app.user_role','super_admin',true)`)
      const vouchers = await client.query(
        `SELECT tenant_id FROM public.fact_gl_voucher WHERE voucher_no = $1 ORDER BY tenant_id`,
        [tag]
      )
      return vouchers.rows.map((row) => row.tenant_id)
    })
    assert.deepEqual(admin, [1, TENANT])
  } finally {
    await pool.query(
      `DELETE FROM public.fact_gl_voucher WHERE id = ANY($1::bigint[])`,
      [[v1, v2]]
    )
    await pool.query(`DELETE FROM public.tenants WHERE id = $1`, [TENANT])
  }
})
