import test from 'node:test'
import assert from 'node:assert/strict'
import { getPool } from '../src/lib/db.js'
import { createDecisionCase, evaluateDecisionGates } from '../src/services/decision-cases.js'

const TENANT = 9907

test('决策门禁：无证据 fail-closed，调用方不能伪造 PASS', async () => {
  const pool = getPool()
  const tag = `gate-${Date.now()}`

  await pool.query(
    `INSERT INTO public.tenants (id, name, slug) VALUES ($1, 'Gate Test', $2)
     ON CONFLICT (id) DO NOTHING`,
    [TENANT, `gate-test-${TENANT}`]
  )

  const created = await createDecisionCase(pool, {
    tenantId: TENANT,
    title: `门禁测试 ${tag}`,
    problemStatement: '验证无证据不能 PASS',
    domain: 'live',
    evidence: [],
    options: [
      { key: 'a', label: '方案 A' },
      { key: 'b', label: '方案 B' },
    ],
    expectedImpact: {},
    dataGateStatus: 'PASS',
    sceneKey: 'SCENE-SCHEDULE',
  })

  const caseId = created.caseRow.id
  try {
    assert.equal(created.caseRow.dataGateStatus, 'NOT_EVALUABLE')

    const empty = await evaluateDecisionGates(pool, TENANT, caseId)
    assert.equal(empty.overallStatus, 'FAIL')
    const evidenceGate = empty.gates.find((g) => g.checkItem === 'evidence_ready')
    assert.equal(evidenceGate?.gateTier, 'GATE_1_HARD')
    assert.equal(evidenceGate?.status, 'FAIL')

    // 补上证据后，排班场景不再被经济门禁阻断
    await pool.query(
      `UPDATE public.decision_cases
          SET evidence = '[{"id":"e1","label":"GMV","value":1000}]'::jsonb
        WHERE tenant_id = $1 AND id = $2`,
      [TENANT, caseId]
    )
    const withEvidence = await evaluateDecisionGates(pool, TENANT, caseId, 'SCENE-SCHEDULE')
    assert.equal(withEvidence.overallStatus, 'PASS')

    // 投流场景即使有证据，缺广告消耗也必须 FAIL
    await pool.query(
      `UPDATE public.decision_cases
          SET domain = 'ads', scene_key = 'SCENE-ADS'
        WHERE tenant_id = $1 AND id = $2`,
      [TENANT, caseId]
    )
    const ads = await evaluateDecisionGates(pool, TENANT, caseId)
    assert.equal(ads.overallStatus, 'FAIL')
    const adGate = ads.gates.find((g) => g.checkItem === 'ad_spend')
    assert.equal(adGate?.gateTier, 'GATE_1_HARD')
    assert.equal(adGate?.status, 'FAIL')
  } finally {
    await pool.query(`DELETE FROM public.decision_cases WHERE tenant_id = $1 AND id = $2`, [TENANT, caseId])
    await pool.query(`DELETE FROM public.tenants WHERE id = $1`, [TENANT])
  }
})
