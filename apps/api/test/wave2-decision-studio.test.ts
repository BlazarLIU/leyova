/**
 * test/wave2-decision-studio.test.ts
 *
 * Wave 2 契约：
 *   1. 五类场景生成器均产出 ≥2 方案且必须包含「不做」；
 *   2. 缺失关键数值时 delta / 推荐分为 null，绝不伪造；
 *   3. 排班 / 话术 / 合规场景豁免经营成本门禁，仍可提案与审批；
 *   4. 审批后回写幂等：同一目标重复执行只写一次；
 *   5. DecisionMatrix 覆盖全部方案且推荐不由系统选定 chosen_option。
 */

import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import {
  createDecisionCase,
  getDecisionCase,
  transitionDecisionCase,
  type DecisionCaseRow,
} from '../src/services/decision-cases.js'
import {
  generateScenarioOptions,
  optionsForCase,
  type StudioScene,
} from '../src/services/decision-options.js'
import { applyDecisionWriteback, buildWritebackTargets } from '../src/services/decision-apply.js'

const tenantId = 1
const SCENES: StudioScene[] = ['schedule', 'assortment', 'script', 'ads', 'compliance']

describe('Wave 2：Decision Studio 五类方案生成器契约', () => {
  test('五个场景均产出 ≥2 方案且包含「不做」', () => {
    for (const scene of SCENES) {
      const gen = generateScenarioOptions({ scene, evidence: [] })
      assert.ok(gen.options.length >= 2, `${scene} 至少两个方案`)
      assert.ok(gen.options.some((o) => o.key === 'no_action'), `${scene} 必须包含「不做」`)
      assert.equal(gen.matrix.length, gen.options.length, `${scene} 矩阵覆盖全部方案`)
      assert.equal(gen.sceneKey.startsWith('SCENE-'), true)
    }
  })

  test('关键数值缺失时目标值与推荐分为 null，不伪造增量', () => {
    const gen = generateScenarioOptions({ scene: 'schedule', evidence: [] })
    const actionable = gen.options.filter((o) => o.key !== 'no_action')
    for (const o of actionable) {
      assert.equal(o.expectedImpact.to, null, '缺少目标/实际 GMV 时不得给出目标值')
      assert.equal(o.expectedImpact.delta, null)
    }
    assert.equal(gen.matrix.find((m) => m.optionKey === gen.options[0].key)?.score, null)
    assert.equal(gen.recommendedOptionKey, null)
    assert.ok(gen.missing.includes('目标 GMV'))
  })

  test('具备目标缺口时按份额确定性分摊，无随机数', () => {
    const input = { scene: 'schedule' as const, targetGmv: 100000, actualGmv: 80000, evidence: [] }
    const a = generateScenarioOptions(input)
    const b = generateScenarioOptions(input)
    assert.deepEqual(a.matrix, b.matrix, '同输入必须同输出')
    const aggressive = a.options.find((o) => o.strategy === 'aggressive_growth')!
    assert.equal(aggressive.expectedImpact.to, 92000, '缺口 20000 × 60% = 12000 → 92000')
  })

  test('缺口分摊符合 60% / 35% / 20% 规则', () => {
    const gen = generateScenarioOptions({ scene: 'schedule', targetGmv: 100000, actualGmv: 80000, evidence: [] })
    const byStrategy = Object.fromEntries(gen.options.map((o) => [o.strategy, o]))
    assert.equal(byStrategy.aggressive_growth.expectedImpact.to, 92000)
    assert.equal(byStrategy.steady_profit.expectedImpact.to, 87000)
    assert.equal(byStrategy.low_cost_test.expectedImpact.to, 84000)
    assert.equal(byStrategy.aggressive_growth.expectedImpact.delta, 12000)
  })

  test('合规场景不做 GMV 定量承诺且标记豁免门禁', () => {
    const gen = generateScenarioOptions({ scene: 'compliance', targetGmv: 100000, actualGmv: 80000, evidence: [] })
    assert.equal(gen.gate, 'NOT_EVALUABLE')
    assert.equal(gen.gateExempt, true)
    for (const o of gen.options) {
      assert.equal(o.expectedImpact.delta, null, '合规方案不承诺 GMV 增量')
    }
  })

  test('推荐只作提示，不会写入 chosenOption', () => {
    const gen = generateScenarioOptions({ scene: 'ads', adCost: 1000, roas: 5, budgetCap: 5000, evidence: [] })
    const options = optionsForCase(gen)
    assert.ok(options.length >= 2)
    assert.ok(options.every((o) => !('chosenOption' in o)))
  })
})

describe('Wave 2：审批后幂等回写与差异化门禁', () => {
  const pool = getPool()
  const createdCaseIds: number[] = []
  const createdScriptIds: number[] = []
  let seq = 0

  after(async () => {
    if (createdScriptIds.length > 0) {
      await pool.query('DELETE FROM public.anchor_script_templates WHERE id = ANY($1::int[])', [createdScriptIds]).catch(() => undefined)
    }
    if (createdCaseIds.length > 0) {
      await pool.query('DELETE FROM public.decision_apply_log WHERE case_id = ANY($1::bigint[])', [createdCaseIds]).catch(() => undefined)
      await pool.query('DELETE FROM public.improvement_tasks WHERE decision_case_id = ANY($1::bigint[])', [createdCaseIds]).catch(() => undefined)
      await pool.query('DELETE FROM public.decision_cases WHERE id = ANY($1::bigint[])', [createdCaseIds]).catch(() => undefined)
    }
  })

  async function createScriptCase(): Promise<DecisionCaseRow> {
    return withSystemRlsContext(tenantId, async (client) => {
      const gen = generateScenarioOptions({ scene: 'script', evidence: [] })
      const { caseRow } = await createDecisionCase(client, {
        tenantId,
        title: 'Wave2 测试：话术整改',
        problemStatement: '测试话术类决策的差异化门禁与幂等回写',
        domain: 'live',
        sceneKey: 'SCENE-SCRIPT',
        dataGateStatus: gen.gate,
        options: optionsForCase(gen),
        expectedImpact: { core_question: '测试', writeback: { content: '开场三句话术：欢迎新进直播间的朋友' } },
        riskLevel: 'R2',
        status: 'PROPOSED',
        createdByAgent: 'decision-studio',
        fingerprint: `wave2-test:${Date.now()}:${seq++}`,
      })
      createdCaseIds.push(caseRow.id)
      return caseRow
    })
  }

  test('话术场景门禁 NOT_EVALUABLE 仍可提交审批与批准', async () => {
    const caseRow = await createScriptCase()
    const res = await withSystemRlsContext(tenantId, async (client) => {
      const submitted = await transitionDecisionCase(client, tenantId, caseRow.id, 'submit', null)
      assert.equal(submitted.ok, true, submitted.ok ? '' : submitted.message)
      const approved = await transitionDecisionCase(client, tenantId, caseRow.id, 'approve', null)
      assert.equal(approved.ok, true, approved.ok ? '' : approved.message)
      return approved
    })
    assert.equal(res.caseRow.status, 'APPROVED')
  })

  test('未 select_option 时 apply 被阻断，不允许系统代选', async () => {
    const caseRow = await createScriptCase()
    await withSystemRlsContext(tenantId, async (client) => {
      await transitionDecisionCase(client, tenantId, caseRow.id, 'submit', null)
      await transitionDecisionCase(client, tenantId, caseRow.id, 'approve', null)
      const applied = await transitionDecisionCase(client, tenantId, caseRow.id, 'apply', null)
      assert.equal(applied.ok, false)
      if (!applied.ok) assert.match(applied.message, /尚未由人工选定方案/)
    })
  })

  test('同一回写目标重复执行只写一次', async () => {
    const caseRow = await createScriptCase()
    const selected = await withSystemRlsContext(tenantId, async (client) =>
      transitionDecisionCase(client, tenantId, caseRow.id, 'select_option', 1, undefined, {
        chosenOption: caseRow.options[1].key,
        reason: '人工确认：先做合规改写，保留原有直播节奏，待下一场验证转化效果后再评估是否重写。',
      }),
    )
    assert.equal(selected.ok, true)

    const targets = buildWritebackTargets(selected.ok ? selected.caseRow : caseRow)
    assert.equal(targets.length, 1)
    assert.equal(targets[0].kind, 'script')

    const first = await withSystemRlsContext(tenantId, async (client) =>
      applyDecisionWriteback(client, tenantId, selected.ok ? selected.caseRow : caseRow, 1),
    )
    assert.equal(first.applied, 1)

    const second = await withSystemRlsContext(tenantId, async (client) =>
      applyDecisionWriteback(client, tenantId, selected.ok ? selected.caseRow : caseRow, 1),
    )
    assert.equal(second.applied, 0)
    assert.equal(second.details[0].status, 'already_applied')

    const rows = await pool.query(
      `SELECT id FROM public.anchor_script_templates WHERE title LIKE 'Wave2 测试%' ORDER BY id DESC LIMIT 5`,
    )
    for (const r of rows.rows) createdScriptIds.push(Number(r.id))
    assert.ok(rows.rows.length >= 1)
  })

  test('apply 状态流转到 EXECUTING 且只创建一条改善任务', async () => {
    const caseRow = await createScriptCase()
    await withSystemRlsContext(tenantId, async (client) => {
      await transitionDecisionCase(client, tenantId, caseRow.id, 'select_option', 1, undefined, {
        chosenOption: caseRow.options[0].key,
        reason: '人工确认：选择全量重写方案，并在本场结束前完成主播培训与话术走查。',
      })
      await transitionDecisionCase(client, tenantId, caseRow.id, 'submit', null)
      await transitionDecisionCase(client, tenantId, caseRow.id, 'approve', null)
      const applied = await transitionDecisionCase(client, tenantId, caseRow.id, 'apply', null)
      assert.equal(applied.ok, true, applied.ok ? '' : applied.message)
      if (applied.ok) assert.equal(applied.caseRow.status, 'EXECUTING')
      const tasks = await client.query(
        `SELECT COUNT(*)::int AS c FROM public.improvement_tasks WHERE decision_case_id = $1`,
        [caseRow.id],
      )
      assert.equal(Number(tasks.rows[0].c), 1)
      const reloaded = await getDecisionCase(client, tenantId, caseRow.id)
      assert.equal(reloaded?.status, 'EXECUTING')
    })
  })
})
