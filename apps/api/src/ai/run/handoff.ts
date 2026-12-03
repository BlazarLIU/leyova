/**
 * ai/run/handoff.ts — 受控 Agent-to-Agent Handoff 与上下文/权限收敛（方案 3 P1-1）
 *
 * 设计参照 PraisonAI `agent/handoff.ts` & `agent/handoff-context.ts`：
 *   1. 环路检测与深度上限：维护 handoffChain，拒绝 A -> B -> A 闭环与超深链条（触发 CIRCULAR_PLAN 信号）；
 *   2. 工具权限单调收窄：交接后目标专家只能继承 caller ∩ target 的权限交集与较低风险上限，绝不越权提权；
 *   3. 显式上下文裁剪策略（ContextPolicy: none / summary / last_n）：控制跨专家传递的上下文长度。
 */

import type { ClaimItem } from '../contract/claim.js'
import type { EvidenceItem } from '../contract/evidence.js'
import { getTool } from '../tool-registry.js'
import { riskTierOf, tierValue, type AgentConfig, type RiskCeiling } from './agent-config.js'
import type { DomainAgentKey } from './agent-router.js'
import type { DoomSignal } from './doom-loop.js'
import { getSubagentSpec } from './subagents.js'

export type HandoffContextPolicy = 'none' | 'summary' | 'last_n'

export interface ValidateHandoffInput {
  fromAgent: DomainAgentKey
  toAgent: DomainAgentKey
  chain: DomainAgentKey[]
  maxDepth?: number
}

export interface ValidateHandoffOutcome {
  allowed: boolean
  code?: 'SELF_HANDOFF' | 'HANDOFF_CYCLE' | 'HANDOFF_MAX_DEPTH'
  signal?: DoomSignal
  reason?: string
  nextChain: DomainAgentKey[]
}

export interface HandoffTraceRecord {
  fromAgent: DomainAgentKey
  toAgent: DomainAgentKey
  reason: string
  contextPolicy: HandoffContextPolicy
  chain: DomainAgentKey[]
  narrowedCeiling: RiskCeiling
  ok: boolean
}

export function validateHandoff(input: ValidateHandoffInput): ValidateHandoffOutcome {
  const maxDepth = Math.max(0, Math.floor(input.maxDepth ?? 2))
  const currentChain: DomainAgentKey[] =
    input.chain.length > 0 ? [...input.chain] : [input.fromAgent]

  if (input.fromAgent === input.toAgent) {
    return {
      allowed: false,
      code: 'SELF_HANDOFF',
      signal: 'CIRCULAR_PLAN',
      reason: `禁止自转交：${input.fromAgent} 不能向自身发起 Handoff`,
      nextChain: currentChain,
    }
  }

  if (currentChain.includes(input.toAgent)) {
    return {
      allowed: false,
      code: 'HANDOFF_CYCLE',
      signal: 'CIRCULAR_PLAN',
      reason: `CIRCULAR_PLAN：检测到 Handoff 环路（${[...currentChain, input.toAgent].join(' -> ')}）`,
      nextChain: currentChain,
    }
  }

  const currentHops = Math.max(0, currentChain.length - 1)
  if (currentHops >= maxDepth) {
    return {
      allowed: false,
      code: 'HANDOFF_MAX_DEPTH',
      reason: `达到 Handoff 最大深度上限（maxDepth=${maxDepth}），拒绝继续转交至 ${input.toAgent}`,
      nextChain: currentChain,
    }
  }

  return {
    allowed: true,
    nextChain: [...currentChain, input.toAgent],
  }
}

/**
 * 工具权限单调收窄：目标专家的可用风险上限取 min(caller, target)，白名单取交集，
 * 且若调用方未配置白名单（仅允许 read_only），目标专家即便配置了写工具白名单也只保留只读工具。
 */
export function narrowAgentConfigForHandoff(
  caller: AgentConfig | null,
  target: AgentConfig | null,
  targetAgentKey: DomainAgentKey
): AgentConfig {
  const callerCeiling: RiskCeiling = caller?.riskCeiling || 'R0'
  const targetCeiling: RiskCeiling = target?.riskCeiling || 'R2'
  const narrowedCeiling: RiskCeiling =
    tierValue(callerCeiling) <= tierValue(targetCeiling) ? callerCeiling : targetCeiling

  const callerList = caller?.toolAllowlist || []
  const targetList = target?.toolAllowlist || []

  let narrowedAllowlist: string[] = []
  const withinCeiling = (toolName: string): boolean => {
    const def = getTool(toolName)
    const tier = riskTierOf(def?.riskLevel || 'read_only')
    return tierValue(tier) <= tierValue(narrowedCeiling)
  }

  if (callerList.length > 0 && targetList.length > 0) {
    const targetSet = new Set(targetList)
    narrowedAllowlist = callerList.filter((name) => targetSet.has(name) && withinCeiling(name))
  } else if (callerList.length > 0) {
    narrowedAllowlist = callerList.filter((name) => {
      const def = getTool(name)
      return (def?.riskLevel || 'read_only') === 'read_only' && withinCeiling(name)
    })
  } else if (targetList.length > 0) {
    narrowedAllowlist = targetList.filter((name) => {
      const def = getTool(name)
      return (def?.riskLevel || 'read_only') === 'read_only' && withinCeiling(name)
    })
  }

  const spec = getSubagentSpec(targetAgentKey)
  return {
    agentKey: target?.agentKey || targetAgentKey,
    name: target?.name || spec.label,
    description: target?.description || spec.focus,
    systemPrompt: target?.systemPrompt || '',
    soul: target?.soul || {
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
    toolAllowlist: narrowedAllowlist,
    riskCeiling: narrowedCeiling,
    outputContract: target?.outputContract || {},
    isEnabled: target?.isEnabled ?? true,
  }
}

export interface BuildHandoffQuestionInput {
  toAgent: DomainAgentKey
  fromLabel: string
  reason: string
  originQuestion: string
  contextPolicy: HandoffContextPolicy
  priorClaims?: ClaimItem[]
  priorRisks?: string[]
  priorEvidence?: EvidenceItem[]
  lastN?: number
}

export function buildHandoffQuestion(input: BuildHandoffQuestionInput): string {
  const spec = getSubagentSpec(input.toAgent)
  const extra = spec.metricHints
    .filter((hint) => !input.originQuestion.includes(hint))
    .slice(0, 3)
  const header = `${spec.focus}（由 ${input.fromLabel} 转交协作，原因：${input.reason}）。原问题：${input.originQuestion}${
    extra.length > 0 ? `；重点核查：${extra.join('、')}` : ''
  }`

  if (input.contextPolicy === 'none') {
    return header
  }

  const limit = Math.max(1, input.lastN ?? 3)
  const claims = input.priorClaims || []
  const risks = input.priorRisks || []
  const evidence = input.priorEvidence || []

  if (input.contextPolicy === 'last_n') {
    const recentClaims = claims.slice(-limit).map((c) => c.text.slice(0, 120))
    const recentRisks = risks.slice(-limit).map((r) => r.slice(0, 120))
    const parts = [header]
    if (recentClaims.length > 0) parts.push(`上游最近结论：${recentClaims.join('；')}`)
    if (recentRisks.length > 0) parts.push(`上游识别风险：${recentRisks.join('；')}`)
    return parts.join('\n')
  }

  // summary：提炼结论关键词 + 证据编号概览，控制 Token 膨胀
  const parts = [header]
  if (claims.length > 0) {
    parts.push(`上游结论摘要（共 ${claims.length} 条）：${claims.slice(0, 2).map((c) => c.text.slice(0, 100)).join('；')}`)
  }
  if (risks.length > 0) {
    parts.push(`上游风险提示：${risks.slice(0, 2).join('；')}`)
  }
  if (evidence.length > 0) {
    const refs = evidence.slice(0, 4).map((e) => `${e.label || e.metric}=${e.value}`).join('，')
    parts.push(`已有证据概览：${refs}`)
  }
  return parts.join('\n')
}

export interface DetectedDownstreamHandoff {
  fromAgent: DomainAgentKey
  toAgent: DomainAgentKey
  reason: string
  contextPolicy: HandoffContextPolicy
  chain: DomainAgentKey[]
}

const COMPLIANCE_ESCALATION_RE = /违禁|违规|极限词|广告法|处罚|红线|合规|限流|话术审核/
const FINANCE_ESCALATION_RE = /亏损|净利|毛利|赔付|保本|退货损|低利润|净roi/i

/**
 * 确定性下游交接检测：当先遣域专家识别到合规红线或利润底线信号，且对应领域尚未参与时，
 * 发起受控 Handoff；自动跳过已执行域及环路。
 */
export function detectDownstreamHandoff(input: {
  sourceDomain: DomainAgentKey
  claims: ClaimItem[]
  risks: string[]
  subQuestion: string
  executedDomains: ReadonlySet<DomainAgentKey>
  chain: DomainAgentKey[]
  maxDepth?: number
  contextPolicy?: HandoffContextPolicy
}): DetectedDownstreamHandoff | null {
  const signalText = [
    ...input.risks,
    ...input.claims.map((c) => c.text),
    input.subQuestion,
  ].join('\n')

  const candidates: Array<{ toAgent: DomainAgentKey; reason: string; matched: boolean }> = [
    {
      toAgent: 'compliance_advisor',
      reason: '上游分析触发合规红线或话术风险关键词，联动合规风控专家协同复核',
      matched:
        input.sourceDomain !== 'compliance_advisor' &&
        COMPLIANCE_ESCALATION_RE.test(signalText),
    },
    {
      toAgent: 'finance',
      reason: '上游发现利润、赔付或保本 ROI 异常信号，联动财务核算专家核对底线口径',
      matched:
        (input.sourceDomain === 'ads_ops' || input.sourceDomain === 'merchandising') &&
        FINANCE_ESCALATION_RE.test(signalText),
    },
  ]

  for (const candidate of candidates) {
    if (!candidate.matched) continue
    if (input.executedDomains.has(candidate.toAgent)) continue
    const validation = validateHandoff({
      fromAgent: input.sourceDomain,
      toAgent: candidate.toAgent,
      chain: input.chain,
      maxDepth: input.maxDepth,
    })
    if (!validation.allowed) continue
    return {
      fromAgent: input.sourceDomain,
      toAgent: candidate.toAgent,
      reason: candidate.reason,
      contextPolicy: input.contextPolicy || 'summary',
      chain: validation.nextChain,
    }
  }

  return null
}
