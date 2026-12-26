/**
 * ai/run/engine.ts — 可恢复的 Assistant Run Engine
 *
 * 状态机：queued → running → succeeded | failed | cancelled
 * 核心保证：
 *   1. 幂等：同一 idempotencyKey 只会创建一个 Run。
 *   2. 断点恢复：每一步执行完即写 checkpoint（plan + 已完成 steps），崩溃后续跑不重复取数。
 *   3. 事件无丢：事件 seq 由 run.cursor 原子分配并落库，SSE 断线按 cursor 补发。
 *   4. fail-closed：Agent 工具白名单 / 风险上限不通过直接终止，不做降级放行。
 */

import crypto from 'node:crypto'
import { getPool, type DbExecutor } from '../../lib/db.js'
import type { Plan } from '../contract/plan.js'
import { createEvidencePacket } from '../contract/evidence.js'
import { planByRules } from '../engine/planner/rule-planner.js'
import { executeToolCall, extractEvidenceFromStep, type ExecutedStep } from '../engine/executor.js'
import { synthesizeTemplateReport } from '../engine/reporter/template.js'
import { verifyClaimPacket, verifyMarkdownNumbers } from '../engine/critic.js'
import { getTool } from '../tool-registry.js'
import { appendRunEvent, listRunEvents, type RunEvent } from './events.js'
import { checkToolAllowed, getAgentConfig } from './agent-config.js'
import { detectIntent, type IntentResult } from './intent.js'
import { resolveToolPolicy } from '../policy.js'
import { formatAnalysisToMarkdown } from './format.js'
import {
  retrieveKnowledge,
  needsKnowledge,
  appendCitationsToMarkdown,
  type Citation,
} from './knowledge.js'
import {
  appendMemorySection,
  type MemoryContextItem,
} from './memory.js'
import { resolveMemoryStore } from './memory-store.js'
import { createDefaultRunHooks, type RunHooksManager } from './hooks.js'
import { DoomLoopGuard } from './doom-loop.js'
import { classifyFailure } from '../contract/errors.js'
import { evaluateCapabilityGates, inspectCapabilitySnapshot } from './capability-gate.js'
import { requireTenantId } from '../../lib/tenant-context.js'
import { routeAgentKey } from './agent-router.js'
import {
  buildHitlRequest,
  compressConversationHistory,
  decideLeadExecution,
  detectWriteIntent,
  runLeadAgent,
  type HitlRequest,
  type LeadDecision,
  type LeadExecutionResult,
} from './lead-agent.js'
import { QUEUE_NAMES, sendJob } from '../../jobs/boss.js'
import { mapQuestionToSchema } from '../engine/planner/schema-mapper.js'
import { stripEphemeralAttachments, type PreparedChatAttachment } from './attachments.js'
import { runSpecialistLlm, shouldUseSpecialistLlm } from './specialist.js'

export interface CreateRunInput {
  question: string
  userId?: number | null
  tenantId?: number | null
  conversationId?: string | number | null
  agentKey?: string
  triggerType?: string
  idempotencyKey?: string
  attachments?: PreparedChatAttachment[]
}

export interface CreatedRun {
  runId: string
  conversationId: string | null
  status: string
  created: boolean
}

interface RunRow {
  id: string
  tenant_id: number
  conversation_id: string | null
  question: string
  user_id: number | null
  agent_key: string
  trigger_type: string
  status: string
  attempts: number
  checkpoint: RunCheckpoint | null
}

export type ReplayRunMode = 'from_checkpoint' | 'synthesize_only' | 'full_rerun'

interface RunCheckpoint {
  plan?: Plan
  steps?: ExecutedStep[]
  intent?: IntentResult
  citations?: Citation[]
  knowledgeConfigured?: boolean
  memories?: MemoryContextItem[]
  agentKey?: string
  attachments?: PreparedChatAttachment[]
  replayedFrom?: string
  replayMode?: ReplayRunMode
  synthesizeOnly?: boolean
}

export interface RunDetail {
  run: Record<string, unknown>
  steps: Array<Record<string, unknown>>
  evidence: Array<Record<string, unknown>>
  claims: Array<Record<string, unknown>>
  citations: Array<Record<string, unknown>>
  memories: Array<Record<string, unknown>>
  events: RunEvent[]
}

const TERMINAL = ['succeeded', 'failed', 'cancelled', 'completed']

function newRunId(): string {
  return `run_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`
}

export async function createAssistantRun(
  input: CreateRunInput,
  db?: DbExecutor
): Promise<CreatedRun> {
  const executor = db || getPool()
  const question = String(input.question || '').trim()
  if (!question) throw new Error('问题不能为空')

  if (!input.tenantId || !Number.isInteger(input.tenantId) || input.tenantId <= 0) {
    throw new Error('[TENANT_SECURITY_FAIL_CLOSED] 缺少有效租户上下文 tenantId，系统拒绝执行非受信任务')
  }
  const tenantId = input.tenantId
  const conversationId = input.conversationId != null ? String(input.conversationId) : null
  const idempotencyKey = input.idempotencyKey ? String(input.idempotencyKey).slice(0, 160) : null

  if (idempotencyKey) {
    // M12：幂等键按租户隔离查询，防止跨租户误命中他人 Run
    const existing = await executor.query<{ id: string; status: string; conversation_id: string | null }>(
      `SELECT id, status, conversation_id FROM public.ai_v2_run WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
      [tenantId, idempotencyKey]
    )
    if (existing.rows[0]) {
      return {
        runId: existing.rows[0].id,
        conversationId: existing.rows[0].conversation_id,
        status: existing.rows[0].status,
        created: false,
      }
    }
  }

  const runId = newRunId()
  const initialCheckpoint: RunCheckpoint =
    input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}
  try {
    await executor.query(
      `INSERT INTO public.ai_v2_run
         (id, tenant_id, conversation_id, question, user_id, agent_key,
          trigger_type, idempotency_key, engine, status, prompt_version, checkpoint)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'rule', 'queued', 'w4.0', $9::jsonb)`,
      [
        runId,
        tenantId,
        conversationId,
        question,
        input.userId ?? null,
        input.agentKey || 'business_analyst',
        input.triggerType || 'chat',
        idempotencyKey,
        JSON.stringify(initialCheckpoint),
      ]
    )
  } catch (err) {
    const code = (err as { code?: string })?.code
    if (code === '23505' && idempotencyKey) {
      const existing = await executor.query<{ id: string; status: string; conversation_id: string | null }>(
        `SELECT id, status, conversation_id FROM public.ai_v2_run WHERE tenant_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [tenantId, idempotencyKey]
      )
      if (existing.rows[0]) {
        return {
          runId: existing.rows[0].id,
          conversationId: existing.rows[0].conversation_id,
          status: existing.rows[0].status,
          created: false,
        }
      }
    }
    throw err
  }

  return { runId, conversationId, status: 'queued', created: true }
}

/** 原子认领 Run；已终态或心跳新鲜的 Run 不会被重复执行 */
async function claimRun(db: DbExecutor, runId: string): Promise<RunRow | null> {
  const { rows } = await db.query<RunRow>(
    `UPDATE public.ai_v2_run
        SET status = 'running',
            attempts = attempts + 1,
            started_at = COALESCE(started_at, now()),
            updated_at = now(),
            error = NULL
      WHERE id = $1
        AND cancel_requested = FALSE
        AND attempts < 5
        AND (status = 'queued'
             OR (status = 'running' AND updated_at < now() - INTERVAL '45 seconds'))
      RETURNING id, tenant_id, conversation_id, question, user_id, agent_key,
                trigger_type, status, attempts, checkpoint`,
    [runId]
  )
  return rows[0] || null
}

async function saveCheckpoint(db: DbExecutor, runId: string, checkpoint: RunCheckpoint): Promise<void> {
  await db.query(
    `UPDATE public.ai_v2_run SET checkpoint = $2::jsonb, updated_at = now() WHERE id = $1`,
    [runId, JSON.stringify(checkpoint)]
  )
}

async function markFailed(
  db: DbExecutor,
  runId: string,
  message: string,
  durationMs: number,
  tenantId = 1,
  err?: unknown
): Promise<void> {
  const classified = classifyFailure(err ?? message)
  await db.query(
    `UPDATE public.ai_v2_run
        SET status = 'failed', error = $2, duration_ms = $3, finished_at = now(), updated_at = now()
      WHERE id = $1`,
    [runId, message.slice(0, 2000), durationMs]
  )
  await appendRunEvent(
    db,
    runId,
    'run.failed',
    {
      message,
      failureDomain: classified.domain,
      remediation: classified.remediation,
      retryable: classified.retryable,
      userHint: classified.userHint,
      ...(classified.aiCode ? { errorCode: classified.aiCode } : {}),
    },
    tenantId
  ).catch(() => undefined)
}

async function markCancelled(db: DbExecutor, runId: string, durationMs: number): Promise<void> {
  await db.query(
    `UPDATE public.ai_v2_run
        SET status = 'cancelled', duration_ms = $2, finished_at = now(), updated_at = now()
      WHERE id = $1`,
    [runId, durationMs]
  )
  await appendRunEvent(db, runId, 'run.cancelled', { message: '用户取消' }, 1).catch(() => undefined)
}

async function persistStep(
  db: DbExecutor,
  runId: string,
  tenantId: number,
  step: ExecutedStep,
  status: 'success' | 'failed' = 'success',
  error?: string
): Promise<void> {
  await db.query(
    `INSERT INTO public.ai_v2_step
       (run_id, seq, role, tool, input, output_ref, row_count, duration_ms, status, error, tenant_id)
     VALUES ($1, $2, 'executor', $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10)
     ON CONFLICT (run_id, seq) DO UPDATE SET
       tool = EXCLUDED.tool,
       input = EXCLUDED.input,
       output_ref = EXCLUDED.output_ref,
       row_count = EXCLUDED.row_count,
       duration_ms = EXCLUDED.duration_ms,
       status = EXCLUDED.status,
       error = EXCLUDED.error`,
    [
      runId,
      step.seq,
      step.toolName,
      JSON.stringify(step.input),
      JSON.stringify(step.output ?? {}),
      step.rowCount,
      step.durationMs,
      status,
      error || null,
      tenantId,
    ]
  )
}

async function persistResult(
  db: DbExecutor,
  runId: string,
  tenantId: number,
  steps: ExecutedStep[],
  evidence: ReturnType<typeof createEvidencePacket>,
  verification: ReturnType<typeof verifyClaimPacket>
): Promise<void> {
  // 续跑时整体覆盖，保证不残留上一轮的半成品
  await db.query(`DELETE FROM public.ai_v2_evidence WHERE run_id = $1`, [runId])
  await db.query(`DELETE FROM public.ai_v2_claim WHERE run_id = $1`, [runId])

  for (const step of steps) {
    await persistStep(db, runId, tenantId, step)
  }

  for (const ev of evidence.items) {
    await db.query(
      `INSERT INTO public.ai_v2_evidence
         (run_id, evidence_key, kind, metric, label, unit, value, scope, time_range,
          parents, sql_snapshot, tenant_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        runId,
        ev.id,
        ev.kind,
        ev.metric,
        ev.label,
        ev.unit,
        ev.value,
        ev.scope,
        ev.time_range,
        ev.parents || [],
        ev.sql_snapshot || null,
        tenantId,
      ]
    )
  }

  let seq = 0
  for (const claim of verification.sanitizedPacket.claims) {
    seq += 1
    await db.query(
      `INSERT INTO public.ai_v2_claim
         (run_id, seq, headline, text, evidence_ids, kind, tenant_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        runId,
        seq,
        verification.sanitizedPacket.headline,
        claim.text,
        claim.evidence_ids || [],
        claim.kind,
        tenantId,
      ]
    )
  }
}

async function persistCitations(
  db: DbExecutor,
  runId: string,
  tenantId: number,
  citations: Citation[]
): Promise<void> {
  // 续跑整体覆盖，避免残留上一轮引用
  await db.query(`DELETE FROM public.ai_v2_citation WHERE run_id = $1`, [runId])
  for (const citation of citations) {
    await db.query(
      `INSERT INTO public.ai_v2_citation
         (run_id, seq, chunk_id, document_id, document_name, snippet, score, tenant_id,
          local_chunk_id, doc_version, page_no, start_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        runId,
        citation.seq,
        citation.chunkId,
        citation.documentId,
        citation.documentName,
        citation.snippet,
        citation.score,
        tenantId,
        citation.localChunkId || null,
        citation.docVersion ?? null,
        citation.pageNo ?? null,
        citation.startMs ?? null,
      ]
    )
  }
}

async function roleOfUser(db: DbExecutor, userId: number | null): Promise<string> {
  if (!userId) return 'ops_staff'
  try {
    const { rows } = await db.query<{ role: string }>(
      `SELECT role FROM public.users WHERE id = $1 LIMIT 1`,
      [userId]
    )
    return rows[0]?.role || 'ops_staff'
  } catch {
    return 'ops_staff'
  }
}

export interface ExecuteRunOptions {
  hooks?: RunHooksManager
}

/**
 * 执行（或续跑）一个 Run。返回 skipped=true 表示已被其它执行者认领或已终态。
 */
export async function executeAssistantRun(
  runId: string,
  db?: DbExecutor,
  options: ExecuteRunOptions = {}
): Promise<{ ok: boolean; skipped?: boolean; status?: string }> {
  const pool = db || getPool()
  const startedAt = Date.now()

  const row = await claimRun(pool, runId)
  if (!row) {
    const current = await pool.query<{ status: string }>(
      `SELECT status FROM public.ai_v2_run WHERE id = $1`,
      [runId]
    )
    return {
      ok: TERMINAL.includes(current.rows[0]?.status || ''),
      skipped: true,
      status: current.rows[0]?.status,
    }
  }

  const tenantId = row.tenant_id
  const hooks = options.hooks || createDefaultRunHooks()
  // M13：执行期间每 10 秒心跳刷新 updated_at。claimRun/resumeStaleRuns 把
  // 「running 且 updated_at 超过 45 秒」视为死 Run 可接管——一次长 LLM 调用
  // 就可能超过 45s，导致同一 Run 被重复执行；心跳保活后只有真正崩溃的
  // 进程（心跳停止）才会被接管。
  const heartbeat = setInterval(() => {
    pool
      .query(
        `UPDATE public.ai_v2_run SET updated_at = now() WHERE id = $1 AND status = 'running'`,
        [runId]
      )
      .catch(() => undefined)
  }, 10_000)
  heartbeat.unref?.()
  try {
    // 域 Agent 路由：调用方未显式指定时，按问题关键词选择域 Agent（可解释、零成本）
    const routed = routeAgentKey(row.question, row.agent_key)
    const agentSwitched = routed.agentKey !== row.agent_key
    const agentKey = routed.agentKey
    if (agentSwitched) {
      await pool.query(
        `UPDATE public.ai_v2_run SET agent_key = $2, updated_at = now() WHERE id = $1`,
        [runId, agentKey]
      )
    }

    const agent = await getAgentConfig(pool, agentKey, tenantId)
    if (agent && !agent.isEnabled) {
      throw new Error(`Agent ${agentKey} 已停用`)
    }

    await appendRunEvent(
      pool,
      runId,
      'run.started',
      { agentKey, question: row.question, attempt: row.attempts },
      tenantId
    )

    if (agentSwitched) {
      await appendRunEvent(
        pool,
        runId,
        'agent.routed',
        { from: row.agent_key, to: agentKey, reason: routed.reason, score: routed.score },
        tenantId
      )
    }

    const checkpoint: RunCheckpoint = row.checkpoint || {}
    let plan = checkpoint.plan
    const role = await roleOfUser(pool, row.user_id)
    const memoryStore = resolveMemoryStore(pool)
    const runAttachments = checkpoint.attachments || []

    // 前置能力门禁（P1-2）：默认零网络开销校验槽位/配置完整性；strict 未通过 fail-closed
    const hasImages = runAttachments.some(
      (a) => Boolean(a.imageDataUrl) || String(a.mimeType || '').startsWith('image/')
    )
    const capSnapshot = await inspectCapabilitySnapshot({
      db: pool,
      tenantId,
      probeExternal: false,
    })
    const capGate = evaluateCapabilityGates(capSnapshot, {
      hasImages,
      needsKnowledge: needsKnowledge(row.question),
    })
    if (capGate.blocked) {
      throw new Error(capGate.blockReason || '前置能力门禁未通过')
    }
    if (hasImages) {
      const mmWarn = capGate.warnings.find((w) => w.key === 'llm.multimodal')
      if (mmWarn) {
        await appendRunEvent(
          pool,
          runId,
          'llm.fallback',
          { stage: 'capability_gate', key: mmWarn.key, reason: mmWarn.message },
          tenantId
        )
      }
    }
    let leadResult: LeadExecutionResult | null = null
    let opsDraft: HitlRequest | null = null
    let conversationSummary: string | undefined
    let specialistMode: { useSpecialist: boolean; reason: string } = {
      useSpecialist: false,
      reason: 'rule',
    }
    let intentResult: IntentResult | undefined = checkpoint.intent

    if (!plan) {
      // Main Assistant 意图路由：规则优先，低置信才请 LLM；降级原因写入事件流
      await hooks.emit('beforeIntent', {
        runId,
        tenantId,
        userId: row.user_id,
        agentKey,
        question: row.question,
      })
      const intent = await detectIntent(row.question, { tenantId, runId })
      intentResult = intent
      checkpoint.intent = intent
      await hooks.emit('afterIntent', {
        runId,
        tenantId,
        userId: row.user_id,
        agentKey,
        question: row.question,
        intent,
      })
      await appendRunEvent(
        pool,
        runId,
        'intent.detected',
        {
          intent: intent.intent,
          source: intent.source,
          confidence: intent.confidence,
          reason: intent.reason,
          agentKey: row.agent_key,
        },
        tenantId
      )
      if (intent.usedFallback) {
        await appendRunEvent(
          pool,
          runId,
          'llm.fallback',
          { stage: 'intent', reason: intent.fallbackReason || 'LLM 不可用，已回落规则' },
          tenantId
        )
      }

      // 写操作意图：第 1 步即转人工审批卡，绝不直接执行
      // 意图分类可能漏判（例如「把售价改成 99 元」被判为分析），这里用关键词做确定性兜底
      const writeIntent = detectWriteIntent(row.question)
      const writeViaIntent = intent.intent === 'ops_action'
      if (writeViaIntent || writeIntent.write) {
        opsDraft = buildHitlRequest({
          question: row.question,
          reason: writeViaIntent
            ? '检测到写操作意图，已生成待审批草稿；系统未执行任何业务变更'
            : `检测到写操作关键词（${writeIntent.hits.join('、')}），已生成待审批草稿；系统未执行任何业务变更`,
          riskTier: 'R2',
        })
        await appendRunEvent(
          pool,
          runId,
          'hitl.request',
          { ...opsDraft, source: writeViaIntent ? 'intent' : 'write-intent-guard' },
          tenantId
        )
        await appendRunEvent(
          pool,
          runId,
          'ui.block',
          {
            blocks: [
              {
                type: 'alert',
                title: '待人工审批',
                items: [`风险等级 ${opsDraft.riskTier}`, opsDraft.reason],
                tone: 'warning',
              },
            ],
          },
          tenantId
        )
      } else {
        // 长对话压缩：超过阈值时抽取旧轮次摘要，防止爆窗
        if (row.conversation_id) {
          const history = await pool
            .query<{ role: string; content: string }>(
              `SELECT role, content FROM ai_messages
                WHERE conversation_id = $1
                ORDER BY id DESC
                LIMIT 40`,
              [row.conversation_id]
            )
            .catch(() => ({ rows: [] as Array<{ role: string; content: string }> }))
          const compression = compressConversationHistory(history.rows.slice().reverse(), {
            keepRecentTurns: 4,
            maxChars: 1200,
          })
          if (compression.compressed) {
            conversationSummary = compression.summary
            await appendRunEvent(
              pool,
              runId,
              'context.compressed',
              {
                originalChars: compression.originalChars,
                keptTurns: compression.keptTurns,
                summarizedTurns: compression.summarizedTurns,
              },
              tenantId
            )
          }
        }

        const leadDecision = decideLeadExecution({
          question: row.question,
          intent: intent.intent,
          role,
          conversationSummary,
        })
        specialistMode = await shouldUseSpecialistLlm({
          question: row.question,
          intent: intent.intent,
          isLeadMode: leadDecision.mode === 'lead',
          attachments: runAttachments,
        })

        if (leadDecision.mode === 'lead') {
          await appendRunEvent(
            pool,
            runId,
            'lead.decomposed',
            {
              reason: leadDecision.reason,
              complexityScore: leadDecision.complexityScore,
              requiresContext: leadDecision.requiresContext,
              tasks: leadDecision.tasks.map((task) => ({
                domain: task.domain,
                label: task.label,
                contextMode: task.contextMode,
                matchedHits: task.matchedHits,
              })),
            },
            tenantId
          )

          leadResult = await runLeadAgent(leadDecision, {
            db: pool,
            tenantId,
            role,
            agent,
            agentForKey: (domain) => getAgentConfig(pool, domain, tenantId),
            onProgress: async (progress) => {
              await appendRunEvent(pool, runId, progress.type, progress.payload, tenantId)
            },
          })

          for (const request of leadResult.hitl) {
            await appendRunEvent(
              pool,
              runId,
              'hitl.request',
              { ...request, source: 'lead' },
              tenantId
            )
          }
          await appendRunEvent(
            pool,
            runId,
            'ui.block',
            { blocks: leadResult.uiBlocks },
            tenantId
          )
        } else {
          const schemaCheck = await mapQuestionToSchema(row.question)
          const skipDbTools =
            specialistMode.useSpecialist &&
            (intent.intent === 'smalltalk' ||
              intent.intent === 'clarify' ||
              (schemaCheck.metrics.length === 0 && runAttachments.length > 0) ||
              (schemaCheck.metrics.length === 0 &&
                !/店铺|今天|本周|本月|近|场次|平台|渠道|合规|规则|违禁词|类目|决策案|审批|挂起|复盘|净利|毛利|赔付|ROI|待办|整改|待审|页面参考|库存|货盘|售后|退货|客服|主播|排班|告警|任务|异常|导入|数据质量|inventory|after_sales|data_quality|system_ops|merchandising/i.test(
                  row.question
                )))

          if (!skipDbTools) {
            plan = await planByRules({ question: row.question, role })
            checkpoint.plan = plan
            await saveCheckpoint(pool, runId, checkpoint)
            await appendRunEvent(
              pool,
              runId,
              'plan.ready',
              {
                intent: plan.intent,
                questionRewrite: plan.question_rewrite,
                timeRange: plan.time_range,
                calls: plan.calls.map((c) => ({ tool: c.tool, purpose: c.purpose })),
              },
              tenantId
            )
          }
        }
      }
    } else if (intentResult) {
      specialistMode = await shouldUseSpecialistLlm({
        question: row.question,
        intent: intentResult.intent,
        isLeadMode: false,
        attachments: runAttachments,
      })
    }

    // 知识召回：首次执行检索一次并写入 checkpoint；续跑直接复用，避免重复请求外部知识库
    let citations: Citation[] = checkpoint.citations || []
    let knowledgeConfigured = checkpoint.knowledgeConfigured ?? false
    if (checkpoint.citations === undefined) {
      const retrieval = await retrieveKnowledge(row.question, {
        tenantId,
        role: await roleOfUser(pool, row.user_id ?? null),
      })
      citations = retrieval.citations
      knowledgeConfigured = retrieval.configured
      checkpoint.citations = citations
      checkpoint.knowledgeConfigured = knowledgeConfigured
      await saveCheckpoint(pool, runId, checkpoint)
      await appendRunEvent(
        pool,
        runId,
        'citations.retrieved',
        {
          configured: retrieval.configured,
          count: citations.length,
          needsKnowledge: needsKnowledge(row.question),
          tenantId,
          sources: citations.map((c) => ({
            seq: c.seq,
            documentName: c.documentName,
            score: c.score,
          })),
        },
        tenantId
      )
    }

    // 记忆召回：先按租户 + 可见范围过滤，再关键词匹配；纯寒暄不混入跨页业务会话记忆
    let memories: MemoryContextItem[] = checkpoint.memories || []
    if (checkpoint.memories === undefined) {
      if (intentResult?.intent === 'smalltalk') {
        memories = []
      } else {
        memories = await memoryStore.search(
          row.question,
          {
            tenantId,
            userId: row.user_id,
            role,
            conversationId: row.conversation_id,
          },
          5
        )
      }
      checkpoint.memories = memories
      await saveCheckpoint(pool, runId, checkpoint)
      await appendRunEvent(
        pool,
        runId,
        'memory.applied',
        {
          count: memories.length,
          scopes: Array.from(new Set(memories.map((m) => m.scope))),
          keys: memories.map((m) => m.memoryKey),
        },
        tenantId
      )
    }

    let steps: ExecutedStep[] = []
    let evidence = createEvidencePacket()
    let verification: ReturnType<typeof verifyClaimPacket>
    let markdown: string
    let ruleFallbackMarkdown = ''
    let usedSpecialistLlm = false
    let streamedViaSpecialist = false

    if (leadResult) {
      // Lead Agent 已完成并发拆解、证据合并与 Critic 校验
      steps = leadResult.steps
      evidence = leadResult.evidence
      verification = leadResult.verification
      markdown = leadResult.markdown
      ruleFallbackMarkdown = leadResult.markdown
    } else if (opsDraft) {
      // 写操作意图：只产出审批草稿，不执行任何工具
      verification = verifyClaimPacket(
        {
          headline: '已生成待审批草稿，未执行任何变更',
          claims: [],
          risks: [],
          actions: ['请在审批中心确认后再执行写操作'],
          caveats: [],
          engine: 'rule',
          verdict: 'verified',
        },
        evidence
      )
      markdown = [
        '### 📝 待审批草稿',
        '**检测到写操作意图，系统已生成审批卡，未执行任何业务变更。**',
        '',
        `- 风险等级：${opsDraft.riskTier}`,
        `- 审批原因：${opsDraft.reason}`,
        `- 审批入口：${opsDraft.approvalUrl}`,
        '',
        '> [!NOTE]',
        '> 写操作必须经人工确认后才会执行；本次 Run 未修改任何业务数据。',
        '',
      ].join('\n')
    } else if (!plan) {
      // 非取数通用直播电商 / 带附件问答：无需硬塞 GMV 工具查询，先走专家大模型，不可用时回落知识与附件概览
      verification = verifyClaimPacket(
        {
          headline: '直播电商专家问答与知识研判',
          claims: [],
          risks: [],
          actions: [],
          caveats: [],
          engine: 'rule',
          verdict: 'verified',
        },
        evidence,
        { allowEmptyClaims: true }
      )
      const tableSummaries = runAttachments
        .filter((a) => a.tableSummary)
        .map((a) => `#### 表格附件解析：${a.name}\n${a.tableSummary}`)
      markdown = [
        '### 💡 直播电商专家分析',
        tableSummaries.length > 0
          ? tableSummaries.join('\n\n')
          : '已检索知识库与合规规范上下文；如需开启开放式大模型问答或图片识图，请在「系统设置 → AI 模型配置」启用对应槽位。',
      ].join('\n\n')
      ruleFallbackMarkdown = markdown
    } else {
      steps = checkpoint.steps ? [...checkpoint.steps] : []
      const doomGuard = new DoomLoopGuard()
      const doomNotes: string[] = []
      // 续跑：按已完成步骤回放证据血缘并同步 DoomLoopGuard 历史状态
      for (const step of steps) {
        extractEvidenceFromStep(step.toolName, step.input, step.output, evidence)
        doomGuard.record(step.toolName, step.input, true)
      }

      for (let index = steps.length; index < plan.calls.length && !checkpoint.synthesizeOnly; index += 1) {
        const cancel = await pool.query<{ cancel_requested: boolean }>(
          `SELECT cancel_requested FROM public.ai_v2_run WHERE id = $1`,
          [runId]
        )
        if (cancel.rows[0]?.cancel_requested) {
          await markCancelled(pool, runId, Date.now() - startedAt)
          return { ok: false, status: 'cancelled' }
        }

        const call = plan.calls[index]
        const doomCheck = doomGuard.check(call.tool, call.args)
        if (doomCheck.action === 'circuit_break') {
          doomNotes.push(doomCheck.reason || 'DoomLoopGuard 熔断，剩余步骤短路')
          break
        }
        if (doomCheck.action === 'skip_repeat') {
          doomNotes.push(doomCheck.reason || `跳过重复调用：${call.tool}`)
          await appendRunEvent(
            pool,
            runId,
            'step.completed',
            { seq: index + 1, tool: call.tool, status: 'skipped', reason: doomCheck.reason },
            tenantId
          )
          continue
        }

        const seq = index + 1
        const toolDef = getTool(call.tool)
        // Policy Engine 统一裁决：Run Engine 只允许自动执行 R0/R1 只读动作
        const policy = await resolveToolPolicy(pool, tenantId, {
          name: call.tool,
          riskLevel: toolDef?.riskLevel || 'read_only',
        })
        if (policy.effect !== 'allow') {
          throw new Error(`工具被拒绝：${policy.reason}`)
        }
        const agentPolicy = checkToolAllowed(agent, {
          name: call.tool,
          riskLevel: toolDef?.riskLevel || 'read_only',
        })
        if (!agentPolicy.allowed) {
          throw new Error(`工具被拒绝：${agentPolicy.reason}`)
        }

        await appendRunEvent(
          pool,
          runId,
          'step.started',
          { seq, tool: call.tool, purpose: call.purpose },
          tenantId
        )

        const stepStart = Date.now()
        try {
          const preHook = await hooks.runBeforeToolCall({
            runId,
            tenantId,
            seq,
            toolName: call.tool,
            args: call.args,
          })
          if (preHook.blocked) {
            throw new Error(preHook.reason || `工具 ${call.tool} 被生命周期钩子拦截`)
          }
          const effectiveCall = preHook.args === call.args ? call : { ...call, args: preHook.args }
          const { output: rawOutput, rowCount } = await executeToolCall(effectiveCall, null, pool)
          const output = await hooks.runAfterToolResult({
            runId,
            tenantId,
            seq,
            toolName: effectiveCall.tool,
            args: effectiveCall.args,
            output: rawOutput,
            rowCount,
            durationMs: Date.now() - stepStart,
          })
          doomGuard.record(effectiveCall.tool, effectiveCall.args, true)
          const step: ExecutedStep = {
            seq,
            role: 'executor',
            toolName: effectiveCall.tool,
            input: effectiveCall.args,
            output,
            rowCount,
            durationMs: Date.now() - stepStart,
          }
          steps.push(step)
          extractEvidenceFromStep(call.tool, call.args, output, evidence)
          await persistStep(pool, runId, tenantId, step)
          await saveCheckpoint(pool, runId, { ...checkpoint, plan, steps })
          await appendRunEvent(
            pool,
            runId,
            'step.completed',
            { seq, tool: call.tool, rowCount, durationMs: step.durationMs, status: 'success' },
            tenantId
          )
        } catch (stepErr) {
          const message = (stepErr as Error)?.message || String(stepErr)
          doomGuard.record(call.tool, call.args, false, message)
          await persistStep(
            pool,
            runId,
            tenantId,
            {
              seq,
              role: 'executor',
              toolName: call.tool,
              input: call.args,
              output: null,
              rowCount: 0,
              durationMs: Date.now() - stepStart,
            },
            'failed',
            message
          )
          await appendRunEvent(
            pool,
            runId,
            'step.completed',
            { seq, tool: call.tool, status: 'failed', error: message },
            tenantId
          )
          if (doomGuard.isBroken()) {
            doomNotes.push(`REPEATED_FAILURE：${call.tool} 同构错误连续失败，剩余步骤已短路`)
            break
          }
          throw stepErr
        }
      }

      const cancelBeforeReport = await pool.query<{ cancel_requested: boolean }>(
        `SELECT cancel_requested FROM public.ai_v2_run WHERE id = $1`,
        [runId]
      )
      if (cancelBeforeReport.rows[0]?.cancel_requested) {
        await markCancelled(pool, runId, Date.now() - startedAt)
        return { ok: false, status: 'cancelled' }
      }

      const draft = synthesizeTemplateReport(plan, steps, evidence)
      if (doomNotes.length > 0) {
        draft.caveats = [...(draft.caveats || []), ...doomNotes]
      }
      verification = verifyClaimPacket(draft, evidence)
      const sanitized = verification.sanitizedPacket
      markdown = formatAnalysisToMarkdown({
        conclusion: {
          headline: sanitized.headline,
          findings: sanitized.claims.map((c) => c.text),
          risks: sanitized.risks,
          actions: sanitized.actions,
        },
        verification: {
          passed: verification.passed,
          checkedNumbers: verification.checkedCount,
          matched: verification.matchedCount,
          unmatched: verification.unmatchedItems,
        },
      })
      ruleFallbackMarkdown = markdown
    }

    // 直播电商专家大模型综合生成：当判定需要开放分析 / 跨领域协同 / 带图带表问答时调用，失败自动无缝回落规则结果
    if (!opsDraft && specialistMode.useSpecialist) {
      const llmSeq = steps.length + 1
      await appendRunEvent(
        pool,
        runId,
        'step.started',
        { seq: llmSeq, tool: 'specialist_llm', purpose: specialistMode.reason },
        tenantId
      )
      await hooks.emit('beforeLlmCall', {
        runId,
        tenantId,
        agentKey,
        question: row.question,
        reason: specialistMode.reason,
      })
      const specialistRes = await runSpecialistLlm({
        db: pool,
        tenantId,
        runId,
        question: row.question,
        intent: intentResult?.intent,
        role,
        agent,
        conversationSummary,
        evidence,
        steps,
        citations,
        memories,
        attachments: runAttachments,
        onDelta: async (delta) => {
          streamedViaSpecialist = true
          await appendRunEvent(pool, runId, 'answer.delta', { delta }, tenantId)
        },
      })
      if (specialistRes.ok) {
        usedSpecialistLlm = true
        markdown = await hooks.runAfterLlmResponse({
          runId,
          tenantId,
          agentKey,
          question: row.question,
          reason: specialistMode.reason,
          markdown: specialistRes.markdown,
          model: specialistRes.model,
        })
        steps.push({
          seq: llmSeq,
          role: 'executor',
          toolName: 'specialist_llm',
          input: { reason: specialistMode.reason, attachments: runAttachments.length },
          output: { model: specialistRes.model, tokens: (specialistRes.inputTokens || 0) + (specialistRes.outputTokens || 0) },
          rowCount: 1,
          durationMs: specialistRes.durationMs,
        })
        await appendRunEvent(
          pool,
          runId,
          'step.completed',
          { seq: llmSeq, tool: 'specialist_llm', rowCount: 1, durationMs: specialistRes.durationMs, status: 'success' },
          tenantId
        )
      } else {
        markdown = ruleFallbackMarkdown || markdown
        await appendRunEvent(
          pool,
          runId,
          'llm.fallback',
          { stage: 'synthesis', reason: specialistRes.reason || 'LLM 不可用，已回落规则汇总' },
          tenantId
        )
      }
    }

    // 专家大模型最终文本必须重新过一遍数字溯源质检：
    // 此前的 verification 校验的是规则草稿，不能直接用来给 LLM 文本背书。
    if (usedSpecialistLlm) {
      const numericCheck = verifyMarkdownNumbers(markdown, evidence)
      if (!numericCheck.passed) {
        verification = {
          ...verification,
          passed: false,
          verdict: 'insufficient',
          rejectionReason: `专家回答含未能溯源的数字：${numericCheck.unmatched.slice(0, 5).join('、')}`,
          sanitizedPacket: {
            ...verification.sanitizedPacket,
            caveats: [
              ...(verification.sanitizedPacket.caveats || []),
              '专家回答中的部分数字未能对应到本次证据，结论已降级为“证据不足”。',
            ],
          },
        }
        markdown +=
          '\n\n> ⚠️ 质检提示：本回答包含未能对应到本次证据的数字，已降级为“证据不足”，请以结构化数据为准。\n'
      }
    }

    await hooks.emit('afterCritic', {
      runId,
      tenantId,
      verification,
      evidenceCount: evidence.items.length,
    })

    // 清理 checkpoint 中的临时 base64 图片，避免长期滞留数据库
    if (runAttachments.some((a) => a.imageDataUrl)) {
      checkpoint.attachments = stripEphemeralAttachments(runAttachments) as PreparedChatAttachment[]
      await saveCheckpoint(pool, runId, checkpoint).catch(() => undefined)
    }

    const bodyBeforeFooter = markdown
    markdown = appendMemorySection(markdown, memories)
    markdown = appendCitationsToMarkdown(markdown, citations)
    if (knowledgeConfigured && citations.length === 0 && needsKnowledge(row.question)) {
      markdown +=
        '\n> ⚠️ 本次未从知识库检索到可用依据，以上结论仅基于结构化数据；请补充知识文档后重试。\n'
    }

    const sanitized = verification.sanitizedPacket
    const finalClaimTexts = sanitized.claims.map((c) => c.text)

    await persistResult(pool, runId, tenantId, steps, evidence, verification)
    await persistCitations(pool, runId, tenantId, citations)

    if (streamedViaSpecialist) {
      const footerSuffix = markdown.slice(bodyBeforeFooter.length)
      if (footerSuffix) {
        await appendRunEvent(pool, runId, 'answer.delta', { delta: footerSuffix }, tenantId)
      }
    } else {
      await appendRunEvent(pool, runId, 'answer.delta', { content: markdown }, tenantId)
    }

    const engineLabel = usedSpecialistLlm
      ? leadResult
        ? 'lead+llm'
        : 'llm'
      : leadResult
        ? 'lead'
        : 'rule'

    const durationMs = Date.now() - startedAt
    await pool.query(
      `UPDATE public.ai_v2_run
          SET status = 'succeeded',
              engine = $2,
              verdict = $3,
              rejection_reason = $4,
              duration_ms = $5,
              finished_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [
        runId,
        engineLabel,
        verification.verdict,
        verification.rejectionReason || null,
        durationMs,
      ]
    )

    if (row.conversation_id) {
      await pool
        .query(
          `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'assistant', $2)`,
          [row.conversation_id, markdown]
        )
        .catch(() => undefined)
      await pool
        .query(`UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1`, [row.conversation_id])
        .catch(() => undefined)
    }

    await appendRunEvent(
      pool,
      runId,
      'run.completed',
      {
        verdict: verification.verdict,
        headline: sanitized.headline,
        durationMs,
        stepCount: steps.length,
        citationCount: citations.length,
        memoryCount: memories.length,
      },
      tenantId
    )

    await hooks.emit('onRunCompleted', {
      db: pool,
      runId,
      tenantId,
      userId: row.user_id,
      role,
      conversationId: row.conversation_id,
      question: row.question,
      engine: engineLabel,
      verdict: verification.verdict,
      headline: sanitized.headline,
      claims: finalClaimTexts,
      steps,
      evidence,
      durationMs,
      memoryStore,
    })

    return { ok: true, status: 'succeeded' }
  } catch (err) {
    const message = (err as Error)?.message || String(err)
    const durationMs = Date.now() - startedAt
    await hooks.emit('onRunError', {
      runId,
      tenantId,
      question: row.question,
      error: message,
      durationMs,
    })
    await markFailed(pool, runId, message, durationMs, tenantId, err)
    return { ok: false, status: 'failed' }
  } finally {
    clearInterval(heartbeat)
  }
}

/** 入队 assistant.run（pg-boss 兜底执行 / 崩溃恢复） */
export async function enqueueAssistantRun(runId: string, _db?: DbExecutor): Promise<void> {
  await sendJob(
    QUEUE_NAMES.ASSISTANT_RUN,
    { runId },
    {
      singletonKey: runId,
      retryLimit: 3,
      retryBackoff: true,
      expireInSeconds: 300,
    },
  )
}

/** 扫描心跳超时的 queued/running Run，重新入队（Worker 定时调用） */
export async function resumeStaleRuns(limit = 5): Promise<number> {
  const pool = getPool()
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM public.ai_v2_run
      WHERE status IN ('queued', 'running')
        AND cancel_requested = FALSE
        AND attempts < 5
        AND updated_at < now() - INTERVAL '45 seconds'
      ORDER BY created_at ASC
      LIMIT $1`,
    [limit]
  )
  for (const row of rows) {
    await enqueueAssistantRun(row.id, pool)
  }
  return rows.length
}

export async function cancelAssistantRun(runId: string, db?: DbExecutor): Promise<boolean> {
  const executor = db || getPool()
  const { rows } = await executor.query<{ status: string }>(
    `UPDATE public.ai_v2_run
        SET status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
            cancel_requested = TRUE,
            finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
            updated_at = now()
      WHERE id = $1 AND status IN ('queued', 'running')
      RETURNING status`,
    [runId]
  )
  if (!rows[0]) return false
  if (rows[0].status === 'cancelled') {
    await appendRunEvent(executor, runId, 'run.cancelled', { message: '用户取消' }, 1).catch(() => undefined)
  }
  return true
}

export interface ReplayRunInput {
  tenantId: number
  userId?: number | null
  mode?: ReplayRunMode
  agentKey?: string
}

export interface ReplayedRun {
  runId: string
  replayedFrom: string
  conversationId: string | null
  agentKey: string
  mode: ReplayRunMode
  status: string
}

/**
 * 从历史 Run 发起断点重放（P1-3）：
 *   - from_checkpoint（默认）：复用 checkpoint 中已完成的 intent / plan / steps / citations / memories，断点续跑；
 *   - synthesize_only：跳过尚未完成的取数步骤，仅用已有证据重新生成汇报与 Critic 核验；
 *   - full_rerun：保留原始问题与脱敏附件元数据，从零重新规划执行。
 * 强制校验 sourceRunId 同租户归属（fail-closed）。
 */
export async function replayAssistantRun(
  sourceRunId: string,
  input: ReplayRunInput,
  db?: DbExecutor
): Promise<ReplayedRun | null> {
  const executor = db || getPool()
  const tenantId = requireTenantId(input.tenantId, 'ai.run.replay')
  const mode: ReplayRunMode =
    input.mode === 'synthesize_only' || input.mode === 'full_rerun' ? input.mode : 'from_checkpoint'

  const { rows } = await executor.query<RunRow>(
    `SELECT id, tenant_id, conversation_id, question, user_id, agent_key,
            trigger_type, status, attempts, checkpoint
       FROM public.ai_v2_run
      WHERE id = $1 AND tenant_id = $2
      LIMIT 1`,
    [sourceRunId, tenantId]
  )
  const source = rows[0]
  if (!source) return null

  const srcCheckpoint = (source.checkpoint || {}) as RunCheckpoint
  const safeAttachments = Array.isArray(srcCheckpoint.attachments)
    ? (stripEphemeralAttachments(srcCheckpoint.attachments) as PreparedChatAttachment[])
    : undefined

  let nextCheckpoint: RunCheckpoint
  if (mode === 'full_rerun') {
    nextCheckpoint = {
      replayedFrom: source.id,
      replayMode: mode,
      ...(safeAttachments && safeAttachments.length > 0 ? { attachments: safeAttachments } : {}),
    }
  } else {
    nextCheckpoint = {
      ...srcCheckpoint,
      ...(safeAttachments ? { attachments: safeAttachments } : {}),
      replayedFrom: source.id,
      replayMode: mode,
      ...(mode === 'synthesize_only' ? { synthesizeOnly: true } : { synthesizeOnly: false }),
    }
  }

  const runId = newRunId()
  const agentKey = input.agentKey || source.agent_key || 'business_analyst'
  const userId = input.userId ?? source.user_id ?? null

  await executor.query(
    `INSERT INTO public.ai_v2_run
       (id, tenant_id, conversation_id, question, user_id, agent_key,
        trigger_type, idempotency_key, engine, status, prompt_version, checkpoint)
     VALUES ($1, $2, $3, $4, $5, $6, 'replay', NULL, 'rule', 'queued', 'w4.0', $7::jsonb)`,
    [
      runId,
      tenantId,
      source.conversation_id,
      source.question,
      userId,
      agentKey,
      JSON.stringify(nextCheckpoint),
    ]
  )

  return {
    runId,
    replayedFrom: source.id,
    conversationId: source.conversation_id,
    agentKey,
    mode,
    status: 'queued',
  }
}

export async function getRunDetail(runId: string, db?: DbExecutor): Promise<RunDetail | null> {
  const executor = db || getPool()
  const run = await executor.query(`SELECT * FROM public.ai_v2_run WHERE id = $1 LIMIT 1`, [runId])
  if (!run.rows[0]) return null

  const checkpoint = (run.rows[0] as { checkpoint?: RunCheckpoint | null }).checkpoint
  const memories = Array.isArray(checkpoint?.memories) ? checkpoint.memories : []

  const [steps, evidence, claims, citations, events] = await Promise.all([
    executor.query(
      `SELECT seq, role, tool, input, output_ref, row_count, duration_ms, status, error, created_at
         FROM public.ai_v2_step WHERE run_id = $1 ORDER BY seq ASC`,
      [runId]
    ),
    executor.query(
      `SELECT evidence_key, kind, metric, label, unit, value, scope, time_range, parents
         FROM public.ai_v2_evidence WHERE run_id = $1 ORDER BY id ASC`,
      [runId]
    ),
    executor.query(
      `SELECT seq, headline, text, evidence_ids, kind
         FROM public.ai_v2_claim WHERE run_id = $1 ORDER BY seq ASC`,
      [runId]
    ),
    executor.query(
      `SELECT seq, chunk_id, document_id, document_name, snippet, score,
              local_chunk_id, doc_version, page_no, start_ms
         FROM public.ai_v2_citation WHERE run_id = $1 ORDER BY seq ASC`,
      [runId]
    ),
    listRunEvents(executor, runId, 0, 1000),
  ])

  return {
    run: run.rows[0],
    steps: steps.rows,
    evidence: evidence.rows,
    claims: claims.rows,
    citations: citations.rows,
    memories: memories as unknown as Array<Record<string, unknown>>,
    events,
  }
}
