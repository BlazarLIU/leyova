import test from 'node:test'
import assert from 'node:assert/strict'
import type { PoolClient } from 'pg'
import { getPool } from '../src/lib/db.js'

/**
 * 合规规则三表的租户隔离：
 * - 同一平台、同一 external_id/content_hash 在两个租户下可以并存；
 * - 租户 2 只能看到自己的快照/变更/风险评估；
 * - 租户 2 不能写入 tenant_id=1 的快照（WITH CHECK 拒绝）；
 * - super_admin 可以跨租户看到两条。
 */

const TENANT = 9901
const PLATFORM = 'douyin'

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
      `SELECT set_config('app.user_id','9001',true),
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

test('合规规则快照/变更/风险评估按租户隔离', async () => {
  const pool = getPool()
  const tag = `rls-${Date.now()}`
  const hash = `h-${tag}`

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'RLS Test', $2)
     ON CONFLICT (id) DO NOTHING`,
    [TENANT, `rls-test-${TENANT}`]
  )

  const insertSnapshot = async (tenantId: number) =>
    (
      await pool.query<{ id: number }>(
        `INSERT INTO public.compliance_rule_snapshot
           (tenant_id, platform_code, external_id, title, source_url, content_text, content_hash)
         VALUES ($1, $2, $3, $4, 'https://example.com/rule', '规则正文', $5)
         RETURNING id`,
        [tenantId, PLATFORM, tag, `规则-${tenantId}`, hash]
      )
    ).rows[0].id

  const s1 = await insertSnapshot(1)
  const s2 = await insertSnapshot(TENANT)

  const insertChange = async (tenantId: number, snapshotId: number) =>
    (
      await pool.query<{ id: number }>(
        `INSERT INTO public.compliance_rule_change
           (tenant_id, snapshot_id, platform_code, external_id, change_type)
         VALUES ($1, $2, $3, $4, 'new')
         RETURNING id`,
        [tenantId, snapshotId, PLATFORM, tag]
      )
    ).rows[0].id

  const c1 = await insertChange(1, s1)
  const c2 = await insertChange(TENANT, s2)

  const insertAssessment = async (tenantId: number, changeId: number) =>
    pool.query(
      `INSERT INTO public.compliance_risk_assessment
         (tenant_id, change_id, risk_summary, operational_impact)
       VALUES ($1, $2, '风险摘要', '运营影响')`,
      [tenantId, changeId]
    )

  await insertAssessment(1, c1)
  await insertAssessment(TENANT, c2)

  try {
    const own = await asTenant(pool, TENANT, async (client) => {
      const snapshot = await client.query(
        `SELECT tenant_id FROM public.compliance_rule_snapshot WHERE external_id = $1`,
        [tag]
      )
      const change = await client.query(
        `SELECT tenant_id FROM public.compliance_rule_change WHERE external_id = $1`,
        [tag]
      )
      const assessment = await client.query(
        `SELECT tenant_id FROM public.compliance_risk_assessment WHERE tenant_id = $1`,
        [TENANT]
      )
      return {
        snapshot: snapshot.rows.map((row) => row.tenant_id),
        change: change.rows.map((row) => row.tenant_id),
        assessment: assessment.rows.map((row) => row.tenant_id),
      }
    })

    assert.deepEqual(own.snapshot, [TENANT])
    assert.deepEqual(own.change, [TENANT])
    assert.deepEqual(own.assessment, [TENANT])

    // 租户 2 不能写入 tenant_id=1 的记录
    await assert.rejects(
      asTenant(pool, TENANT, (client) =>
        client.query(
          `INSERT INTO public.compliance_rule_snapshot
             (tenant_id, platform_code, external_id, title, source_url, content_text, content_hash)
           VALUES (1, $1, $2, 'cross-tenant', 'https://example.com/x', 'x', 'x')`,
          [PLATFORM, `${tag}-cross`]
        )
      ),
      /row-level security|violates/i
    )

    // super_admin 可跨租户查看
    const admin = await asTenant(pool, 1, async (client) => {
      await client.query(`SELECT set_config('app.user_role','super_admin',true)`)
      const snapshot = await client.query(
        `SELECT tenant_id FROM public.compliance_rule_snapshot WHERE external_id = $1 ORDER BY tenant_id`,
        [tag]
      )
      return snapshot.rows.map((row) => row.tenant_id)
    })
    assert.deepEqual(admin, [1, TENANT])
  } finally {
    await pool.query(
      `DELETE FROM public.compliance_risk_assessment WHERE change_id = ANY($1::int[])`,
      [[c1, c2]]
    )
    await pool.query(
      `DELETE FROM public.compliance_rule_change WHERE id = ANY($1::int[])`,
      [[c1, c2]]
    )
    await pool.query(
      `DELETE FROM public.compliance_rule_snapshot WHERE id = ANY($1::int[])`,
      [[s1, s2]]
    )
    await pool.query(`DELETE FROM public.tenants WHERE id = $1`, [TENANT])
  }
})
