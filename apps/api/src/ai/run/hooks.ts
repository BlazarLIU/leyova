/**
 * ai/run/hooks.ts — Assistant Run 生命周期级联 Hooks 管理器
 *
 * 设计参照 PraisonAI `hooks/manager.ts`：
 *   1. 将记忆沉淀、审计追踪、输入/输出脱敏、LLM 响应后处理等跨切面逻辑从主状态机解耦；
 *   2. 区分旁路观测钩子（failOpen: true，异常只记警告）与安全合规钩子（failOpen: false，失败即阻断）；
 *   3. beforeToolCall / afterToolResult / afterLlmResponse 支持级联参数与结果改写。
 */

import type { DbExecutor } from '../../lib/db.js'
import type { EvidencePacket } from '../contract/evidence.js'
import type { ExecutedStep } from '../engine/executor.js'
import type { VerificationResult } from '../engine/critic.js'
import type { IntentResult } from './intent.js'
import type { MemoryStore } from './memory-store.js'
import { buildSessionSummary, extractPreferenceCandidate } from './memory.js'

export type RunHookStage =
  | 'beforeIntent'
  | 'afterIntent'
  | 'beforeToolCall'
  | 'afterToolResult'
  | 'beforeLlmCall'
  | 'afterLlmResponse'
  | 'afterCritic'
  | 'onRunCompleted'
  | 'onRunError'

export interface BeforeIntentContext {
  runId: string
  tenantId: number
  userId: number | null
  agentKey: string
  question: string
}

export interface AfterIntentContext extends BeforeIntentContext {
  intent: IntentResult
}

export interface BeforeToolCallContext {
  runId: string
  tenantId: number
  seq: number
  toolName: string
  args: Record<string, any>
}

export interface BeforeToolCallOutcome {
  args?: Record<string, any>
  abortReason?: string
}

export interface AfterToolResultContext {
  runId: string
  tenantId: number
  seq: number
  toolName: string
  args: Record<string, any>
  output: unknown
  rowCount: number
  durationMs: number
}

export interface AfterToolResultOutcome {
  output?: unknown
}

export interface BeforeLlmCallContext {
  runId: string
  tenantId: number
  agentKey: string
  question: string
  reason: string
}

export interface AfterLlmResponseContext extends BeforeLlmCallContext {
  markdown: string
  usedFallback?: boolean
  model?: string
}

export interface AfterLlmResponseOutcome {
  markdown?: string
}

export interface AfterCriticContext {
  runId: string
  tenantId: number
  verification: VerificationResult
  evidenceCount: number
}

export interface OnRunCompletedContext {
  db: DbExecutor
  runId: string
  tenantId: number
  userId: number | null
  role: string
  conversationId: string | null
  question: string
  engine: string
  verdict: string
  headline: string
  claims: string[]
  steps: ExecutedStep[]
  evidence: EvidencePacket
  durationMs: number
  memoryStore: MemoryStore
}

export interface OnRunErrorContext {
  runId: string
  tenantId: number
  question: string
  error: string
  durationMs: number
}

export interface RunHookPayloads {
  beforeIntent: BeforeIntentContext
  afterIntent: AfterIntentContext
  beforeToolCall: BeforeToolCallContext
  afterToolResult: AfterToolResultContext
  beforeLlmCall: BeforeLlmCallContext
  afterLlmResponse: AfterLlmResponseContext
  afterCritic: AfterCriticContext
  onRunCompleted: OnRunCompletedContext
  onRunError: OnRunErrorContext
}

export type RunHookReturn<K extends RunHookStage> = K extends 'beforeToolCall'
  ? BeforeToolCallOutcome | void
  : K extends 'afterToolResult'
    ? AfterToolResultOutcome | void
    : K extends 'afterLlmResponse'
      ? AfterLlmResponseOutcome | void
      : void

export type RunHookHandler<K extends RunHookStage> = (
  ctx: RunHookPayloads[K]
) => Promise<RunHookReturn<K>> | RunHookReturn<K>

interface RegisteredHook<K extends RunHookStage = RunHookStage> {
  name: string
  failOpen: boolean
  handler: RunHookHandler<K>
}

export interface RegisterHookOptions {
  name?: string
  /** 默认 true：观测/旁路钩子报错不中断主流程；安全钩子传 false 实现 fail-closed */
  failOpen?: boolean
}

export class RunHooksManager {
  private readonly registry = new Map<RunHookStage, Array<RegisteredHook<any>>>()

  register<K extends RunHookStage>(
    stage: K,
    handler: RunHookHandler<K>,
    options: RegisterHookOptions = {}
  ): this {
    const list = this.registry.get(stage) || []
    list.push({
      name: options.name || `hook:${stage}#${list.length + 1}`,
      failOpen: options.failOpen !== false,
      handler,
    })
    this.registry.set(stage, list)
    return this
  }

  count(stage?: RunHookStage): number {
    if (stage) return this.registry.get(stage)?.length || 0
    let total = 0
    for (const items of this.registry.values()) total += items.length
    return total
  }

  clone(): RunHooksManager {
    const copy = new RunHooksManager()
    for (const [stage, list] of this.registry.entries()) {
      copy.registry.set(stage, [...list])
    }
    return copy
  }

  async emit<K extends RunHookStage>(stage: K, payload: RunHookPayloads[K]): Promise<void> {
    const hooks = this.registry.get(stage)
    if (!hooks || hooks.length === 0) return

    for (const entry of hooks) {
      try {
        await entry.handler(payload)
      } catch (err) {
        if (!entry.failOpen) throw err
        console.warn(`[ai:hooks] ${entry.name} (${stage}) failed:`, (err as Error)?.message || err)
      }
    }
  }

  async runBeforeToolCall(
    payload: BeforeToolCallContext
  ): Promise<{ blocked: boolean; reason?: string; args: Record<string, any> }> {
    let currentArgs = payload.args
    const hooks = this.registry.get('beforeToolCall')
    if (!hooks || hooks.length === 0) return { blocked: false, args: currentArgs }

    for (const entry of hooks) {
      try {
        const res = (await entry.handler({ ...payload, args: currentArgs })) as
          | BeforeToolCallOutcome
          | undefined
        if (res?.abortReason) {
          return { blocked: true, reason: res.abortReason, args: currentArgs }
        }
        if (res?.args && typeof res.args === 'object') {
          currentArgs = res.args
        }
      } catch (err) {
        if (!entry.failOpen) {
          return {
            blocked: true,
            reason: `Hook ${entry.name} aborted tool call: ${(err as Error)?.message || err}`,
            args: currentArgs,
          }
        }
        console.warn(`[ai:hooks] ${entry.name} (beforeToolCall) failed:`, (err as Error)?.message || err)
      }
    }
    return { blocked: false, args: currentArgs }
  }

  async runAfterToolResult(payload: AfterToolResultContext): Promise<unknown> {
    let currentOutput = payload.output
    const hooks = this.registry.get('afterToolResult')
    if (!hooks || hooks.length === 0) return currentOutput

    for (const entry of hooks) {
      try {
        const res = (await entry.handler({ ...payload, output: currentOutput })) as
          | AfterToolResultOutcome
          | undefined
        if (res && 'output' in res && res.output !== undefined) {
          currentOutput = res.output
        }
      } catch (err) {
        if (!entry.failOpen) throw err
        console.warn(`[ai:hooks] ${entry.name} (afterToolResult) failed:`, (err as Error)?.message || err)
      }
    }
    return currentOutput
  }

  async runAfterLlmResponse(payload: AfterLlmResponseContext): Promise<string> {
    let currentMarkdown = payload.markdown
    const hooks = this.registry.get('afterLlmResponse')
    if (!hooks || hooks.length === 0) return currentMarkdown

    for (const entry of hooks) {
      try {
        const res = (await entry.handler({ ...payload, markdown: currentMarkdown })) as
          | AfterLlmResponseOutcome
          | undefined
        if (typeof res?.markdown === 'string') {
          currentMarkdown = res.markdown
        }
      } catch (err) {
        if (!entry.failOpen) throw err
        console.warn(`[ai:hooks] ${entry.name} (afterLlmResponse) failed:`, (err as Error)?.message || err)
      }
    }
    return currentMarkdown
  }
}

/**
 * 构建默认 Run 生命周期钩子：
 *   - onRunCompleted：自动写入会话摘要记忆 + 提取用户明确表达的个人偏好候选（旁路 failOpen）
 */
export function createDefaultRunHooks(): RunHooksManager {
  const hooks = new RunHooksManager()

  hooks.register(
    'onRunCompleted',
    async (ctx) => {
      if (ctx.conversationId) {
        const sessionSummary = buildSessionSummary(ctx.question, ctx.headline, ctx.claims)
        await ctx.memoryStore.write({
          tenantId: ctx.tenantId,
          scope: 'session',
          ownerUserId: ctx.userId,
          memoryKey: `session:${ctx.conversationId}`,
          content: sessionSummary,
          confidence: 0.6,
          sourceType: 'run',
          sourceId: ctx.runId,
          status: 'active',
          retentionClass: 'session_7d',
          createdBy: ctx.userId,
        })
        await ctx.memoryStore.commitSession?.({
          conversationId: String(ctx.conversationId),
          summary: sessionSummary,
          ctx: {
            tenantId: ctx.tenantId,
            userId: ctx.userId,
            role: ctx.role,
            conversationId: ctx.conversationId,
          },
        })
      }

      // 用户明确表达「记住/以后/习惯」时才生成个人偏好候选，默认 pending 等确认
      const candidate = extractPreferenceCandidate(ctx.question)
      if (candidate && ctx.userId) {
        await ctx.memoryStore.write({
          tenantId: ctx.tenantId,
          scope: 'personal',
          ownerUserId: ctx.userId,
          memoryKey: candidate.memoryKey,
          content: candidate.content,
          confidence: 0.5,
          sourceType: 'conversation',
          sourceId: ctx.runId,
          status: 'pending',
          createdBy: ctx.userId,
        })
      }
    },
    { name: 'builtin:memory-commit', failOpen: true }
  )

  return hooks
}
