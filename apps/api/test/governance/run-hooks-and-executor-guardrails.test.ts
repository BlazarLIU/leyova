/**
 * P0 架构强化测试：
 *   1. RunHooksManager 生命周期级联钩子、入参/出参改写、failOpen 与 fail-closed 隔离；
 *   2. tool-guardrails 增强：dateRangeGuardrail、inline sk-/Bearer/手机号脱敏、数值保留；
 *   3. executor.executeToolCall 自动接入默认输入/输出守卫。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { RunHooksManager, createDefaultRunHooks } from '../../src/ai/run/hooks.js'
import { dateRangeGuardrail, defaultOutputGuardrail } from '../../src/ai/run/tool-guardrails.js'
import { executeTool, registerTool, type ToolContext } from '../../src/ai/tool-registry.js'
import { executeToolCall } from '../../src/ai/engine/executor.js'
import type { DbExecutor } from '../../src/lib/db.js'
import type { AiScopeContext } from '../../src/lib/ai-types.js'

function makeToolCtx(): ToolContext {
  const scope: AiScopeContext = {
    userId: 9002,
    username: 'p0-test',
    role: 'super_admin',
    scopeType: 'org',
    scopeId: '1',
    roomScope: [],
  }
  return {
    userId: 9002,
    role: 'super_admin',
    scope,
    pool: { query: async () => ({ rows: [] }) } as unknown as ToolContext['pool'],
    tenantId: 1,
  }
}

registerTool({
  name: 'test_default_date_range_tool',
  description: '验证未自定义 inputGuardrail 的工具也会自动受 defaultInputGuardrail 日期守卫保护',
  inputSchema: z.object({
    startDate: z.string(),
    endDate: z.string(),
  }),
  riskLevel: 'read_only',
  execute: async (params) => ({
    range: `${params.startDate}~${params.endDate}`,
    gmv: 12345.67,
    note: '联系运营13912345678，备用令牌 sk-secretToken12345678',
  }),
})

describe('RunHooksManager 生命周期钩子', () => {
  test('级联改写 beforeToolCall / afterToolResult / afterLlmResponse 并阻断违规调用', async () => {
    const order: string[] = []
    const hooks = new RunHooksManager()
      .register('beforeIntent', () => {
        order.push('beforeIntent')
      })
      .register('beforeToolCall', ({ args }) => {
        order.push('beforeToolCall:normalize')
        return { args: { ...args, normalized: true } }
      })
      .register('afterToolResult', ({ output }) => {
        order.push('afterToolResult')
        return { output: { ...(output as Record<string, unknown>), audited: true } }
      })
      .register('afterLlmResponse', ({ markdown }) => {
        order.push('afterLlmResponse')
        return { markdown: `${markdown}\n<!-- hooked -->` }
      })

    await hooks.emit('beforeIntent', {
      runId: 'run_1',
      tenantId: 1,
      userId: 1,
      agentKey: 'business_analyst',
      question: '查看 GMV',
    })

    const pre = await hooks.runBeforeToolCall({
      runId: 'run_1',
      tenantId: 1,
      seq: 1,
      toolName: 'query_metric',
      args: { metric: 'gmv' },
    })
    assert.equal(pre.blocked, false)
    assert.equal(pre.args.normalized, true)

    const postOut = await hooks.runAfterToolResult({
      runId: 'run_1',
      tenantId: 1,
      seq: 1,
      toolName: 'query_metric',
      args: pre.args,
      output: { rows: [] },
      rowCount: 0,
      durationMs: 12,
    })
    assert.equal((postOut as Record<string, unknown>).audited, true)

    const md = await hooks.runAfterLlmResponse({
      runId: 'run_1',
      tenantId: 1,
      agentKey: 'business_analyst',
      question: '查看 GMV',
      reason: 'rule',
      markdown: '结论',
    })
    assert.match(md, /<!-- hooked -->/)
    assert.deepEqual(order, [
      'beforeIntent',
      'beforeToolCall:normalize',
      'afterToolResult',
      'afterLlmResponse',
    ])

    const blocking = hooks.clone().register(
      'beforeToolCall',
      () => ({ abortReason: '禁止查询敏感范围' }),
      { name: 'block-check', failOpen: false }
    )
    const blocked = await blocking.runBeforeToolCall({
      runId: 'run_1',
      tenantId: 1,
      seq: 2,
      toolName: 'query_metric',
      args: {},
    })
    assert.equal(blocked.blocked, true)
    assert.equal(blocked.reason, '禁止查询敏感范围')
    // 原 hooks 未受 clone 污染
    assert.equal(hooks.count('beforeToolCall'), 1)
    assert.equal(blocking.count('beforeToolCall'), 2)
  })

  test('failOpen=true 异常不中断，failOpen=false 异常阻断；默认 Hooks 注册内存提交钩子', async () => {
    const hooks = createDefaultRunHooks()
    assert.equal(hooks.count('onRunCompleted'), 1)

    hooks.register(
      'beforeIntent',
      () => {
        throw new Error('non-fatal telemetry fail')
      },
      { name: 'telemetry', failOpen: true }
    )
    await hooks.emit('beforeIntent', {
      runId: 'run_2',
      tenantId: 1,
      userId: null,
      agentKey: 'business_analyst',
      question: 'test',
    })

    hooks.register(
      'beforeIntent',
      () => {
        throw new Error('security fail-closed')
      },
      { name: 'security', failOpen: false }
    )
    await assert.rejects(
      () =>
        hooks.emit('beforeIntent', {
          runId: 'run_2',
          tenantId: 1,
          userId: null,
          agentKey: 'business_analyst',
          question: 'test',
        }),
      /security fail-closed/
    )
  })
})

describe('Tool Guardrails 增强与 Executor 集成', () => {
  test('dateRangeGuardrail 阻断非法日期或超 366 天跨度并支持模型自纠', () => {
    const badRange = dateRangeGuardrail({
      timeRange: { from: '2025-01-01', to: '2026-06-01' },
    })
    assert.equal(badRange.ok, false)
    if (!badRange.ok) {
      assert.equal(badRange.retryableForModel, true)
      assert.match(badRange.reason, /366/)
    }

    const inverted = dateRangeGuardrail({
      base: { from: '2026-05-10', to: '2026-05-01' },
    })
    assert.equal(inverted.ok, false)

    const valid = dateRangeGuardrail({
      timeRange: { from: '2026-05-01', to: '2026-05-07' },
    })
    assert.equal(valid.ok, true)
  })

  test('defaultOutputGuardrail 脱敏文本内联手机号与密钥，同时保留纯数值指标', () => {
    const res = defaultOutputGuardrail({
      gmv: 88888.5,
      remark: '主播电话 13812345678，鉴权 Bearer headerToken123456 密钥 sk-keyAbcd12345678',
    })
    assert.equal(res.ok, true)
    if (res.ok) {
      const val = res.value as { gmv: number; remark: string }
      assert.equal(val.gmv, 88888.5)
      assert.match(val.remark, /138\*\*\*\*5678/)
      assert.match(val.remark, /Bearer \*\*\*REDACTED\*\*\*/)
      assert.match(val.remark, /sk-\*\*\*REDACTED\*\*\*/)
    }
  })

  test('executeTool 默认拦截超长日期跨度，正常跨度自动脱敏输出', async () => {
    const rejected = await executeTool(
      'test_default_date_range_tool',
      { startDate: '2024-01-01', endDate: '2026-01-01' },
      makeToolCtx(),
      { tenantId: 1 }
    )
    assert.equal(rejected.ok, false)
    assert.equal(rejected.retryableForModel, true)
    assert.match(rejected.error || '', /Input guardrail:/)

    const okRes = await executeTool(
      'test_default_date_range_tool',
      { startDate: '2026-05-01', endDate: '2026-05-07' },
      makeToolCtx(),
      { tenantId: 1 }
    )
    assert.equal(okRes.ok, true)
    const out = okRes.result as { gmv: number; note: string }
    assert.equal(out.gmv, 12345.67)
    assert.match(out.note, /139\*\*\*\*5678/)
    assert.match(out.note, /sk-\*\*\*REDACTED\*\*\*/)
  })

  test('executor.executeToolCall 拦截超限日期并脱敏工具返回正文', async () => {
    const fakeDb = {
      query: async (sql: string) => {
        if (sql.includes('current_setting')) {
          return { rows: [{ tenant_id: 1 }] }
        }
        return {
          rows: [
            {
              rule_code: 'R01',
              title: '合规说明（联系人 13700001111，token=sk-leakSecret123456）',
              severity: 'high',
              platform_code: 'douyin',
            },
          ],
        }
      },
    } as unknown as DbExecutor

    await assert.rejects(
      () =>
        executeToolCall(
          {
            tool: 'query_metric',
            purpose: '超大日期范围测试',
            args: {
              metrics: ['gmv'],
              timeRange: { from: '2024-01-01', to: '2026-10-01' },
            },
          },
          null,
          fakeDb
        ),
      /\[executor:guardrail\]/
    )

    const res = await executeToolCall(
      {
        tool: 'get_compliance_rules',
        purpose: '测试输出脱敏',
        args: { limit: 5 },
      },
      null,
      fakeDb
    )
    const serialized = JSON.stringify(res.output)
    assert.match(serialized, /137\*\*\*\*1111/)
    assert.match(serialized, /sk-\*\*\*REDACTED\*\*\*/)
  })
})
