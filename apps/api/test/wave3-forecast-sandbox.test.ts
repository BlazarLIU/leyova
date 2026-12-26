/**
 * test/wave3-forecast-sandbox.test.ts
 *
 * 预测沙盘专项单元测试：
 *   1. 基线聚合：平台过滤、日期零填充、均值/波动率、窗口夹紧；
 *   2. 情景模拟：零消耗、零基线、弹性为 0、加播与预测窗口缩放；
 *   3. 预设与默认值：三档预设结构稳定。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import {
  DEFAULT_SCENARIO,
  PRESET_SCENARIOS,
  loadForecastBaseline,
  simulateForecast,
  type ForecastBaseline,
} from '../src/services/forecast-sandbox.js'

const tenantId = 1
const TEST_PLATFORM = 'wave3test'

function fixture(overrides: Partial<ForecastBaseline> = {}): ForecastBaseline {
  return {
    windowDays: 28,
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

describe('预测沙盘：基线聚合（真实库）', () => {
  const pool = getPool()
  const insertedIds: number[] = []

  after(async () => {
    await pool.query('DELETE FROM public.live_sessions WHERE platform_code = $1', [TEST_PLATFORM]).catch(() => undefined)
    await pool.query('DELETE FROM public.system_platform_configs WHERE platform_code = $1', [TEST_PLATFORM]).catch(() => undefined)
  })

  test('按平台过滤并聚合近 14 天完成场次', async () => {
    // 独立测试平台，避免与种子/其它测试场次混算
    await pool.query(
      `INSERT INTO public.system_platform_configs (platform_code, platform_name, category)
       VALUES ($1, 'Wave3 测试平台', 'ecommerce')
       ON CONFLICT (platform_code) DO NOTHING`,
      [TEST_PLATFORM],
    )
    for (let i = 1; i <= 10; i++) {
      const id = 880000 + i
      const { rows } = await pool.query<{ id: number }>(
        `INSERT INTO public.live_sessions
           (id, title, date, status, gmv, orders, views, return_amount, ad_cost, platform_code, data_source)
         VALUES ($1, $2, CURRENT_DATE - $3::int, 'completed', 1000, 10, 1000, 100, 25, $4, 'manual_upload')
         RETURNING id`,
        [id, `Wave3 沙盘基线 ${i}`, i, TEST_PLATFORM],
      )
      insertedIds.push(Number(rows[0].id))
    }

    const baseline = await withSystemRlsContext(tenantId, (client) =>
      loadForecastBaseline(client, 14, TEST_PLATFORM),
    )

    assert.equal(baseline.windowDays, 14)
    assert.equal(baseline.sessionCount, 10)
    assert.equal(baseline.activeDays, 10)
    assert.equal(baseline.totalGmv, 10000)
    assert.equal(baseline.totalAdSpend, 250)
    assert.equal(baseline.totalRefund, 1000)
    assert.equal(baseline.totalOrders, 100)
    assert.equal(baseline.totalViews, 10000)
    assert.equal(baseline.avgSessionGmv, 1000)
    assert.equal(baseline.refundRate, 0.1)
    assert.equal(baseline.conversionRate, 0.01)
    assert.equal(baseline.aov, 100)
    assert.equal(baseline.dailyGmvMean, Math.round((10000 / 14) * 100) / 100)
    assert.ok(baseline.dailyGmvStd > 0, '含零经营日时波动率必须为正')
  })

  test('历史序列按自然日零填充，禁止跳日', async () => {
    const baseline = await withSystemRlsContext(tenantId, (client) =>
      loadForecastBaseline(client, 14, TEST_PLATFORM),
    )
    assert.equal(baseline.history.length, 14)
    const zeroDays = baseline.history.filter((h) => h.gmv === 0)
    assert.equal(zeroDays.length, 4, '14 天窗口中 4 天无场次应补 0 且计入波动率')
    for (let i = 1; i < baseline.history.length; i++) {
      const prev = new Date(`${baseline.history[i - 1].date}T00:00:00Z`).getTime()
      const cur = new Date(`${baseline.history[i].date}T00:00:00Z`).getTime()
      assert.equal(cur - prev, 86400000, '历史日期必须连续')
    }
  })

  test('窗口参数被夹紧到 7~90 天', async () => {
    const tooShort = await withSystemRlsContext(tenantId, (client) =>
      loadForecastBaseline(client, 3, TEST_PLATFORM),
    )
    const tooLong = await withSystemRlsContext(tenantId, (client) =>
      loadForecastBaseline(client, 365, TEST_PLATFORM),
    )
    assert.equal(tooShort.windowDays, 7)
    assert.equal(tooShort.history.length, 7)
    assert.equal(tooLong.windowDays, 90)
    assert.equal(tooLong.history.length, 90)
  })

  test('不存在的平台返回空基线而不是伪造均值', async () => {
    const baseline = await withSystemRlsContext(tenantId, (client) =>
      loadForecastBaseline(client, 14, 'wave3-no-data'),
    )
    assert.equal(baseline.sessionCount, 0)
    assert.equal(baseline.totalGmv, 0)
    assert.equal(baseline.dailyGmvMean, 0)
    assert.equal(baseline.dailyGmvStd, 0)
    assert.equal(baseline.history.length, 14)
  })
})

describe('预测沙盘：情景模拟边界', () => {
  test('投流消耗为 0 时 ROAS 为 null，不返回 Infinity', () => {
    const res = simulateForecast(fixture({ totalAdSpend: 0 }), { budgetDeltaPct: 0, horizonDays: 7 })
    assert.equal(res.gate, 'PASS')
    assert.equal(res.projectedAdSpend, 0)
    assert.equal(res.projectedRoas, null)
    assert.ok(Number.isFinite(res.projectedNetContribution!))
  })

  test('零成交基线时所有金额为 0，且不出现 NaN', () => {
    const res = simulateForecast(
      fixture({ totalGmv: 0, totalAdSpend: 0, totalRefund: 0, totalOrders: 0, dailyGmvMean: 0, dailyGmvStd: 0, avgSessionGmv: 0 }),
      { budgetDeltaPct: 20, conversionDeltaPct: 10, aovDeltaPct: 5, horizonDays: 7 },
    )
    assert.equal(res.projectedGmv, 0)
    assert.equal(res.projectedNetContribution, 0)
    assert.equal(res.interval?.lower, 0)
    assert.equal(res.interval?.upper, 0)
  })

  test('弹性为 0 时预算变化只影响消耗，不影响 GMV', () => {
    const base = simulateForecast(fixture(), { budgetDeltaPct: 0, elasticity: 0, horizonDays: 7 })
    const more = simulateForecast(fixture(), { budgetDeltaPct: 50, elasticity: 0, horizonDays: 7 })
    assert.equal(more.projectedGmv, base.projectedGmv)
    assert.ok(more.projectedAdSpend! > base.projectedAdSpend!)
  })

  test('加播场次按平均场次 GMV 线性叠加', () => {
    const noExtra = simulateForecast(fixture(), { extraSessions: 0, horizonDays: 7, budgetDeltaPct: 0, conversionDeltaPct: 0, aovDeltaPct: 0 })
    const withExtra = simulateForecast(fixture(), { extraSessions: 2, horizonDays: 7, budgetDeltaPct: 0, conversionDeltaPct: 0, aovDeltaPct: 0 })
    assert.equal(withExtra.projectedGmv! - noExtra.projectedGmv!, 2 * 1400)
  })

  test('预测窗口翻倍时 GMV 近似翻倍，区间按 sqrt(2) 扩张', () => {
    const seven = simulateForecast(fixture(), { horizonDays: 7, extraSessions: 0 })
    const fourteen = simulateForecast(fixture(), { horizonDays: 14, extraSessions: 0 })
    assert.equal(fourteen.projectedGmv, Math.round(seven.projectedGmv! * 2 * 100) / 100)
    const sevenWidth = seven.interval!.upper - seven.interval!.lower
    const fourteenWidth = fourteen.interval!.upper - fourteen.interval!.lower
    const ratio = fourteenWidth / sevenWidth
    assert.ok(Math.abs(ratio - Math.SQRT2) < 0.01, `区间扩张应接近 sqrt(2)，实际 ${ratio}`)
  })
})

describe('预测沙盘：默认值与预设', () => {
  test('默认情景不含激进假设', () => {
    assert.equal(DEFAULT_SCENARIO.budgetDeltaPct, 0)
    assert.equal(DEFAULT_SCENARIO.conversionDeltaPct, 0)
    assert.equal(DEFAULT_SCENARIO.aovDeltaPct, 0)
    assert.equal(DEFAULT_SCENARIO.extraSessions, 0)
    assert.equal(DEFAULT_SCENARIO.horizonDays, 7)
    assert.ok(DEFAULT_SCENARIO.elasticity > 0)
  })

  test('三档预设键唯一且力度递增', () => {
    assert.equal(PRESET_SCENARIOS.length, 3)
    const keys = new Set(PRESET_SCENARIOS.map((p) => p.key))
    assert.equal(keys.size, 3)
    const budgets = PRESET_SCENARIOS.map((p) => p.scenario.budgetDeltaPct)
    assert.deepEqual(budgets, [...budgets].sort((a, b) => a - b))
    for (const preset of PRESET_SCENARIOS) {
      assert.ok(preset.label.length > 0)
      assert.equal(preset.scenario.horizonDays, 7)
    }
  })
})
