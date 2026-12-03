/**
 * P1 架构升级测试（Handoff + CapabilityGate + 5类故障分类 + Checkpoint Replay）：
 *   1. 受控 Handoff：环路检测（CIRCULAR_PLAN）、最大深度阻断、工具权限单调收窄、ContextPolicy 裁剪；
 *   2. CapabilityGate：strict 阻断、warn 降级与多模态告警；
 *   3. 5 类工程故障分类（config / dependency | tool | model | infra）与恢复动作映射；
 *   4. replayAssistantRun：同租户校验、from_checkpoint / synthesize_only / full_rerun 模式契约。
 */
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import {
  buildHandoffQuestion,
  detectDownstreamHandoff,
  narrowAgentConfigForHandoff,
  validateHandoff,
} from '../../src/ai/run/handoff.js'
import { evaluateCapabilityGates, type CapabilitySnapshot } from '../../src/ai/run/capability-gate.js'
import { AiError, AiErrorCode, classifyFailure } from '../../src/ai/contract/errors.js'
import { replayAssistantRun } from '../../src/ai/run/engine.js'
import { registerTool } from '../../src/ai/tool-registry.js'
import type { AgentConfig } from '../../src/ai/run/agent-config.js'
import type { DbExecutor } from '../../src/lib/db.js'

registerTool({
  name: 'test_handoff_ro_tool',
  description: '只读测试工具',
  inputSchema: z.object({}),
  riskLevel: 'read_only',
  execute: async () => ({ ok: true }),
})

registerTool({
  name: 'test_handoff_write_tool',
  description: '写测试工具',
  inputSchema: z.object({}),
  riskLevel: 'write_with_approval',
  execute: async () => ({ ok: true }),
})

function makeAgent(partial: Partial<AgentConfig>): AgentConfig {
  return {
    agentKey: 'live_ops',
    name: 'Test Agent',
    description: '',
    systemPrompt: '',
    soul: {
      identity: '',
      personality: '',
      principles: '',
      workflow: '',
      collaboration: '',
      boundaries: '',
      outputStyle: '',
      greeting: '',
      customMarkdown: '',
    },
    toolAllowlist: [],
    riskCeiling: 'R2',
    outputContract: {},
    isEnabled: true,
    ...partial,
  }
}

describe('P1-1：受控 Agent-to-Agent Handoff', () => {
  test('环路检测（CIRCULAR_PLAN）、自转交与最大深度限制生效', () => {
    const selfRes = validateHandoff({
      fromAgent: 'live_ops',
      toAgent: 'live_ops',
      chain: ['live_ops'],
    })
    assert.equal(selfRes.allowed, false)
    assert.equal(selfRes.code, 'SELF_HANDOFF')

    const cycleRes = validateHandoff({
      fromAgent: 'compliance_advisor',
      toAgent: 'live_ops',
      chain: ['live_ops', 'compliance_advisor'],
    })
    assert.equal(cycleRes.allowed, false)
    assert.equal(cycleRes.code, 'HANDOFF_CYCLE')
    assert.equal(cycleRes.signal, 'CIRCULAR_PLAN')

    const depthRes = validateHandoff({
      fromAgent: 'finance',
      toAgent: 'merchandising',
      chain: ['live_ops', 'compliance_advisor', 'finance'],
      maxDepth: 2,
    })
    assert.equal(depthRes.allowed, false)
    assert.equal(depthRes.code, 'HANDOFF_MAX_DEPTH')

    const validRes = validateHandoff({
      fromAgent: 'live_ops',
      toAgent: 'compliance_advisor',
      chain: ['live_ops'],
      maxDepth: 2,
    })
    assert.equal(validRes.allowed, true)
    assert.deepEqual(validRes.nextChain, ['live_ops', 'compliance_advisor'])
  })

  test('narrowAgentConfigForHandoff 工具权限单调收窄且绝不提权', () => {
    const caller = makeAgent({
      agentKey: 'live_ops',
      riskCeiling: 'R1',
      toolAllowlist: ['test_handoff_ro_tool', 'test_handoff_write_tool'],
    })
    const target = makeAgent({
      agentKey: 'compliance_advisor',
      riskCeiling: 'R3',
      toolAllowlist: ['test_handoff_write_tool', 'other_admin_tool'],
    })
    const narrowed = narrowAgentConfigForHandoff(caller, target, 'compliance_advisor')
    assert.equal(narrowed.riskCeiling, 'R1')
    // R1 < R2（write_with_approval 对应的风险档位），因此 write 工具被剥离
    assert.deepEqual(narrowed.toolAllowlist, [])

    const roCaller = makeAgent({
      agentKey: 'live_ops',
      riskCeiling: 'R2',
      toolAllowlist: [], // 仅允许 read_only
    })
    const writeTarget = makeAgent({
      agentKey: 'ads_ops',
      riskCeiling: 'R3',
      toolAllowlist: ['test_handoff_ro_tool', 'test_handoff_write_tool'],
    })
    const narrowedFromEmpty = narrowAgentConfigForHandoff(roCaller, writeTarget, 'ads_ops')
    assert.equal(narrowedFromEmpty.riskCeiling, 'R2')
    assert.deepEqual(narrowedFromEmpty.toolAllowlist, ['test_handoff_ro_tool'])
  })

  test('buildHandoffQuestion 按 ContextPolicy（none / summary / last_n）裁剪上游上下文', () => {
    const base = {
      toAgent: 'compliance_advisor' as const,
      fromLabel: '直播运营专家',
      reason: '话术触发红线词',
      originQuestion: '优化开播留人话术',
      priorClaims: [
        { text: '第一条结论', evidence_ids: ['e1'], kind: 'fact' as const },
        { text: '第二条结论', evidence_ids: ['e2'], kind: 'fact' as const },
      ],
      priorRisks: ['风险A', '风险B'],
    }

    const qNone = buildHandoffQuestion({ ...base, contextPolicy: 'none' })
    assert.doesNotMatch(qNone, /上游结论摘要/)
    assert.doesNotMatch(qNone, /上游最近结论/)

    const qSummary = buildHandoffQuestion({ ...base, contextPolicy: 'summary' })
    assert.match(qSummary, /上游结论摘要（共 2 条）/)

    const qLast1 = buildHandoffQuestion({ ...base, contextPolicy: 'last_n', lastN: 1 })
    assert.doesNotMatch(qLast1, /第一条结论/)
    assert.match(qLast1, /第二条结论/)
    assert.match(qLast1, /风险B/)
  })

  test('detectDownstreamHandoff 触发跨专家接力并跳过已执行域', () => {
    const hit = detectDownstreamHandoff({
      sourceDomain: 'live_ops',
      claims: [{ text: '话术含极限词违禁风险', evidence_ids: ['e1'], kind: 'judgement' }],
      risks: [],
      subQuestion: '检查今日话术',
      executedDomains: new Set(['live_ops']),
      chain: ['live_ops'],
    })
    assert.equal(hit?.toAgent, 'compliance_advisor')

    const skipped = detectDownstreamHandoff({
      sourceDomain: 'live_ops',
      claims: [{ text: '话术含极限词违禁风险', evidence_ids: ['e1'], kind: 'judgement' }],
      risks: [],
      subQuestion: '检查今日话术',
      executedDomains: new Set(['live_ops', 'compliance_advisor']),
      chain: ['live_ops'],
    })
    assert.equal(skipped, null)
  })
})

describe('P1-2：CapabilityGate 能力与技能前置门禁', () => {
  function makeSnapshot(overrides: Partial<CapabilitySnapshot['entries']> = {}): CapabilitySnapshot {
    return {
      checkedAt: '2026-12-02T00:00:00Z',
      tenantId: 1,
      entries: {
        'memory.openviking': { key: 'memory.openviking', label: 'OpenViking', state: 'active', enforcement: 'warn' },
        'kb.weknora': { key: 'kb.weknora', label: 'WeKnora', state: 'active', enforcement: 'warn' },
        'kb.local': { key: 'kb.local', label: '本地知识库', state: 'active', enforcement: 'telemetry' },
        'llm.chat': { key: 'llm.chat', label: '文本槽位', state: 'active', enforcement: 'warn' },
        'llm.multimodal': { key: 'llm.multimodal', label: '多模态识图', state: 'unavailable', enforcement: 'warn', reason: '未配置识图模型' },
        'mcp.server': { key: 'mcp.server', label: 'MCP', state: 'active', enforcement: 'telemetry' },
        ...overrides,
      },
    }
  }

  test('warn 模式产生降级提示，strict 模式阻断执行', () => {
    const warnDecision = evaluateCapabilityGates(makeSnapshot(), { hasImages: true })
    assert.equal(warnDecision.blocked, false)
    assert.equal(warnDecision.warnings.length, 1)
    assert.equal(warnDecision.warnings[0].key, 'llm.multimodal')

    const strictDecision = evaluateCapabilityGates(makeSnapshot(), {
      hasImages: true,
      strictCapabilities: ['llm.multimodal'],
    })
    assert.equal(strictDecision.blocked, true)
    assert.deepEqual(strictDecision.blockedBy, ['llm.multimodal'])
    assert.match(strictDecision.blockReason || '', /多模态识图/)
  })
})

describe('P1-3：5 类工程故障分类与 Checkpoint Replay', () => {
  test('classifyFailure 覆盖 config / dependency / tool / model / infra 全部 5 类故障域', () => {
    assert.equal(classifyFailure(new Error('401 Token is invalid')).domain, 'config')
    assert.equal(classifyFailure(new Error('WeKnora ECONNREFUSED 127.0.0.1:18080')).domain, 'dependency')
    assert.equal(classifyFailure(new Error('[executor:guardrail] 超限')).domain, 'tool')
    assert.equal(classifyFailure(new AiError(AiErrorCode.LLM_UNAVAILABLE)).domain, 'model')
    assert.equal(classifyFailure(new Error('model inference timed out')).domain, 'model')
    assert.equal(classifyFailure(new Error('postgres connection pool timeout')).domain, 'infra')
  })

  test('replayAssistantRun 强制租户隔离并按模式保留或清理 checkpoint', async () => {
    const inserts: Array<{ params: unknown[] }> = []
    const mockDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.includes('SELECT id, tenant_id')) {
          const [runId, tenantId] = params as [string, number]
          if (tenantId !== 2) return { rows: [] }
          return {
            rows: [
              {
                id: runId,
                tenant_id: 2,
                conversation_id: 'conv_9',
                question: '分析昨天 GMV 下滑',
                user_id: 42,
                agent_key: 'live_ops',
                trigger_type: 'chat',
                status: 'failed',
                attempts: 1,
                checkpoint: {
                  intent: { intent: 'analysis', source: 'rules', confidence: 0.9, reason: 'ok' },
                  plan: { intent: 'attribute', question_rewrite: 'x', time_range: { from: '2026-12-01', to: '2026-12-01' }, calls: [] },
                  steps: [{ seq: 1, role: 'executor', toolName: 'query_metric', input: {}, output: {}, rowCount: 1, durationMs: 5 }],
                  attachments: [{ id: 'att1', name: 'img.png', mimeType: 'image/png', sizeBytes: 10, imageDataUrl: 'data:image/png;base64,AAA' }],
                },
              },
            ],
          }
        }
        if (sql.includes('INSERT INTO public.ai_v2_run')) {
          inserts.push({ params })
          return { rows: [] }
        }
        return { rows: [] }
      },
    } as unknown as DbExecutor

    const crossTenant = await replayAssistantRun('run_src_1', { tenantId: 1 }, mockDb)
    assert.equal(crossTenant, null)

    const synth = await replayAssistantRun(
      'run_src_1',
      { tenantId: 2, userId: 42, mode: 'synthesize_only' },
      mockDb
    )
    assert.ok(synth)
    assert.equal(synth?.mode, 'synthesize_only')
    const synthCheckpoint = JSON.parse(String(inserts[0].params[6]))
    assert.equal(synthCheckpoint.replayedFrom, 'run_src_1')
    assert.equal(synthCheckpoint.synthesizeOnly, true)
    assert.equal(synthCheckpoint.steps.length, 1)
    assert.equal(synthCheckpoint.attachments[0].imageDataUrl, undefined)

    const rerun = await replayAssistantRun(
      'run_src_1',
      { tenantId: 2, userId: 42, mode: 'full_rerun' },
      mockDb
    )
    assert.equal(rerun?.mode, 'full_rerun')
    const rerunCheckpoint = JSON.parse(String(inserts[1].params[6]))
    assert.equal(rerunCheckpoint.plan, undefined)
    assert.equal(rerunCheckpoint.steps, undefined)
    assert.equal(rerunCheckpoint.replayedFrom, 'run_src_1')
  })
})
