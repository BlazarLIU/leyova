/**
 * ai/run/lead-agent.ts — Lead Agent 并发编排（纯 TypeScript，不引入 Python/LangGraph）
 *
 * 职责边界：
 *   1. 判断问题走「规则快通道」还是「Lead Agent 拆解」。
 *   2. 拆解后并发委派给域 Subagent（isolated / snapshot 两种上下文模式）。
 *   3. 子任务仍走 planByRules + 受控工具，所有数字进入统一证据包并交给 Critic。
 *   4. 写操作在第 1 步转为 hitl.request，不直接执行；完成后产出 ui.block 供对话内嵌卡片。
 *
 * 不负责：
 *   - 改写 ai_v2_run 状态机（由 engine.ts 负责）；
 *   - 自由 SQL / 自由 LLM 工具调用；
 *   - 跨租户数据访问（所有工具调用复用 Run Engine 的租户与 RLS 上下文）。
 */

import crypto from 'node:crypto'
import type { DbExecutor } from '../../lib/db.js'
import type { Plan } from '../contract/plan.js'
import type { ClaimItem } from '../contract/claim.js'
import { createEvidencePacket, type EvidencePacket } from '../contract/evidence.js'
import { planByRules } from '../engine/planner/rule-planner.js'
import {
  executeToolCall,
  extractEvidenceFromStep,
  type ExecutedStep,
} from '../engine/executor.js'
import { synthesizeTemplateReport } from '../engine/reporter/template.js'
import { verifyClaimPacket, type VerificationResult } from '../engine/critic.js'
import { getTool } from '../tool-registry.js'
import { resolveToolPolicy } from '../policy.js'
import { checkToolAllowed, type AgentConfig } from './agent-config.js'
import { DoomLoopGuard } from './doom-loop.js'
import { type DomainAgentKey } from './agent-router.js'
import {
  buildSubagentTasks,
  getSubagentSpec,
  requiresConversationContext,
  routeQuestionDomains,
  type SubagentContextMode,
  type SubagentTask,
} from './subagents.js'
import {
  buildHandoffQuestion,
  detectDownstreamHandoff,
  narrowAgentConfigForHandoff,
  type HandoffContextPolicy,
  type HandoffTraceRecord,
} from './handoff.js'

export interface LeadDecisionInput {
  question: string
  intent: string
  role?: string
  /** 显式强制拆解（测试 / Hands / 人工触发） */
  forceLead?: boolean
  /** 强制指定域（测试 / Hands） */
  forcedDomains?: DomainAgentKey[]
  maxDomains?: number
  /** 长对话压缩后的历史摘要，注入 snapshot 上下文 */
  conversationSummary?: string
}

export interface LeadDecision {
  mode: 'rule' | 'lead'
  domains: DomainAgentKey[]
  tasks: SubagentTask[]
  reason: string
  complexityScore: number
  requiresContext: boolean
}

const COMPLEX_HINTS = /为什么|原因|归因|对比|复盘|诊断|预测|异常|方案|建议|如何|怎么|拆解|同时|分别|各自|联动|协同|整体/
const MAX_DEFAULT_DOMAINS = 4

/**
 * 纯函数决策：单指标取数/日周报走规则快通道；跨域或复杂诊断才拆解。
 */
export function decideLeadExecution(input: LeadDecisionInput): LeadDecision {
  const question = String(input.question || '').trim()
  const maxDomains = Math.max(1, Math.min(6, input.maxDomains ?? MAX_DEFAULT_DOMAINS))
  const routeHits = routeQuestionDomains(question)
  const domainHits = routeHits.filter((hit) => hit.key !== 'business_analyst')
  const requiresContext = requiresConversationContext(question)

  let domains: DomainAgentKey[]
  if (input.forcedDomains && input.forcedDomains.length > 0) {
    domains = Array.from(new Set(input.forcedDomains)).slice(0, maxDomains)
  } else {
    domains = domainHits.slice(0, maxDomains).map((hit) => hit.key)
    if (domains.length === 0) domains = ['business_analyst']
    // 单域复杂问题补一个经营分析视角，保证有全局对照
    if (domains.length === 1 && domains[0] !== 'business_analyst') {
      domains.push('business_analyst')
    }
  }

  const crossDomain = domainHits.length >= 2
  const singleComplex =
    domainHits.length >= 1 && COMPLEX_HINTS.test(question) && question.length >= 24
  const forced = Boolean(input.forceLead)
  const shouldDecompose = forced || (input.intent === 'analysis' && (crossDomain || singleComplex))

  const complexityScore =
    domainHits.reduce((sum, hit) => sum + hit.score, 0) +
    (COMPLEX_HINTS.test(question) ? 2 : 0) +
    (question.length >= 48 ? 1 : 0)

  if (!shouldDecompose) {
    return {
      mode: 'rule',
      domains: domains.slice(0, 1),
      tasks: [],
      reason:
        input.intent !== 'analysis'
          ? `意图为 ${input.intent}，直接走规则快通道`
          : '单一域且无复杂拆解诉求，走规则快通道',
      complexityScore,
      requiresContext,
    }
  }

  const snapshotBase = buildSnapshotSummary(question, input.intent, input.role)
  const snapshotSummary = input.conversationSummary
    ? `${snapshotBase}\n历史对话摘要：\n${input.conversationSummary}`
    : snapshotBase
  const tasks = buildSubagentTasks({
    question,
    domains,
    snapshotSummary,
    requiresContext,
  })

  const reasonParts: string[] = []
  if (crossDomain) {
    reasonParts.push(`命中 ${domainHits.length} 个业务域`)
  }
  if (COMPLEX_HINTS.test(question)) reasonParts.push('问题包含归因/对比/诊断等复杂诉求')
  if (forced) reasonParts.push('调用方强制拆解')

  return {
    mode: 'lead',
    domains,
    tasks,
    reason: reasonParts.join('；') || '进入多域并发编排',
    complexityScore,
    requiresContext,
  }
}

export function buildSnapshotSummary(question: string, intent: string, role?: string): string {
  return [
    `主线程问题：${String(question).slice(0, 240)}`,
    `意图：${intent}`,
    `当前角色：${role || 'ops_staff'}`,
    '约束：结论中的每个经营数字必须绑定证据，不得臆造；写操作必须转人工审批。',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// 子任务执行
// ---------------------------------------------------------------------------

export interface SubagentDeps {
  db: DbExecutor
  tenantId: number
  role: string
  agent: AgentConfig | null
  /** 按域读取 Agent 配置（不同域可有不同工具白名单与风险上限） */
  agentForKey?: (domain: DomainAgentKey) => Promise<AgentConfig | null>
  /** 可选：数据权限范围（与 Run Engine 保持一致） */
  scope?: string[] | null
  /** 可选：受控 Handoff 最大级联深度（默认 2） */
  maxHandoffDepth?: number
  /** 可选：Handoff 上下文裁剪策略（默认 summary） */
  handoffContextPolicy?: HandoffContextPolicy
  onProgress?: (event: {
    type: 'subagent.started' | 'subagent.step' | 'subagent.completed'
    payload: Record<string, unknown>
  }) => Promise<void> | void
}

export interface HitlRequest {
  id: string
  question: string
  tool?: string
  riskTier: string
  reason: string
  approvalUrl: string
  actions: string[]
}

export interface SubagentRunResult {
  domain: DomainAgentKey
  label: string
  contextMode: SubagentContextMode
  subQuestion: string
  matchedHits: string[]
  plan: Plan | null
  steps: ExecutedStep[]
  claims: ClaimItem[]
  headline: string
  risks: string[]
  actions: string[]
  caveats: string[]
  verification: VerificationResult | null
  durationMs: number
  error?: string
  hitl: HitlRequest[]
  evidence?: EvidencePacket
}

export function buildHitlRequest(input: {
  question: string
  tool?: string
  riskTier?: string
  reason: string
}): HitlRequest {
  return {
    id: `hitl_${crypto.randomBytes(6).toString('hex')}`,
    question: input.question,
    tool: input.tool,
    riskTier: input.riskTier || 'R2',
    reason: input.reason,
    approvalUrl: '/api/v1/ai/approvals',
    actions: ['approve', 'reject', 'edit'],
  }
}

async function executeSubagentTask(
  task: SubagentTask,
  deps: SubagentDeps
): Promise<SubagentRunResult> {
  const startedAt = Date.now()
  const localEvidence = createEvidencePacket()
  const steps: ExecutedStep[] = []
  const hitl: HitlRequest[] = []

  try {
    const plan = await planByRules({ question: task.subQuestion, role: deps.role })
    const agent = deps.agentForKey ? await deps.agentForKey(task.domain) : deps.agent
    let seq = 0
    // ── DoomLoopGuard（方案 3 P0-3）：per-task 实例，覆盖 REPEATED_ACTION / REPEATED_FAILURE ──
    const guard = new DoomLoopGuard()
    const doomNotes: string[] = []

    for (const call of plan.calls) {
      // 执行前判定：熔断短路 / 重复指纹跳过（skip 的调用不 record，避免计数虚增）
      const guardCheck = guard.check(call.tool, call.args)
      if (guardCheck.action === 'circuit_break') {
        doomNotes.push(guardCheck.reason || 'DoomLoopGuard 熔断，剩余步骤短路')
        break
      }
      if (guardCheck.action === 'skip_repeat') {
        doomNotes.push(guardCheck.reason || `跳过重复调用：${call.tool}`)
        continue
      }
      const toolDef = getTool(call.tool)
      const policy = await resolveToolPolicy(deps.db, deps.tenantId, {
        name: call.tool,
        riskLevel: toolDef?.riskLevel || 'read_only',
      })
      if (policy.effect === 'deny') {
        throw new Error(`工具被拒绝：${policy.reason}`)
      }
      const agentPolicy = checkToolAllowed(agent, {
        name: call.tool,
        riskLevel: toolDef?.riskLevel || 'read_only',
      })
      if (!agentPolicy.allowed) {
        throw new Error(`工具被拒绝：${agentPolicy.reason}`)
      }

      // 写操作 / 需审批操作：第 1 步就转 HITL，不执行任何写入
      if (policy.effect === 'require_approval') {
        hitl.push(
          buildHitlRequest({
            question: task.subQuestion,
            tool: call.tool,
            riskTier: policy.tier,
            reason: policy.reason,
          })
        )
        continue
      }

      seq += 1
      const stepStart = Date.now()
      let output: unknown
      let rowCount: number
      try {
        const executed = await executeToolCall(call, deps.scope ?? null, deps.db)
        output = executed.output
        rowCount = executed.rowCount
      } catch (err) {
        guard.record(call.tool, call.args, false, (err as Error)?.message)
        if (guard.isBroken()) {
          doomNotes.push(`REPEATED_FAILURE：${call.tool} 同构错误连续失败，剩余步骤已短路`)
          break
        }
        throw err
      }
      guard.record(call.tool, call.args, true)
      const step: ExecutedStep = {
        seq,
        role: 'executor',
        toolName: call.tool,
        input: call.args,
        output,
        rowCount,
        durationMs: Date.now() - stepStart,
      }
      steps.push(step)
      extractEvidenceFromStep(call.tool, call.args, output, localEvidence)
      await deps.onProgress?.({
        type: 'subagent.step',
        payload: {
          domain: task.domain,
          seq,
          tool: call.tool,
          rowCount,
          contextMode: task.contextMode,
        },
      })
    }

    if (steps.length === 0) {
      return {
        domain: task.domain,
        label: task.label,
        contextMode: task.contextMode,
        subQuestion: task.subQuestion,
        matchedHits: task.matchedHits,
        plan,
        steps,
        claims: [],
        headline: hitl.length > 0 ? '该子任务包含写操作，已转为人工审批' : '该子任务未产生可执行步骤',
        risks: [],
        actions: hitl.length > 0 ? ['请在审批中心确认后再执行写操作'] : [],
        caveats: [...doomNotes],
        verification: null,
        durationMs: Date.now() - startedAt,
        hitl,
        evidence: localEvidence,
      }
    }

    const draft = synthesizeTemplateReport(plan, steps, localEvidence)
    const verification = verifyClaimPacket(draft, localEvidence)
    return {
      domain: task.domain,
      label: task.label,
      contextMode: task.contextMode,
      subQuestion: task.subQuestion,
      matchedHits: task.matchedHits,
      plan,
      steps,
      claims: verification.sanitizedPacket.claims,
      headline: verification.sanitizedPacket.headline,
      risks: verification.sanitizedPacket.risks,
      actions: verification.sanitizedPacket.actions,
      caveats: [...verification.sanitizedPacket.caveats, ...doomNotes],
      verification,
      durationMs: Date.now() - startedAt,
      hitl,
      evidence: localEvidence,
    }
  } catch (err) {
    return {
      domain: task.domain,
      label: task.label,
      contextMode: task.contextMode,
      subQuestion: task.subQuestion,
      matchedHits: task.matchedHits,
      plan: null,
      steps,
      claims: [],
      headline: '子任务执行失败',
      risks: [],
      actions: [],
      caveats: [(err as Error)?.message || String(err)],
      verification: null,
      durationMs: Date.now() - startedAt,
      error: (err as Error)?.message || String(err),
      hitl,
      evidence: localEvidence,
    }
  }
}

/** 有界并发：避免一次打爆数据库连接池 */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (true) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/** 把子任务的局部证据并入全局证据包，并返回 旧ID→全局ID 映射 */
export function mergeEvidenceInto(global: EvidencePacket, local: EvidencePacket): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of local.items) {
    const added = global.add({ ...item, parents: [] })
    map.set(item.id, added.id)
  }
  // 二次回填血缘，保证派生值仍能回溯到事实
  for (const item of local.items) {
    const globalId = map.get(item.id)
    if (!globalId || item.parents.length === 0) continue
    const target = global.byId.get(globalId)
    if (target) target.parents = item.parents.map((pid) => map.get(pid) || pid)
  }
  return map
}

export interface LeadExecutionResult {
  decision: LeadDecision
  tasks: SubagentTask[]
  results: SubagentRunResult[]
  steps: ExecutedStep[]
  evidence: EvidencePacket
  verification: VerificationResult
  markdown: string
  hitl: HitlRequest[]
  uiBlocks: UiBlock[]
  handoffs?: HandoffTraceRecord[]
  durationMs: number
}

export interface UiBlock {
  type: 'table' | 'comparison' | 'alert'
  title: string
  columns?: string[]
  rows?: Array<Array<string | number>>
  items?: string[]
  tone?: 'neutral' | 'warning' | 'success'
}

export async function runLeadAgent(
  decision: LeadDecision,
  deps: SubagentDeps
): Promise<LeadExecutionResult> {
  const startedAt = Date.now()
  const globalEvidence = createEvidencePacket()
  const allHitl: HitlRequest[] = []

  const results = await mapWithConcurrency(decision.tasks, 3, async (task) => {
    await deps.onProgress?.({
      type: 'subagent.started',
      payload: {
        domain: task.domain,
        label: task.label,
        contextMode: task.contextMode,
        subQuestion: task.subQuestion,
        matchedHits: task.matchedHits,
      },
    })
    const result = await executeSubagentTask(task, deps)
    await deps.onProgress?.({
      type: 'subagent.completed',
      payload: {
        domain: task.domain,
        ok: !result.error,
        headline: result.headline,
        stepCount: result.steps.length,
        durationMs: result.durationMs,
      },
    })
    return result
  })

  const { allResults, handoffs } = await runControlledHandoffs(results, deps)

  // 证据合并 + 断言 ID 重映射
  const allClaims: ClaimItem[] = []
  for (const result of allResults) {
    allHitl.push(...result.hitl)
    if (!result.evidence) continue
    const idMap = mergeEvidenceInto(globalEvidence, result.evidence)
    for (const claim of result.claims) {
      allClaims.push({
        ...claim,
        evidence_ids: (claim.evidence_ids || []).map((id) => idMap.get(id) || id),
      })
    }
  }

  // 全局序号：持久化 ai_v2_step 要求 (run_id, seq) 唯一
  const steps: ExecutedStep[] = []
  let seq = 0
  for (const result of allResults) {
    for (const step of result.steps) {
      seq += 1
      steps.push({ ...step, seq })
    }
  }

  const risks = allResults.flatMap((r) => r.risks)
  const actions = allResults.flatMap((r) => r.actions)
  const caveats = allResults.flatMap((r) => r.caveats)
  const failed = allResults.filter((r) => r.error)

  const combinedDraft = {
    headline: buildLeadHeadline(allResults),
    claims: allClaims,
    risks,
    actions,
    caveats: failed.length > 0 ? [...caveats, ...failed.map((r) => `${r.label}：${r.error}`)] : caveats,
    engine: 'rule' as const,
    verdict: 'verified' as const,
  }
  const verification = verifyClaimPacket(combinedDraft, globalEvidence)
  const markdown = renderLeadMarkdown(decision, allResults, verification, handoffs)

  return {
    decision,
    tasks: decision.tasks,
    results: allResults,
    steps,
    evidence: globalEvidence,
    verification,
    markdown,
    hitl: allHitl,
    uiBlocks: buildUiBlocks(allResults, globalEvidence, verification),
    handoffs,
    durationMs: Date.now() - startedAt,
  }
}

async function runControlledHandoffs(
  initialResults: SubagentRunResult[],
  deps: SubagentDeps
): Promise<{ allResults: SubagentRunResult[]; handoffs: HandoffTraceRecord[] }> {
  const allResults = [...initialResults]
  const executedDomains = new Set<DomainAgentKey>(initialResults.map((r) => r.domain))
  const handoffs: HandoffTraceRecord[] = []
  const maxDepth = deps.maxHandoffDepth ?? 2
  if (maxDepth <= 0) return { allResults, handoffs }

  // 支持按广度队列受控级联转交，同时严格禁止同域重复或成环
  const queue: Array<{ result: SubagentRunResult; chain: DomainAgentKey[] }> = initialResults.map((r) => ({
    result: r,
    chain: [r.domain],
  }))

  while (queue.length > 0) {
    const current = queue.shift()!
    if (current.result.error) continue

    const nextHandoff = detectDownstreamHandoff({
      sourceDomain: current.result.domain,
      claims: current.result.claims,
      risks: current.result.risks,
      subQuestion: current.result.subQuestion,
      executedDomains,
      chain: current.chain,
      maxDepth,
      contextPolicy: deps.handoffContextPolicy || 'summary',
    })
    if (!nextHandoff) continue

    executedDomains.add(nextHandoff.toAgent)
    const callerAgent = deps.agentForKey
      ? await deps.agentForKey(nextHandoff.fromAgent)
      : deps.agent
    const rawTargetAgent = deps.agentForKey
      ? await deps.agentForKey(nextHandoff.toAgent)
      : deps.agent
    const narrowedTarget = narrowAgentConfigForHandoff(
      callerAgent,
      rawTargetAgent,
      nextHandoff.toAgent
    )

    const targetSpec = getSubagentSpec(nextHandoff.toAgent)
    const handoffQuestion = buildHandoffQuestion({
      toAgent: nextHandoff.toAgent,
      fromLabel: current.result.label,
      reason: nextHandoff.reason,
      originQuestion: current.result.subQuestion,
      contextPolicy: nextHandoff.contextPolicy,
      priorClaims: current.result.claims,
      priorRisks: current.result.risks,
      priorEvidence: current.result.evidence?.items,
    })

    const handoffTask: SubagentTask = {
      domain: nextHandoff.toAgent,
      label: targetSpec.label,
      subQuestion: handoffQuestion,
      contextMode: nextHandoff.contextPolicy === 'none' ? 'isolated' : 'snapshot',
      matchedHits: [`handoff:${nextHandoff.fromAgent}`],
    }

    await deps.onProgress?.({
      type: 'subagent.started',
      payload: {
        domain: handoffTask.domain,
        label: handoffTask.label,
        contextMode: handoffTask.contextMode,
        subQuestion: handoffTask.subQuestion,
        matchedHits: handoffTask.matchedHits,
        handoffFrom: nextHandoff.fromAgent,
        handoffChain: nextHandoff.chain,
        contextPolicy: nextHandoff.contextPolicy,
      },
    })

    const handoffResult = await executeSubagentTask(handoffTask, {
      ...deps,
      agent: narrowedTarget,
      agentForKey: async () => narrowedTarget,
    })

    await deps.onProgress?.({
      type: 'subagent.completed',
      payload: {
        domain: handoffTask.domain,
        ok: !handoffResult.error,
        headline: handoffResult.headline,
        stepCount: handoffResult.steps.length,
        durationMs: handoffResult.durationMs,
        handoffFrom: nextHandoff.fromAgent,
        handoffChain: nextHandoff.chain,
      },
    })

    allResults.push(handoffResult)
    handoffs.push({
      fromAgent: nextHandoff.fromAgent,
      toAgent: nextHandoff.toAgent,
      reason: nextHandoff.reason,
      contextPolicy: nextHandoff.contextPolicy,
      chain: nextHandoff.chain,
      narrowedCeiling: narrowedTarget.riskCeiling,
      ok: !handoffResult.error,
    })
    queue.push({ result: handoffResult, chain: nextHandoff.chain })
  }

  return { allResults, handoffs }
}

function buildLeadHeadline(results: SubagentRunResult[]): string {
  const ok = results.filter((r) => !r.error && r.claims.length > 0)
  if (ok.length === 0) return '多域协同分析未产生可用结论'
  return `已由 ${ok.length} 个域 Agent 并发完成拆解：${ok.map((r) => r.label).join('、')}`
}

function renderLeadMarkdown(
  decision: LeadDecision,
  results: SubagentRunResult[],
  verification: VerificationResult,
  handoffs: HandoffTraceRecord[] = []
): string {
  const lines: string[] = []
  lines.push('### 💡 多域协同结论')
  lines.push(`**${buildLeadHeadline(results)}**`)
  lines.push('')
  lines.push('#### 🧭 任务拆解与上下文模式')
  for (const task of decision.tasks) {
    const note = task.contextMode === 'snapshot' ? '主线程快照' : '独立上下文'
    lines.push(`- **${task.label}**（${note}）：${task.matchedHits.join('、') || '综合视角'}`)
  }
  lines.push('')

  if (handoffs.length > 0) {
    lines.push('#### 🤝 域间受控转交（Handoff）')
    for (const h of handoffs) {
      lines.push(
        `- ${h.chain.join(' → ')}（上下文：${h.contextPolicy}，权限上限：${h.narrowedCeiling}）：${h.reason}`
      )
    }
    lines.push('')
  }

  for (const result of results) {
    lines.push(`#### 📊 ${result.label}`)
    if (result.error) {
      lines.push(`- ⚠️ 该子任务执行失败：${result.error}`)
      lines.push('')
      continue
    }
    if (result.claims.length === 0) {
      lines.push(`- ${result.headline}`)
      if (result.hitl.length > 0) lines.push('- 写操作已转为人工审批，未执行任何变更')
      lines.push('')
      continue
    }
    lines.push(`**${result.headline}**`)
    for (const claim of result.claims) lines.push(`- ${claim.text}`)
    lines.push('')
  }

  const risks = results.flatMap((r) => r.risks)
  if (risks.length > 0) {
    lines.push('#### ⚠️ 风险与异动')
    for (const risk of risks) lines.push(`- ${risk}`)
    lines.push('')
  }

  const actions = results.flatMap((r) => r.actions)
  if (actions.length > 0) {
    lines.push('#### 🎯 经营建议')
    actions.forEach((action, index) => lines.push(`${index + 1}. ${action}`))
    lines.push('')
  }

  const caveats = results.flatMap((r) => r.caveats)
  if (caveats.length > 0) {
    lines.push('#### 🧪 口径与样本提示')
    for (const caveat of caveats) lines.push(`- ${caveat}`)
    lines.push('')
  }

  const verifyText = verification.passed
    ? `全量 ${verification.checkedCount} 个核心数据指标 100% 溯源通过（零大模型幻觉计算）`
    : `${verification.matchedCount}/${verification.checkedCount} 个指标已核验`
  lines.push(`> [!NOTE]\n> 🛡️ **数据真实性核验**：${verifyText}\n`)
  return lines.join('\n')
}

function buildUiBlocks(
  results: SubagentRunResult[],
  evidence: EvidencePacket,
  verification: VerificationResult
): UiBlock[] {
  const blocks: UiBlock[] = []
  if (evidence.items.length > 0) {
    blocks.push({
      type: 'table',
      title: '证据指标',
      columns: ['指标', '数值', '口径'],
      rows: evidence.items.slice(0, 12).map((item) => [
        item.label || item.metric,
        Number.isFinite(item.value) ? Number(item.value.toFixed(2)) : 0,
        item.scope || 'all',
      ]),
      tone: 'neutral',
    })
  }
  const risks = results.flatMap((r) => r.risks)
  if (risks.length > 0) {
    blocks.push({ type: 'alert', title: '风险提示', items: risks.slice(0, 6), tone: 'warning' })
  }
  if (!verification.passed) {
    blocks.push({
      type: 'alert',
      title: '核验未完全通过',
      items: [verification.rejectionReason || `${verification.unmatchedItems.length} 个数字未溯源`],
      tone: 'warning',
    })
  }
  return blocks
}

// ---------------------------------------------------------------------------
// 长对话压缩（Summarization）
// ---------------------------------------------------------------------------

export interface ConversationTurn {
  role: string
  content: string
}

export interface CompressionResult {
  summary: string
  compressed: boolean
  originalChars: number
  keptTurns: number
  summarizedTurns: number
}

const SENTENCE_SPLIT = /[。！？!?\n]+/

function firstSentence(text: string, maxLength = 60): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const [first] = clean.split(SENTENCE_SPLIT)
  return (first || clean).slice(0, maxLength)
}

/**
 * 抽取式摘要：保留最近 N 轮原文，旧轮次压成一句话要点。
 * 不调用 LLM，保证长会话压缩在任何模型不可用时都能工作。
 */
export function compressConversationHistory(
  history: ConversationTurn[],
  options: { keepRecentTurns?: number; maxChars?: number } = {}
): CompressionResult {
  const keepRecentTurns = Math.max(2, options.keepRecentTurns ?? 4)
  const maxChars = Math.max(200, options.maxChars ?? 1200)
  const turns = (history || []).filter((turn) => String(turn.content || '').trim())
  const originalChars = turns.reduce((sum, turn) => sum + String(turn.content).length, 0)

  if (turns.length <= keepRecentTurns) {
    return {
      summary: turns.map((turn) => `${turn.role}: ${String(turn.content).slice(0, 120)}`).join('\n'),
      compressed: false,
      originalChars,
      keptTurns: turns.length,
      summarizedTurns: 0,
    }
  }

  const older = turns.slice(0, turns.length - keepRecentTurns)
  const recent = turns.slice(-keepRecentTurns)
  const lines: string[] = ['【历史对话摘要】']
  for (const turn of older) {
    const label = turn.role === 'user' ? '用户' : '助手'
    const sentence = firstSentence(turn.content)
    if (sentence) lines.push(`- ${label}：${sentence}`)
    if (lines.join('\n').length >= maxChars) break
  }
  lines.push('【最近对话】')
  for (const turn of recent) {
    const label = turn.role === 'user' ? '用户' : '助手'
    lines.push(`- ${label}：${String(turn.content).slice(0, 200)}`)
  }

  const summary = lines.join('\n').slice(0, maxChars)
  return {
    summary,
    compressed: true,
    originalChars,
    keptTurns: recent.length,
    summarizedTurns: older.length,
  }
}

/** 问题是否包含写操作意图（用于在 Lead 层提前转 HITL） */
export function detectWriteIntent(question: string): { write: boolean; hits: string[] } {
  const patterns = [
    '暂停', '开启', '关闭', '调整预算', '改价', '降价', '提价', '上架', '下架',
    '创建任务', '提交', '执行', '删除', '更新价格', '审批通过', '驳回', '投放', '停止投放',
    '改成', '改为', '设置为', '设为', '调成', '调为', '送审', '发起审批', '修改价格', '调整价格',
  ]
  const q = String(question || '').trim()
  if (!q) return { write: false, hits: [] }
  // 只读语境排除：查询/统计/复盘类问句不应被关键词误判为写操作
  const readOnlyContext =
    /(执行情况|执行率|执行进度|执行中|提交量|提交数|已提交|提交记录|待审批|审批记录|审批历史|审批流程|审批进度|驳回率|驳回记录|投放效果|投放数据|投放复盘|下架原因|改价记录|调价历史|降价幅度|设置项|当前设置|配置项)/.test(
      q
    )
  if (readOnlyContext) return { write: false, hits: [] }
  const hits = patterns.filter((p) => q.includes(p))
  if (/预算/.test(q) && /(调整|修改|调高|调低|增加|减少|下调|上调|调到|改成|改为)/.test(q)) {
    hits.push('调整预算')
  }
  // 「把 X 改成/设为 <数字>」这类改值指令，即使没命中中文动词也要拦
  if (/(改成|改为|设为|设置为|调成|调为)/.test(q) && /\d/.test(q)) {
    hits.push('改值指令')
  }
  return { write: hits.length > 0, hits: Array.from(new Set(hits)) }
}
