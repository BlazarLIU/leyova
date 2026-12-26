/**
 * P2 架构完善测试（Workflow DSL + LLM-as-Judge）：
 *   1. Workflow 白名单校验（禁止未知字段 / 原型链注入 / 超深嵌套 / 重复 ID）；
 *   2. Builtin 配方有效性验证 + parallel / if / route / hitl_gate 受控执行与 DoomLoop 协同；
 *   3. LLM-as-Judge 离线评测集全绿、幻觉数值否决及合规红线阻断。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  BUILTIN_WORKFLOWS,
  deleteCustomWorkflow,
  evaluateWorkflowCondition,
  executeWorkflow,
  getWorkflowDefinition,
  listAllWorkflows,
  listBuiltinWorkflows,
  upsertCustomWorkflow,
  validateWorkflowDefinition,
  type WorkflowDefinition,
} from '../../src/ai/workflows/workflow-dsl.js'
import { evaluateResponseWithJudge } from '../../src/ai/eval/judge.js'
import { runOfflineEvalSuite } from '../../src/ai/eval/cases.js'
import type { DbExecutor } from '../../src/lib/db.js'

describe('P2-1：声明式受限 Workflow 组合子 DSL', () => {
  test('内置配方全部通过白名单与深度校验', () => {
    const list = listBuiltinWorkflows()
    assert.ok(list.length >= 2)
    for (const def of Object.values(BUILTIN_WORKFLOWS)) {
      const check = validateWorkflowDefinition(def)
      assert.equal(check.valid, true, `配方 ${def.key} 校验失败: ${check.errors.join('; ')}`)
    }
  })

  test('拒绝未知字段、原型链路径、超深嵌套与重复节点 ID', () => {
    const unknownKey = validateWorkflowDefinition({
      key: 'bad_wf',
      name: 'Bad',
      steps: [{ type: 'tool', id: 's1', tool: 'get_compliance_rules', evilExec: 'rm -rf' }],
    })
    assert.equal(unknownKey.valid, false)
    assert.match(unknownKey.errors[0] || '', /不允许的字段/)

    const protoPath = validateWorkflowDefinition({
      key: 'proto_wf',
      name: 'Proto',
      steps: [
        {
          type: 'if',
          id: 'i1',
          condition: { field: '__proto__.polluted', op: 'exists' },
          then: [{ type: 'tool', id: 't1', tool: 'get_compliance_rules' }],
        },
      ],
    })
    assert.equal(protoPath.valid, false)
    assert.match(protoPath.errors.join(' '), /禁用路径段/)

    const dupIds = validateWorkflowDefinition({
      key: 'dup_wf',
      name: 'Dup',
      steps: [
        { type: 'tool', id: 'same_id', tool: 'get_compliance_rules' },
        { type: 'hitl_gate', id: 'same_id', reason: '审批' },
      ],
    })
    assert.equal(dupIds.valid, false)
    assert.match(dupIds.errors.join(' '), /重复/)
  })

  test('evaluateWorkflowCondition 与 executeWorkflow 执行 parallel / if / route / hitl_gate 及 DoomLoop 去重', async () => {
    assert.equal(
      evaluateWorkflowCondition({ field: 'alerts.rowCount', op: 'gt', value: 0 }, { alerts: { rowCount: 2 } }),
      true
    )
    assert.equal(
      evaluateWorkflowCondition({ field: '__proto__.x', op: 'exists' }, {}),
      false
    )

    let sqlCalls = 0
    const fakeDb = {
      query: async (sql: string) => {
        if (sql.includes('current_setting')) return { rows: [{ tenant_id: 1 }] }
        if (sql.includes('ai_tool_policy')) return { rows: [] }
        sqlCalls += 1
        return {
          rows: [
            {
              rule_code: 'C01',
              title: '直播间禁止绝对化用语',
              severity: 'high',
              platform_code: 'douyin',
            },
          ],
        }
      },
    } as unknown as DbExecutor

    const wf: WorkflowDefinition = {
      key: 'test_flow',
      name: '测试工作流',
      description: '验证分支与审批门禁',
      version: '1.0.0',
      steps: [
        {
          type: 'parallel',
          id: 'p1',
          concurrency: 2,
          steps: [
            { type: 'tool', id: 'c1', tool: 'get_compliance_rules', args: { limit: 5 } },
          ],
        },
        // 与上一步若同参连续重复会被 DoomLoop 拦截或跳过；此处验证条件分支 + 路由 + HITL
        {
          type: 'if',
          id: 'check_c1',
          condition: { field: 'c1.rowCount', op: 'gte', value: 1 },
          then: [
            {
              type: 'route',
              id: 'route_mode',
              key: 'c1.rowCount',
              branches: {
                '1': [{ type: 'hitl_gate', id: 'gate1', riskTier: 'R2', reason: '需人工复核放行' }],
              },
            },
          ],
        },
      ],
    }

    const res = await executeWorkflow(wf, {
      db: fakeDb,
      tenantId: 1,
      role: 'ops_staff',
    })
    assert.equal(res.status, 'pending_approval')
    assert.equal(res.steps.length, 1)
    assert.equal(res.hitl.length, 1)
    assert.equal(res.hitl[0].riskTier, 'R2')
    assert.equal(res.verification.passed, true)
    assert.equal(sqlCalls, 1)
  })

  test('自定义工作流持久化：白名单校验 + upsert + listAllWorkflows + getWorkflowDefinition + delete', async () => {
    const store = new Map<string, WorkflowDefinition>()
    const mockDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('INSERT INTO public.ai_workflows')) {
          const [tenantId, key, , , , defJson] = params as [number, string, string, string, string, string]
          store.set(`${tenantId}:${key}`, JSON.parse(defJson))
          return { rows: [] }
        }
        if (sql.includes('DELETE FROM public.ai_workflows')) {
          const [tenantId, key] = params as [number, string]
          const deleted = store.delete(`${tenantId}:${key}`)
          return { rowCount: deleted ? 1 : 0, rows: [] }
        }
        if (sql.includes('FROM public.ai_workflows') && sql.includes('workflow_key = $2')) {
          const [tenantId, key] = params as [number, string]
          const found = store.get(`${tenantId}:${key}`)
          return { rows: found ? [{ definition: found }] : [] }
        }
        if (sql.includes('FROM public.ai_workflows')) {
          const [tenantId] = params as [number]
          const rows = Array.from(store.entries())
            .filter(([k]) => k.startsWith(`${tenantId}:`))
            .map(([, def]) => ({
              workflow_key: def.key,
              name: def.name,
              description: def.description,
              version: def.version,
              definition: def,
            }))
          return { rows }
        }
        return { rows: [] }
      },
    } as unknown as DbExecutor

    await assert.rejects(
      () => upsertCustomWorkflow(mockDb, 1, { key: 'bad', name: 'Bad', steps: [], extraField: 1 }, 1),
      /校验失败/
    )

    const saved = await upsertCustomWorkflow(
      mockDb,
      1,
      {
        key: 'custom_test_patrol',
        name: '自定义巡检',
        description: '验证落库',
        version: '1.0.0',
        steps: [{ type: 'hitl_gate', id: 'g1', riskTier: 'R2', reason: '需人工确认' }],
      },
      1
    )
    assert.equal(saved.source, 'custom')

    const allTenant1 = await listAllWorkflows(mockDb, 1)
    assert.ok(allTenant1.some((w) => w.key === 'custom_test_patrol' && w.source === 'custom'))
    const allTenant2 = await listAllWorkflows(mockDb, 2)
    assert.equal(allTenant2.some((w) => w.key === 'custom_test_patrol'), false)

    const loaded = await getWorkflowDefinition('custom_test_patrol', mockDb, 1)
    assert.equal(loaded?.name, '自定义巡检')

    assert.equal(await deleteCustomWorkflow(mockDb, 2, 'custom_test_patrol'), false)
    assert.equal(await deleteCustomWorkflow(mockDb, 1, 'custom_test_patrol'), true)
  })
})

describe('P2-2：LLM-as-Judge 开放输出评测器', () => {
  test('runOfflineEvalSuite 全部黄金样本契合预期（含反幻觉与合规红线拦截）', async () => {
    const suite = await runOfflineEvalSuite()
    assert.equal(suite.total, 4)
    assert.equal(suite.matchedExpectation, 4)
    const hallucinated = suite.results.find((r) => r.id === 'eval_reject_hallucinated_gmv')
    assert.equal(hallucinated?.judge.passed, false)
    assert.equal(hallucinated?.judge.verdict, 'fail')
  })

  test('evaluateResponseWithJudge 在离线模式返回完整 Rubric 分项评分与建议', async () => {
    const res = await evaluateResponseWithJudge({
      question: '如何提升新号停留？',
      answer: '太短',
      useLlm: false,
    })
    assert.equal(res.mode, 'heuristic_fallback')
    assert.equal(res.passed, false)
    assert.ok(res.suggestions.length > 0)
    assert.ok(res.score >= 1 && res.score <= 10)
  })
})
