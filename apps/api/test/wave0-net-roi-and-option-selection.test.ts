/**
 * test/wave0-net-roi-and-option-selection.test.ts
 *
 * Wave 0 底座契约：
 *   1. 净利底座 v_net_roi_daily → semantic-layer net_roi 可计算且可溯源；
 *   2. 决策案创建不再预选方案，chosen_option 只能由人工 select_option 写入；
 *   3. select_option 必须填写 >=20 字理由，未选案前 apply 被阻断。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import { queryMetric } from '../src/ai/semantic-layer.js'
import {
  createDecisionCase,
  evaluateDecisionGates,
  getDecisionCase,
  transitionDecisionCase,
} from '../src/services/decision-cases.js'

describe('Wave 0：净利底座与决策选案契约', () => {
  const pool = getPool()
  const tenantId = 1
  const caseIds: number[] = []

  after(async () => {
    if (caseIds.length > 0) {
      await pool.query('DELETE FROM public.decision_cases WHERE id = ANY($1::bigint[])', [caseIds]).catch(() => undefined)
    }
  })

  test('net_roi / net_profit 在成本覆盖完整时可计算', async () => {
    await withSystemRlsContext(tenantId, async (client) => {
      const { rows: dRows } = await client.query<{ yesterday: string }>(
        `SELECT to_char(CURRENT_DATE - 1, 'YYYY-MM-DD') AS yesterday`,
      )
      const yesterday = dRows[0].yesterday
      const res = await queryMetric(
        {
          metrics: ['net_roi', 'net_profit', 'cost_coverage_rate'],
          timeRange: { from: yesterday, to: yesterday },
          granularity: 'total',
        },
        null,
        client,
      )
      const row = res.rows[0]
      assert.ok(row, '应返回聚合行')
      assert.equal(Number(row.net_roi), 5, '净利 ROI = 5000 / 1000 = 5')
      assert.equal(Number(row.net_profit), 5000)
      assert.equal(Number(row.cost_coverage_rate), 100, '夹具成本覆盖完整')
      assert.equal(res.sourceTable, 'v_net_roi_daily')
    })
  })

  test('区间内存在未覆盖成本日时 net_roi 保持 NULL，不做部分成本伪造', async () => {
    await withSystemRlsContext(tenantId, async (client) => {
      const { rows: dRows } = await client.query<{ yesterday: string; range_start: string }>(
        `SELECT to_char(CURRENT_DATE - 1, 'YYYY-MM-DD') AS yesterday,
                to_char(CURRENT_DATE - 30, 'YYYY-MM-DD') AS range_start`,
      )
      const { yesterday, range_start: rangeStart } = dRows[0]
      const res = await queryMetric(
        {
          metrics: ['net_roi', 'cost_coverage_rate'],
          timeRange: { from: rangeStart, to: yesterday },
          granularity: 'total',
        },
        null,
        client,
      )
      const row = res.rows[0]
      assert.ok(row, '应返回聚合行')
      assert.equal(row.net_roi, null, '存在未覆盖成本日时必须返回 NULL')
      assert.ok(Number(row.cost_coverage_rate) < 100, '成本覆盖率应小于 100%')
    })
  })

  test('成本覆盖不足时 net_roi 返回 NULL 而不是伪造数值', async () => {
    await withSystemRlsContext(tenantId, async (client) => {
      const res = await queryMetric(
        {
          metrics: ['net_roi'],
          timeRange: { from: '2020-01-01', to: '2020-01-02' },
          granularity: 'total',
        },
        null,
        client,
      )
      // 无数据时聚合为 NULL / 空行均视为「不可评估」
      const value = res.rows[0]?.net_roi
      assert.ok(value === null || value === undefined, '无成本覆盖时禁止输出净利 ROI')
    })
  })

  test('非经济类决策不被广告费/成本门禁硬性阻断', async () => {
    await withSystemRlsContext(tenantId, async (client) => {
      const created = await createDecisionCase(client, {
        tenantId,
        title: '排班类决策门禁差异化测试',
        problemStatement: '【事实】下周主播排班存在空档',
        domain: 'live',
        evidence: [{ metricCode: 'schedule_gap', metricName: '排班空档', value: 1 }],
        options: [
          { key: 'reschedule', label: '调整排班', riskLevel: 'R1' },
          { key: 'no_action', label: '不做', riskLevel: 'R0' },
        ],
        expectedImpact: {},
        status: 'INVESTIGATING',
      })
      caseIds.push(created.caseRow.id)
      const res = await evaluateDecisionGates(client, tenantId, created.caseRow.id)
      assert.equal(res.canPropose, true, '排班类决策不应被成本门禁硬性阻断')
      const economicGates = res.gates.filter((g) =>
        ['ad_spend', 'unit_cost', 'session_cost', 'order_attribution'].includes(g.checkItem),
      )
      assert.ok(economicGates.every((g) => g.gateTier === 'GATE_3_EXTENDED'), '经济类门禁应降级为扩展提示')
    })
  })

  test('创建决策案不预选方案；select_option 需理由且未选案禁止 apply', async () => {
    await withSystemRlsContext(tenantId, async (client) => {
      const created = await createDecisionCase(client, {
        tenantId,
        title: 'Wave0 选案契约测试',
        problemStatement: '【事实】测试数据口径',
        domain: 'live',
        evidence: [{ metricCode: 'gmv', metricName: 'GMV', value: 1000 }],
        options: [
          { key: 'execute', label: '执行方案', riskLevel: 'R2' },
          { key: 'no_action', label: '不做', riskLevel: 'R0' },
        ],
        chosenOption: 'execute',
        expectedImpact: {},
        status: 'INVESTIGATING',
        dataGateStatus: 'PASS',
      } as any)
      caseIds.push(created.caseRow.id)
      assert.equal(created.caseRow.chosenOption, null, '创建时不得写入 chosen_option')

      const earlyApply = await transitionDecisionCase(client, tenantId, created.caseRow.id, 'apply', 1)
      assert.equal(earlyApply.ok, false)

      const proposed = await transitionDecisionCase(client, tenantId, created.caseRow.id, 'propose', 1)
      assert.equal(proposed.ok, true, '数据 Gate PASS 时应允许进入方案比选')

      const shortReason = await transitionDecisionCase(client, tenantId, created.caseRow.id, 'select_option', 1, undefined, {
        chosenOption: 'execute',
        reason: '太短',
      })
      assert.equal(shortReason.ok, false)
      assert.match((shortReason as any).message, /20 字/)

      const selected = await transitionDecisionCase(client, tenantId, created.caseRow.id, 'select_option', 1, undefined, {
        chosenOption: 'execute',
        reason: '基于近 7 天投放数据与成本覆盖情况，选择执行方案以修复当前差额',
      })
      assert.equal(selected.ok, true)
      assert.equal((selected as any).caseRow.chosenOption, 'execute')
      assert.equal((selected as any).caseRow.status, 'PROPOSED')

      const reloaded = await getDecisionCase(client, tenantId, created.caseRow.id)
      assert.ok(reloaded?.optionSelectedAt, '应记录选案时间')
    })
  })
})
