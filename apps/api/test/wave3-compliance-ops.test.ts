/**
 * test/wave3-compliance-ops.test.ts
 *
 * P1 页面契约：巡检健康记录与类目订阅。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../src/lib/db.js'
import {
  deleteSubscription,
  listScanRuns,
  listSubscriptions,
  setSubscriptionEnabled,
  upsertSubscription,
} from '../src/services/compliance-ops.js'

const tenantId = 1
const pool = getPool()
const runIds: number[] = []
const scopeKey = `wave3-ops-${Date.now()}`

describe('P1：巡检健康', () => {
  after(async () => {
    if (runIds.length > 0) {
      await pool.query(`DELETE FROM public.compliance_scan_run WHERE id = ANY($1::int[])`, [runIds]).catch(() => undefined)
    }
  })

  test('按租户返回巡检记录、耗时与健康汇总', async () => {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO public.compliance_scan_run
         (tenant_id, platform_code, status, fetched_count, new_count, changed_count,
          skipped_expired, error, started_at, finished_at)
       VALUES ($1, 'douyin', 'success', 12, 2, 1, 9, '', now() - interval '2 minutes', now() - interval '1 minute')
       RETURNING id`,
      [tenantId],
    )
    runIds.push(Number(rows[0].id))

    const data = await listScanRuns(pool, tenantId, 50)
    const item = data.items.find((r) => r.id === Number(rows[0].id))
    assert.ok(item)
    assert.equal(item!.platformCode, 'douyin')
    assert.equal(item!.fetchedCount, 12)
    assert.equal(item!.newCount, 2)
    assert.equal(item!.changedCount, 1)
    assert.equal(item!.skippedCount, 9)
    assert.ok((item!.durationMs ?? 0) >= 55000, '耗时应约为 60 秒')
    assert.ok(data.health.todayRuns >= 1)
    assert.ok(data.health.lastSuccessAt)
  })
})

describe('P1：类目订阅', () => {
  let id = 0

  after(async () => {
    if (id) {
      await pool.query(`DELETE FROM public.compliance_subscription WHERE id = $1`, [id]).catch(() => undefined)
    }
    await pool.query(`DELETE FROM public.compliance_subscription WHERE tenant_id = $1 AND scope_key = $2`, [tenantId, scopeKey]).catch(() => undefined)
  })

  test('同一范围 + 类目幂等 upsert，可启停与删除', async () => {
    const first = await upsertSubscription(pool, tenantId, {
      scopeType: 'role',
      scopeKey,
      categoryCode: 'beauty',
      isEnabled: true,
    })
    id = first.id

    const second = await upsertSubscription(pool, tenantId, {
      scopeType: 'role',
      scopeKey,
      categoryCode: 'beauty',
      isEnabled: false,
    })
    assert.equal(second.id, first.id, '同键订阅必须复用同一行')
    assert.equal(second.isEnabled, false)

    const list = await listSubscriptions(pool, tenantId)
    assert.equal(list.filter((s) => s.scopeKey === scopeKey).length, 1)

    const enabled = await setSubscriptionEnabled(pool, tenantId, id, true)
    assert.equal(enabled?.isEnabled, true)

    assert.equal(await deleteSubscription(pool, tenantId, id), true)
    id = 0
    assert.equal(await deleteSubscription(pool, tenantId, id), false)
  })
})
