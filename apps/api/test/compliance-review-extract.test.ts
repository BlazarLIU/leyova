import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../src/lib/db.js'

test('合规复核日志允许 extract 动作', async () => {
  const pool = getPool()
  const tag = `extract-${Date.now()}`

  const item = await pool.query<{ id: number }>(
    `INSERT INTO public.compliance_ingest_item (tenant_id, platform_code, external_id, title, content_hash)
     VALUES (1, 'douyin', $1, $2, $3) RETURNING id`,
    [tag, `提取动作测试 ${tag}`, tag]
  )
  const itemId = item.rows[0].id

  try {
    const log = await pool.query(
      `INSERT INTO public.compliance_review_log (tenant_id, ingest_item_id, action)
       VALUES (1, $1, 'extract') RETURNING id`,
      [itemId]
    )
    assert.equal(log.rowCount, 1)

    const def = await pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conname = 'compliance_review_log_action_check'`
    )
    assert.match(def.rows[0].def, /extract/)
  } finally {
    await pool.query(`DELETE FROM public.compliance_review_log WHERE ingest_item_id = $1`, [itemId])
    await pool.query(`DELETE FROM public.compliance_ingest_item WHERE id = $1`, [itemId])
  }
})
