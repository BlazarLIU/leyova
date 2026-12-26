/**
 * Tool Guardrail 测试（方案 3 P0-2）— 使用假 pool（resolveToolPolicy 回退注册表默认 R0→allow，
 * logToolCall 静默跳过），不触真实数据库。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { executeTool, registerTool, type ToolContext } from '../../src/ai/tool-registry.js'
import {
  defaultOutputGuardrail,
  defaultInputGuardrail,
} from '../../src/ai/run/tool-guardrails.js'
import type { AiScopeContext } from '../../src/lib/ai-types.js'

function makeCtx(): ToolContext {
  const scope: AiScopeContext = {
    userId: 9001,
    username: 'guardrail-test',
    role: 'super_admin',
    scopeType: 'org',
    scopeId: '1',
    roomScope: [],
  }
  return {
    userId: 9001,
    role: 'super_admin',
    scope,
    pool: { query: async () => ({ rows: [] }) } as unknown as ToolContext['pool'],
    tenantId: 1,
  }
}

let inputRejectExecuted = false
registerTool({
  name: 'test_gr_input_reject',
  description: '入参守卫测试工具：跨度超 365 天拒绝',
  inputSchema: z.object({ rangeDays: z.number() }),
  riskLevel: 'read_only',
  inputGuardrail: (params) =>
    params.rangeDays > 365
      ? { ok: false, reason: '日期跨度超过 365 天上限', retryableForModel: true }
      : { ok: true, value: params },
  execute: async () => {
    inputRejectExecuted = true
    return { done: true }
  },
})

registerTool({
  name: 'test_gr_mask',
  description: '默认输出守卫掩码测试工具',
  inputSchema: z.object({}),
  riskLevel: 'read_only',
  execute: async () => ({
    api_key: 'sk-secret',
    access_token: 'tok-123',
    nested: { phone: '13800000000', bank_card: '6222020200112233', remark: 'keep' },
    camelApiKey: 'camel-secret',
    name: 'visible',
    created_at: new Date('2026-01-01T00:00:00Z'),
  }),
})

registerTool({
  name: 'test_gr_rows',
  description: '行数截断测试工具',
  inputSchema: z.object({}),
  riskLevel: 'read_only',
  execute: async () => Array.from({ length: 600 }, (_, i) => ({ idx: i })),
})

registerTool({
  name: 'test_gr_longstring',
  description: '长文本截断测试工具',
  inputSchema: z.object({}),
  riskLevel: 'read_only',
  execute: async () => ({ blob: 'x'.repeat(25000) }),
})

registerTool({
  name: 'test_gr_output_fail',
  description: '自定义输出守卫拒绝测试工具',
  inputSchema: z.object({}),
  riskLevel: 'read_only',
  outputGuardrail: () => ({ ok: false, reason: '输出包含未授权店铺数据', retryableForModel: false }),
  execute: async () => ({ data: 1 }),
})

test('guardrail: inputGuardrail 拒绝时不执行工具，返回 retryableForModel=true', async () => {
  const res = await executeTool('test_gr_input_reject', { rangeDays: 400 }, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, false)
  assert.match(res.error || '', /Input guardrail: 日期跨度超过 365 天上限/)
  assert.equal(res.retryableForModel, true)
  assert.equal(inputRejectExecuted, false)
})

test('guardrail: inputGuardrail 放行时正常执行', async () => {
  const res = await executeTool('test_gr_input_reject', { rangeDays: 30 }, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, true)
  assert.equal(inputRejectExecuted, true)
})

test('guardrail: 默认输出守卫掩码敏感字段（含 camelCase），保留普通字段与 Date', async () => {
  const res = await executeTool('test_gr_mask', {}, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, true)
  const result = res.result as Record<string, unknown>
  assert.equal(result.api_key, '***')
  assert.equal(result.access_token, '***')
  assert.equal(result.camelApiKey, '***')
  const nested = result.nested as Record<string, unknown>
  assert.equal(nested.phone, '***')
  assert.equal(nested.bank_card, '***')
  assert.equal(nested.remark, 'keep')
  assert.equal(result.name, 'visible')
  assert.equal(result.created_at, '2026-01-01T00:00:00.000Z')
})

test('guardrail: 数组超过 500 行截断并追加 _truncated 标记', async () => {
  const res = await executeTool('test_gr_rows', {}, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, true)
  const rows = res.result as Array<Record<string, unknown>>
  assert.equal(rows.length, 501)
  const marker = rows[500]
  assert.equal(marker._truncated, true)
  assert.equal(marker.original_rows, 600)
  assert.equal(rows[499].idx, 499)
})

test('guardrail: 超长字符串截断并追加标记', async () => {
  const res = await executeTool('test_gr_longstring', {}, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, true)
  const blob = (res.result as { blob: string }).blob
  assert.ok(blob.length < 25000)
  assert.match(blob, /\[truncated \d+ chars\]$/)
})

test('guardrail: 自定义 outputGuardrail 拒绝时 fail-closed 返回', async () => {
  const res = await executeTool('test_gr_output_fail', {}, makeCtx(), { tenantId: 1 })
  assert.equal(res.ok, false)
  assert.match(res.error || '', /Output guardrail: 输出包含未授权店铺数据/)
  assert.equal(res.retryableForModel, false)
})

test('guardrail: 守卫自身异常时 fail-closed（ok:false）', () => {
  const res = defaultOutputGuardrail({
    get bad() {
      throw new Error('boom')
    },
  })
  assert.equal(res.ok, false)
  if (!res.ok) {
    assert.match(res.reason, /fail-closed/)
    assert.equal(res.retryableForModel, false)
  }
})

test('guardrail: defaultInputGuardrail 拒绝超大体量入参', () => {
  const res = defaultInputGuardrail({ blob: 'x'.repeat(70000) })
  assert.equal(res.ok, false)
  if (!res.ok) {
    assert.match(res.reason, /入参体积超限/)
    assert.equal(res.retryableForModel, true)
  }
})

test('guardrail: defaultInputGuardrail 放行常规入参', () => {
  const res = defaultInputGuardrail({ rangeDays: 30, shopIds: [1, 2] })
  assert.equal(res.ok, true)
})

test('guardrail: 循环引用在深度上限处截断，不抛异常', () => {
  const obj: Record<string, unknown> = { name: 'root' }
  obj.self = obj
  const res = defaultOutputGuardrail(obj)
  assert.equal(res.ok, true)
  // sanitize 产物是无环的有限结构，深链末端收敛为深度标记
  assert.ok(JSON.stringify(res.value).includes('[max-depth-truncated]'))
})
