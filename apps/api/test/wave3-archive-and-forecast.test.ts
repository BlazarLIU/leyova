/**
 * test/wave3-archive-and-forecast.test.ts
 *
 * Wave 3 契约：
 *   1. 过期规则自动归档且幂等，留痕到期 = max(入库, 失效) + 3 年；
 *   2. 留痕未到期禁止清理，dry-run 不删除，确认清理才写审计并删除；
 *   3. 预测沙盘样本不足返回 NOT_EVALUABLE，不输出数字；
 *   4. 情景模拟为确定性乘法模型，预算弹性显式、结果标记 isPrediction。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import {
  archiveExpiredRules,
  archiveStats,
  purgeBeyondRetention,
} from '../src/services/compliance-archive.js'
import {
  simulateForecast,
  type ForecastBaseline,
} from '../src/services/forecast-sandbox.js'

const tenantId = 1

describe('Wave 3：合规规则 3 年归档', () => {
  const pool = getPool()
  const createdIds: number[] = []
  let seq = 0

  async function insertRule(opts: { expiredDaysAgo?: number; approvedYearsAgo?: number; effectiveDaysAgo?: number }): Promise<number> {
    const externalId = `wave3-archive-${Date.now()}-${seq++}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO public.compliance_rule_snapshot
         (tenant_id, platform_code, external_id, title, category, source_url,
          content_text, content_hash, fetch_method, fetched_at, effective_at, expired_at, approved_at, risk_level)
       VALUES ($1, 'douyin', $2::varchar, $3, '通用规则', 'https://example.com/rule',
               '测试规则正文', md5($2::text), 'manual',
               now() - INTERVAL '2 years',
               $4, $5, $6, 'high')
       RETURNING id`,
      [
        tenantId,
        externalId,
        `Wave3 归档测试 ${externalId}`,
        opts.effectiveDaysAgo != null ? new Date(Date.now() - opts.effectiveDaysAgo * 86400000) : null,
        opts.expiredDaysAgo != null ? new Date(Date.now() - opts.expiredDaysAgo * 86400000) : null,
        opts.approvedYearsAgo != null ? new Date(Date.now() - opts.approvedYearsAgo * 365 * 86400000) : null,
      ],
    )
    createdIds.push(Number(rows[0].id))
    return Number(rows[0].id)
  }

  after(async () => {
    if (createdIds.length > 0) {
      await pool.query('DELETE FROM public.compliance_archive_log WHERE rule_id = ANY($1::bigint[])', [createdIds]).catch(() => undefined)
      await pool.query('DELETE FROM public.compliance_rule_snapshot WHERE id = ANY($1::bigint[])', [createdIds]).catch(() => undefined)
    }
  })

  test('过期规则归档并计算 3 年留痕，未过期规则不受影响', async () => {
    const expiredId = await insertRule({ expiredDaysAgo: 1, approvedYearsAgo: 2 })
    const activeId = await insertRule({ effectiveDaysAgo: 10 })

    const result = await withSystemRlsContext(tenantId, (client) =>
      archiveExpiredRules(client, tenantId, { operatedBy: 1 }),
    )
    assert.ok(result.archived >= 1)
    assert.ok(result.rules.some((r) => r.id === expiredId))

    const { rows } = await pool.query<any>(
      `SELECT id, archived_at, retention_until, archive_reason FROM public.compliance_rule_snapshot
        WHERE id = ANY($1::bigint[])`,
      [[expiredId, activeId]],
    )
    const expired = rows.find((r) => Number(r.id) === expiredId)!
    const active = rows.find((r) => Number(r.id) === activeId)!
    assert.ok(expired.archived_at, '过期规则必须归档')
    assert.equal(expired.archive_reason, 'expired')
    const retention = new Date(expired.retention_until).getTime()
    assert.ok(retention > Date.now() + 2.9 * 365 * 86400000, '留痕至少保留 3 年')
    assert.equal(active.archived_at, null, '未过期规则不应归档')
  })

  test('归档幂等：重复执行不重复计入', async () => {
    await insertRule({ expiredDaysAgo: 2, approvedYearsAgo: 1 })
    const first = await withSystemRlsContext(tenantId, (client) => archiveExpiredRules(client, tenantId))
    const second = await withSystemRlsContext(tenantId, (client) => archiveExpiredRules(client, tenantId))
    assert.ok(first.archived >= 1)
    // 第二轮不应再归档同一批（除非测试库还有其它过期规则），至少不报错且幂等
    assert.ok(second.archived >= 0)
    const logs = await pool.query(
      `SELECT COUNT(*)::int AS c FROM public.compliance_archive_log
        WHERE rule_id = ANY($1::bigint[]) AND action = 'archived'`,
      [createdIds],
    )
    const archivedCount = (await pool.query(
      `SELECT COUNT(*)::int AS c FROM public.compliance_rule_snapshot
        WHERE id = ANY($1::bigint[]) AND archived_at IS NOT NULL`,
      [createdIds],
    )).rows[0].c
    assert.equal(Number(logs.rows[0].c), Number(archivedCount), '每条归档规则只产生一条归档日志')
  })

  test('留痕未到期不可清理；到期后 dry-run 仅预览，确认后才删除', async () => {
    const id = await insertRule({ expiredDaysAgo: 1, approvedYearsAgo: 3 })
    await withSystemRlsContext(tenantId, (client) => archiveExpiredRules(client, tenantId))

    const early = await withSystemRlsContext(tenantId, (client) =>
      purgeBeyondRetention(client, tenantId, { dryRun: true }),
    )
    assert.ok(!early.candidates.some((c) => c.id === id), '未到期不得进入清理候选')

    await pool.query(
      `UPDATE public.compliance_rule_snapshot SET retention_until = now() - INTERVAL '1 day' WHERE id = $1`,
      [id],
    )
    const dry = await withSystemRlsContext(tenantId, (client) =>
      purgeBeyondRetention(client, tenantId, { dryRun: true }),
    )
    assert.ok(dry.candidates.some((c) => c.id === id))
    assert.equal(dry.purged, 0)

    const stillThere = await pool.query(`SELECT 1 FROM public.compliance_rule_snapshot WHERE id = $1`, [id])
    assert.equal(stillThere.rows.length, 1, 'dry-run 不能删除数据')

    const purged = await withSystemRlsContext(tenantId, (client) =>
      purgeBeyondRetention(client, tenantId, { dryRun: false, operatedBy: 1 }),
    )
    assert.ok(purged.purged >= 1)
    const gone = await pool.query(`SELECT 1 FROM public.compliance_rule_snapshot WHERE id = $1`, [id])
    assert.equal(gone.rows.length, 0)
    const log = await pool.query(
      `SELECT action FROM public.compliance_archive_log WHERE rule_id = $1 ORDER BY id DESC LIMIT 1`,
      [id],
    )
    assert.equal(log.rows[0]?.action, 'purged')
  })

  test('归档统计区分活跃/已归档/待清理', async () => {
    const stats = await withSystemRlsContext(tenantId, (client) => archiveStats(client, tenantId))
    assert.ok(stats.active >= 0)
    assert.ok(stats.archived >= 0)
    assert.ok(stats.pendingPurge >= 0)
  })
})

function baselineFixture(overrides: Partial<ForecastBaseline> = {}): ForecastBaseline {
  const days = 28
  return {
    windowDays: days,
    sessionCount: 20,
    activeDays: 10,
    totalGmv: 28000,
    totalAdSpend: 700,
    totalRefund: 2800,
    totalOrders: 400,
    totalViews: 40000,
    avgSessionGmv: 1400,
    refundRate: 0.1,
    conversionRate: 0.01,
    aov: 70,
    dailyGmvMean: 1000,
    dailyGmvStd: 100,
    history: [],
    ...overrides,
  }
}

describe('Wave 3：预测沙盘', () => {
  test('样本不足返回 NOT_EVALUABLE 且不输出任何数字', () => {
    const res = simulateForecast(baselineFixture({ sessionCount: 5, activeDays: 3 }), { budgetDeltaPct: 20 })
    assert.equal(res.gate, 'NOT_EVALUABLE')
    assert.equal(res.projectedGmv, null)
    assert.equal(res.projectedNetContribution, null)
    assert.equal(res.interval, null)
    assert.ok(res.reasons.length >= 2)
  })

  test('确定性乘法模型按预算弹性、转化、客单与加播叠加', () => {
    const res = simulateForecast(baselineFixture(), {
      budgetDeltaPct: 20,
      conversionDeltaPct: 5,
      aovDeltaPct: 2,
      extraSessions: 1,
      elasticity: 0.5,
      horizonDays: 7,
    })
    assert.equal(res.gate, 'PASS')
    // 1000 × 7 × 1.10 × 1.05 × 1.02 + 1 × 1400 = 9646? 计算见下
    const expectedGmv = 1000 * 7 * 1.1 * 1.05 * 1.02 + 1 * 1400
    assert.equal(res.projectedGmv, Math.round(expectedGmv * 100) / 100)
    const expectedAdSpend = (700 / 28) * 1.2 * 7
    assert.equal(res.projectedAdSpend, Math.round(expectedAdSpend * 100) / 100)
    const expectedNet = expectedGmv * (1 - 0.1) - expectedAdSpend
    assert.equal(res.projectedNetContribution, Math.round(expectedNet * 100) / 100)
    assert.ok(res.projectedRoas != null && res.projectedRoas > 0)
  })

  test('同输入同输出，且区间包含预测值', () => {
    const scenario = { budgetDeltaPct: 30, conversionDeltaPct: 3, aovDeltaPct: 1, extraSessions: 2, elasticity: 0.6, horizonDays: 14 }
    const a = simulateForecast(baselineFixture(), scenario)
    const b = simulateForecast(baselineFixture(), scenario)
    assert.deepEqual(a, b)
    assert.ok(a.interval)
    assert.ok(a.interval!.lower <= a.projectedGmv!)
    assert.ok(a.interval!.upper >= a.projectedGmv!)
    assert.equal(a.interval!.confidence, 0.8)
    assert.equal(a.isPrediction, true)
  })

  test('预算下调按弹性对称收缩，且结果始终标记预测性质', () => {
    const up = simulateForecast(baselineFixture(), { budgetDeltaPct: 20, elasticity: 0.5, horizonDays: 7 })
    const down = simulateForecast(baselineFixture(), { budgetDeltaPct: -20, elasticity: 0.5, horizonDays: 7 })
    assert.ok(down.projectedGmv! < up.projectedGmv!)
    assert.ok(down.projectedAdSpend! < up.projectedAdSpend!)
    assert.ok(down.assumptions.some((a) => a.key === 'elasticity'))
    assert.ok(down.assumptions.some((a) => a.value.includes('预测')))
  })

  test('越界输入被夹紧，不产生 NaN 或负区间', () => {
    const res = simulateForecast(baselineFixture(), {
      budgetDeltaPct: 999,
      conversionDeltaPct: 999,
      aovDeltaPct: -999,
      extraSessions: 999,
      elasticity: 99,
      horizonDays: 999,
    })
    assert.ok(Number.isFinite(res.projectedGmv!))
    assert.ok(Number.isFinite(res.projectedNetContribution!))
    assert.ok(res.interval!.lower >= 0)
    assert.equal(res.scenario.budgetDeltaPct, 200)
    assert.equal(res.scenario.elasticity, 1.5)
    assert.equal(res.scenario.horizonDays, 30)
    assert.equal(res.scenario.extraSessions, 30)
  })
})
