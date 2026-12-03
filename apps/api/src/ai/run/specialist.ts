/**
 * ai/run/specialist.ts — 直播电商全栈专家推理通道（Open-Ended + Multimodal + Evidence Grounded）
 *
 * 职责：
 *   1. 区分「纯取数快通道」与「需要大模型综合解答的直播电商通用/复杂/带附件问题」；
 *   2. 聚合：已核验工具证据包 + 知识库 Wiki 引用 + ACL 记忆 + 长对话压缩摘要 + 上传表格/图片；
 *   3. 调用 streamChat（含图片自动路由 'multimodal' 槽位）；LLM 不可用时无缝交还规则引擎兜底。
 */

import type { DbExecutor } from '../../lib/db.js'
import type { EvidencePacket } from '../contract/evidence.js'
import type { ExecutedStep } from '../engine/executor.js'
import { mapQuestionToSchema } from '../engine/planner/schema-mapper.js'
import { streamChat } from '../llm/gateway.js'
import type { ChatContentPart, ChatMessage } from '../llm/provider.js'
import type { PreparedChatAttachment } from './attachments.js'
import type { Citation } from './knowledge.js'
import type { MemoryContextItem } from './memory.js'
import { formatAgentSoulPrompt, type AgentConfig } from './agent-config.js'

const ADVISORY_OR_OPEN_HINTS =
  /怎么|如何|为什么|话术|脚本|方案|建议|策略|规划|选品|排品|起号|冷启动|留人|逼单|承接|投流技巧|玩法|规则|红线|违禁|处罚|合规|能不能|区别|流程|清单|优化|诊断/

export interface SpecialistDecisionInput {
  question: string
  intent: string
  isLeadMode: boolean
  attachments?: PreparedChatAttachment[]
}

/** 判断问题是否应进入直播电商专家大模型协同生成 */
export async function shouldUseSpecialistLlm(input: SpecialistDecisionInput): Promise<{
  useSpecialist: boolean
  reason: string
}> {
  if ((input.attachments?.length || 0) > 0) {
    return { useSpecialist: true, reason: '包含上传图片或表格附件，启用专家多模态解析' }
  }
  if (input.isLeadMode) {
    return { useSpecialist: true, reason: '跨域/复杂诊断任务，启用专家综合推演' }
  }
  if (input.intent === 'smalltalk' || input.intent === 'clarify') {
    return { useSpecialist: true, reason: '开放对话/能力咨询，启用直播电商专家作答' }
  }

  const mapped = await mapQuestionToSchema(input.question)
  if (mapped.metrics.length === 0) {
    return { useSpecialist: true, reason: '通用直播电商实操/策略/规则问题（非单指标取数）' }
  }
  if (ADVISORY_OR_OPEN_HINTS.test(input.question)) {
    return { useSpecialist: true, reason: '含策略建议/归因解读意图，结合实时证据由专家大模型生成结论' }
  }
  return { useSpecialist: false, reason: '单一指标取数走规则快通道' }
}

function buildEvidenceBlock(evidence: EvidencePacket, steps: ExecutedStep[]): string {
  if (evidence.items.length === 0 && steps.length === 0) {
    return '（本次未查询到店铺结构化实时指标，请从直播电商专业方法论或知识依据作答，禁止编造店铺真实历史数据。）'
  }
  const lines: string[] = []
  for (const item of evidence.items.slice(0, 24)) {
    const num = Number.isFinite(item.value) ? item.value : 'NULL'
    lines.push(`- [${item.id}] ${item.label}（${item.metric}）：${num} ${item.unit || ''}`.trim())
  }
  for (const step of steps.slice(0, 6)) {
    if (step.rowCount > 0 && Array.isArray((step.output as any)?.rows)) {
      const sample = JSON.stringify((step.output as any).rows.slice(0, 5))
      lines.push(`- 工具 ${step.toolName} 明细采样（共 ${step.rowCount} 行）：${sample.slice(0, 500)}`)
    }
  }
  return lines.join('\n')
}

export interface SpecialistRunInput {
  db: DbExecutor
  tenantId: number
  runId: string
  question: string
  intent?: string
  role: string
  agent?: AgentConfig | null
  conversationSummary?: string
  evidence: EvidencePacket
  steps: ExecutedStep[]
  citations: Citation[]
  memories: MemoryContextItem[]
  attachments?: PreparedChatAttachment[]
  onDelta: (delta: string) => Promise<void>
}

export interface SpecialistRunOutcome {
  ok: boolean
  markdown: string
  model?: string
  inputTokens?: number
  outputTokens?: number
  durationMs: number
  reason?: string
}

export function buildSpecialistMessages(input: Omit<SpecialistRunInput, 'db' | 'tenantId' | 'runId' | 'onDelta'>): {
  messages: ChatMessage[]
  hasImages: boolean
} {
  const imageUrls = (input.attachments || [])
    .map((a) => a.imageDataUrl)
    .filter((u): u is string => Boolean(u))
  const tableBlocks = (input.attachments || [])
    .filter((a) => a.tableSummary)
    .map((a) => `#### 附件表格：${a.name}\n${a.tableSummary}`)

  const soulBlock = formatAgentSoulPrompt(input.agent)
  const systemPrompt = [
    '你是 Leyova（丽优哇）专精直播电商的 AI 经营决策与合规专家，服务抖音、快手、微信视频号三大直播平台团队。',
    soulBlock ? `\n### 当前 Agent SOUL 人格设定\n${soulBlock}\n` : '',
    '核心原则：',
    '1. 事实零幻觉：引用店铺历史经营数据时，必须严格使用下方「已核验数据证据包」中的精确数值并保留原口径（下单/支付/结算、T+0/T+15/T+30），不得编造未查到的店铺真实 GMV、订单或投产比。',
    '2. 专业实操性：遇到话术设计、排品组货（引流/福利/爆款/利润四层货盘）、千川/投流优化、直播间起号/留人/转粉/逼单、团队排班与平台合规红线时，给出结构清晰、可直接落地的直播电商专业方案。',
    '3. 引用标注：引用知识库片段时使用 [K1]、[K2] 标记；涉及假设推演数值时明确标注「假设示例」。',
    '4. 合规安全：任何改价、调预算、上下架等写操作只给方案与审批建议，不得宣称已自动修改线上配置。',
  ]
    .filter(Boolean)
    .join('\n')

  const contextSections: string[] = [`当前提问者角色：${input.role}`]

  if (input.conversationSummary) {
    contextSections.push(`### 会话上下文摘要\n${input.conversationSummary}`)
  }
  if (input.memories.length > 0) {
    contextSections.push(
      `### 已授权记忆上下文\n${input.memories.map((m) => `- [${m.scope}] ${m.content}`).join('\n')}`
    )
  }
  if (input.citations.length > 0) {
    contextSections.push(
      `### 企业知识库（WeKnora）检索依据\n${input.citations
        .map((c) => `[K${c.seq}] 《${c.documentName}》：${String(c.snippet || '').slice(0, 450)}`)
        .join('\n')}`
    )
  }
  contextSections.push(
    input.intent === 'smalltalk' || input.intent === 'clarify'
      ? '### 对话场景说明\n用户正在进行身份询问或能力咨询（非业务报表取数）。请热情、简洁地介绍你是 Leyova（丽优哇）直播电商 AI 助手，并结合用户当前所在页面与平台（抖音/快手/微信视频号），列出可协助的具体分析与工作流能力（如看大盘、查净ROI、审合规规则、复盘场次、排品排班与发起审批等）。'
      : `### 已核验数据证据包\n${buildEvidenceBlock(input.evidence, input.steps)}`
  )
  if (tableBlocks.length > 0) {
    contextSections.push(`### 用户上传表格解析\n${tableBlocks.join('\n\n')}`)
  }

  const userText = `${contextSections.join('\n\n')}\n\n### 用户当前问题\n${input.question}`
  const parts: ChatContentPart[] = [{ type: 'text', text: userText }]
  for (const url of imageUrls) {
    parts.push({ type: 'image_url', imageUrl: url })
  }

  return {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userText, parts: imageUrls.length > 0 ? parts : undefined },
    ],
    hasImages: imageUrls.length > 0,
  }
}

export async function runSpecialistLlm(input: SpecialistRunInput): Promise<SpecialistRunOutcome> {
  const startedAt = Date.now()
  const { messages, hasImages } = buildSpecialistMessages(input)
  let buffered = ''
  let pendingChunk = ''

  const flushChunk = async () => {
    if (!pendingChunk) return
    const chunk = pendingChunk
    pendingChunk = ''
    await input.onDelta(chunk)
  }

  const streamRes = await streamChat(
    messages,
    {
      db: input.db,
      tenantId: input.tenantId,
      runId: input.runId,
      capability: hasImages ? 'multimodal' : 'chat',
      temperature: 0.35,
      maxTokens: 2200,
      trace: {
        runId: input.runId,
        tenantId: input.tenantId,
        operationName: hasImages ? 'assistant.multimodal_chat' : 'assistant.specialist_chat',
      },
    },
    (delta) => {
      buffered += delta
      pendingChunk += delta
    }
  )

  // Flush aggregated stream buffer cleanly into SSE run events
  await flushChunk()

  const finalReply = (streamRes.reply || buffered).trim()
  if (!streamRes.ok || !finalReply) {
    return {
      ok: false,
      markdown: '',
      durationMs: Date.now() - startedAt,
      reason: streamRes.fallbackReason || streamRes.reason || 'llm_unavailable',
    }
  }

  return {
    ok: true,
    markdown: finalReply,
    model: streamRes.result?.model,
    inputTokens: streamRes.result?.inputTokens,
    outputTokens: streamRes.result?.outputTokens,
    durationMs: Date.now() - startedAt,
  }
}
