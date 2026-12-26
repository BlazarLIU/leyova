/**
 * ai/workflows/workflow-dsl.ts — 声明式受限 Workflow 组合子 DSL（方案 3 P2-1）
 *
 * 设计参照 PraisonAI `workflows/patterns.ts` & `yaml-parser.ts`：
 *   1. 支持 tool / parallel / if / route / hitl_gate 五类强类型原语；
 *   2. 严格结构校验：ALLOWED_WORKFLOW_KEYS / ALLOWED_NODE_KEYS 白名单 + MAX_NESTING_DEPTH=6 +
 *      禁止 __proto__/constructor/prototype 路径访问 + 禁止任意代码表达式；
 *   3. 执行复用 Leyova 既有护栏：DoomLoopGuard + resolveToolPolicy + checkToolAllowed +
 *      executeToolCall (Input/Output Guardrails) + EvidencePacket + Critic 核验。
 */

import type { DbExecutor } from '../../lib/db.js'
import { createEvidencePacket, type EvidencePacket } from '../contract/evidence.js'
import type { Plan, ToolCallPlan } from '../contract/plan.js'
import { executeToolCall, extractEvidenceFromStep, type ExecutedStep } from '../engine/executor.js'
import { synthesizeTemplateReport } from '../engine/reporter/template.js'
import { verifyClaimPacket, type VerificationResult } from '../engine/critic.js'
import { resolveToolPolicy } from '../policy.js'
import { getTool } from '../tool-registry.js'
import { checkToolAllowed, type AgentConfig } from '../run/agent-config.js'
import type { DomainAgentKey } from '../run/agent-router.js'
import { DoomLoopGuard } from '../run/doom-loop.js'
import { buildHitlRequest, mapWithConcurrency, type HitlRequest } from '../run/lead-agent.js'

export const MAX_WORKFLOW_NESTING_DEPTH = 6
export const MAX_WORKFLOW_TOTAL_NODES = 40

export type WorkflowConditionOp =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'exists'
  | 'contains'

export interface WorkflowCondition {
  field: string
  op: WorkflowConditionOp
  value?: unknown
}

export interface WorkflowToolNode {
  type: 'tool'
  id: string
  tool: ToolCallPlan['tool']
  purpose?: string
  args?: Record<string, unknown>
  agentDomain?: DomainAgentKey
}

export interface WorkflowParallelNode {
  type: 'parallel'
  id: string
  steps: WorkflowNode[]
  concurrency?: number
}

export interface WorkflowIfNode {
  type: 'if'
  id: string
  condition: WorkflowCondition
  then: WorkflowNode[]
  else?: WorkflowNode[]
}

export interface WorkflowRouteNode {
  type: 'route'
  id: string
  key: string
  branches: Record<string, WorkflowNode[]>
  default?: WorkflowNode[]
}

export interface WorkflowHitlGateNode {
  type: 'hitl_gate'
  id: string
  riskTier?: 'R2' | 'R3'
  reason: string
  targetTool?: string
}

export type WorkflowNode =
  | WorkflowToolNode
  | WorkflowParallelNode
  | WorkflowIfNode
  | WorkflowRouteNode
  | WorkflowHitlGateNode

export interface WorkflowDefinition {
  key: string
  name: string
  description: string
  version: string
  defaultAgentDomain?: DomainAgentKey
  steps: WorkflowNode[]
}

const ALLOWED_WORKFLOW_KEYS = new Set([
  'key',
  'name',
  'description',
  'version',
  'defaultAgentDomain',
  'steps',
])

const ALLOWED_NODE_KEYS: Record<WorkflowNode['type'], ReadonlySet<string>> = {
  tool: new Set(['type', 'id', 'tool', 'purpose', 'args', 'agentDomain']),
  parallel: new Set(['type', 'id', 'steps', 'concurrency']),
  if: new Set(['type', 'id', 'condition', 'then', 'else']),
  route: new Set(['type', 'id', 'key', 'branches', 'default']),
  hitl_gate: new Set(['type', 'id', 'riskTier', 'reason', 'targetTool']),
}

const ALLOWED_OPS = new Set<WorkflowConditionOp>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'exists',
  'contains',
])

const UNSAFE_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

export interface WorkflowValidationResult {
  valid: boolean
  errors: string[]
  nodeCount: number
  maxDepth: number
}

function assertOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[]
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`${path}: 不允许的字段 "${key}"（白名单拦截）`)
    }
  }
}

export function validateWorkflowDefinition(raw: unknown): WorkflowValidationResult {
  const errors: string[] = []
  let nodeCount = 0
  let maxDepth = 0
  const seenIds = new Set<string>()

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Workflow 定义必须为非空对象'], nodeCount: 0, maxDepth: 0 }
  }

  const def = raw as Record<string, unknown>
  assertOnlyAllowedKeys(def, ALLOWED_WORKFLOW_KEYS, 'workflow', errors)
  if (typeof def.key !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(def.key)) {
    errors.push('workflow.key 必须为 2-64 位小写字母、数字或下划线')
  }
  if (typeof def.name !== 'string' || !def.name.trim()) {
    errors.push('workflow.name 不能为空')
  }
  if (!Array.isArray(def.steps) || def.steps.length === 0) {
    errors.push('workflow.steps 必须是非空数组')
    return { valid: false, errors, nodeCount, maxDepth }
  }

  function walkNode(nodeRaw: unknown, depth: number, path: string): void {
    maxDepth = Math.max(maxDepth, depth)
    if (depth > MAX_WORKFLOW_NESTING_DEPTH) {
      errors.push(`${path}: 嵌套深度超过上限 ${MAX_WORKFLOW_NESTING_DEPTH}`)
      return
    }
    nodeCount += 1
    if (nodeCount > MAX_WORKFLOW_TOTAL_NODES) {
      errors.push(`${path}: 节点总数超过上限 ${MAX_WORKFLOW_TOTAL_NODES}`)
      return
    }
    if (!nodeRaw || typeof nodeRaw !== 'object' || Array.isArray(nodeRaw)) {
      errors.push(`${path}: 节点必须为对象`)
      return
    }

    const node = nodeRaw as Record<string, unknown>
    const type = node.type as WorkflowNode['type']
    if (!type || !(type in ALLOWED_NODE_KEYS)) {
      errors.push(`${path}: 不支持的节点类型 "${String(node.type)}"`)
      return
    }

    assertOnlyAllowedKeys(node, ALLOWED_NODE_KEYS[type], path, errors)

    if (typeof node.id !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(node.id)) {
      errors.push(`${path}.id 无效`)
    } else if (seenIds.has(node.id)) {
      errors.push(`${path}.id "${node.id}" 重复`)
    } else {
      seenIds.add(node.id)
    }

    if (type === 'tool') {
      if (typeof node.tool !== 'string' || !node.tool.trim()) {
        errors.push(`${path}.tool 不能为空`)
      }
      if (node.args !== undefined && (typeof node.args !== 'object' || node.args === null || Array.isArray(node.args))) {
        errors.push(`${path}.args 必须为对象`)
      }
    } else if (type === 'parallel') {
      if (!Array.isArray(node.steps) || node.steps.length === 0) {
        errors.push(`${path}.steps 必须是非空数组`)
      } else {
        node.steps.forEach((child, i) => walkNode(child, depth + 1, `${path}.steps[${i}]`))
      }
    } else if (type === 'if') {
      const cond = node.condition as Record<string, unknown> | undefined
      if (!cond || typeof cond.field !== 'string' || !ALLOWED_OPS.has(cond.op as WorkflowConditionOp)) {
        errors.push(`${path}.condition 非法或包含不支持的操作符`)
      } else if (cond.field.split('.').some((seg) => UNSAFE_PATH_SEGMENTS.has(seg))) {
        errors.push(`${path}.condition.field 包含禁用路径段`)
      }
      if (!Array.isArray(node.then) || node.then.length === 0) {
        errors.push(`${path}.then 必须是非空数组`)
      } else {
        node.then.forEach((child, i) => walkNode(child, depth + 1, `${path}.then[${i}]`))
      }
      if (node.else !== undefined) {
        if (!Array.isArray(node.else)) {
          errors.push(`${path}.else 必须为数组`)
        } else {
          node.else.forEach((child, i) => walkNode(child, depth + 1, `${path}.else[${i}]`))
        }
      }
    } else if (type === 'route') {
      if (typeof node.key !== 'string' || node.key.split('.').some((s) => UNSAFE_PATH_SEGMENTS.has(s))) {
        errors.push(`${path}.key 非法`)
      }
      const branches = node.branches as Record<string, unknown> | undefined
      if (!branches || typeof branches !== 'object' || Array.isArray(branches)) {
        errors.push(`${path}.branches 必须为对象映射`)
      } else {
        for (const [bKey, bList] of Object.entries(branches)) {
          if (!Array.isArray(bList)) {
            errors.push(`${path}.branches.${bKey} 必须为数组`)
          } else {
            bList.forEach((child, i) => walkNode(child, depth + 1, `${path}.branches.${bKey}[${i}]`))
          }
        }
      }
      if (node.default !== undefined) {
        if (!Array.isArray(node.default)) {
          errors.push(`${path}.default 必须为数组`)
        } else {
          node.default.forEach((child, i) => walkNode(child, depth + 1, `${path}.default[${i}]`))
        }
      }
    } else if (type === 'hitl_gate') {
      if (typeof node.reason !== 'string' || !node.reason.trim()) {
        errors.push(`${path}.reason 不能为空`)
      }
    }
  }

  def.steps.forEach((step, idx) => walkNode(step, 1, `workflow.steps[${idx}]`))
  return { valid: errors.length === 0, errors, nodeCount, maxDepth }
}

export function resolveDotPath(vars: Record<string, unknown>, dotPath: string): unknown {
  const segments = String(dotPath || '').split('.').filter(Boolean)
  let current: unknown = vars
  for (const seg of segments) {
    if (UNSAFE_PATH_SEGMENTS.has(seg)) return undefined
    if (current === null || current === undefined || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[seg]
  }
  return current
}

export function evaluateWorkflowCondition(
  cond: WorkflowCondition,
  vars: Record<string, unknown>
): boolean {
  const actual = resolveDotPath(vars, cond.field)
  switch (cond.op) {
    case 'exists':
      return actual !== undefined && actual !== null && actual !== ''
    case 'eq':
      return actual === cond.value
    case 'neq':
      return actual !== cond.value
    case 'gt':
      return typeof actual === 'number' && typeof cond.value === 'number' && actual > cond.value
    case 'gte':
      return typeof actual === 'number' && typeof cond.value === 'number' && actual >= cond.value
    case 'lt':
      return typeof actual === 'number' && typeof cond.value === 'number' && actual < cond.value
    case 'lte':
      return typeof actual === 'number' && typeof cond.value === 'number' && actual <= cond.value
    case 'contains':
      if (typeof actual === 'string') return actual.includes(String(cond.value ?? ''))
      if (Array.isArray(actual)) return actual.includes(cond.value)
      return false
    default:
      return false
  }
}

export interface ExecuteWorkflowDeps {
  db: DbExecutor
  tenantId: number
  role: string
  agent?: AgentConfig | null
  agentForKey?: (domain: DomainAgentKey) => Promise<AgentConfig | null>
  scope?: string[] | null
  initialVars?: Record<string, unknown>
}

export interface WorkflowExecutionResult {
  workflowKey: string
  name: string
  status: 'completed' | 'pending_approval' | 'failed'
  steps: ExecutedStep[]
  evidence: EvidencePacket
  verification: VerificationResult
  outputs: Record<string, unknown>
  hitl: HitlRequest[]
  trace: Array<{ nodeId: string; type: WorkflowNode['type']; status: 'executed' | 'skipped' | 'hitl' }>
  durationMs: number
}

export async function executeWorkflow(
  def: WorkflowDefinition,
  deps: ExecuteWorkflowDeps
): Promise<WorkflowExecutionResult> {
  const validation = validateWorkflowDefinition(def)
  if (!validation.valid) {
    throw new Error(`[workflow] 定义校验失败：${validation.errors.join('；')}`)
  }

  const startedAt = Date.now()
  const evidence = createEvidencePacket()
  const steps: ExecutedStep[] = []
  const hitl: HitlRequest[] = []
  const outputs: Record<string, unknown> = { ...(deps.initialVars || {}) }
  const trace: WorkflowExecutionResult['trace'] = []
  const doomGuard = new DoomLoopGuard()
  let seq = 0

  async function runNodes(nodes: WorkflowNode[]): Promise<void> {
    for (const node of nodes) {
      if (node.type === 'tool') {
        const domain = node.agentDomain || def.defaultAgentDomain || 'business_analyst'
        const activeAgent = deps.agentForKey
          ? await deps.agentForKey(domain)
          : deps.agent || null

        const args = node.args || {}
        const doomCheck = doomGuard.check(node.tool, args)
        if (doomCheck.action === 'circuit_break') {
          trace.push({ nodeId: node.id, type: node.type, status: 'skipped' })
          break
        }
        if (doomCheck.action === 'skip_repeat') {
          trace.push({ nodeId: node.id, type: node.type, status: 'skipped' })
          continue
        }

        const toolDef = getTool(node.tool)
        const policy = await resolveToolPolicy(deps.db, deps.tenantId, {
          name: node.tool,
          riskLevel: toolDef?.riskLevel || 'read_only',
        })
        if (policy.effect === 'deny') {
          throw new Error(`工作流节点 ${node.id} 工具被拒绝：${policy.reason}`)
        }
        const agentAllowed = checkToolAllowed(activeAgent, {
          name: node.tool,
          riskLevel: toolDef?.riskLevel || 'read_only',
        })
        if (!agentAllowed.allowed) {
          throw new Error(`工作流节点 ${node.id} 工具被拒绝：${agentAllowed.reason}`)
        }
        if (policy.effect === 'require_approval') {
          hitl.push(
            buildHitlRequest({
              question: def.name,
              tool: node.tool,
              riskTier: policy.tier,
              reason: policy.reason,
            })
          )
          trace.push({ nodeId: node.id, type: node.type, status: 'hitl' })
          continue
        }

        const stepStart = Date.now()
        try {
          const executed = await executeToolCall(
            { tool: node.tool, args, purpose: node.purpose || node.id },
            deps.scope ?? null,
            deps.db,
            { role: deps.role }
          )
          doomGuard.record(node.tool, args, true)
          seq += 1
          const step: ExecutedStep = {
            seq,
            role: 'executor',
            toolName: node.tool,
            input: args,
            output: executed.output,
            rowCount: executed.rowCount,
            durationMs: Date.now() - stepStart,
          }
          steps.push(step)
          extractEvidenceFromStep(node.tool, args, executed.output, evidence)
          outputs[node.id] = executed.output
          trace.push({ nodeId: node.id, type: node.type, status: 'executed' })
        } catch (err) {
          doomGuard.record(node.tool, args, false, (err as Error)?.message)
          if (doomGuard.isBroken()) {
            trace.push({ nodeId: node.id, type: node.type, status: 'skipped' })
            break
          }
          throw err
        }
      } else if (node.type === 'parallel') {
        const concurrency = Math.max(1, Math.min(4, node.concurrency ?? 3))
        trace.push({ nodeId: node.id, type: node.type, status: 'executed' })
        await mapWithConcurrency(node.steps, concurrency, async (child) => {
          await runNodes([child])
        })
      } else if (node.type === 'if') {
        const matched = evaluateWorkflowCondition(node.condition, outputs)
        trace.push({ nodeId: node.id, type: node.type, status: 'executed' })
        await runNodes(matched ? node.then : node.else || [])
      } else if (node.type === 'route') {
        const rawKey = resolveDotPath(outputs, node.key)
        const branchKey = rawKey === undefined || rawKey === null ? '' : String(rawKey)
        const branch = node.branches[branchKey] || node.default || []
        trace.push({ nodeId: node.id, type: node.type, status: branch.length > 0 ? 'executed' : 'skipped' })
        await runNodes(branch)
      } else if (node.type === 'hitl_gate') {
        hitl.push(
          buildHitlRequest({
            question: `${def.name}（${node.id}）`,
            tool: node.targetTool,
            riskTier: node.riskTier || 'R2',
            reason: node.reason,
          })
        )
        trace.push({ nodeId: node.id, type: node.type, status: 'hitl' })
      }
    }
  }

  await runNodes(def.steps)

  const syntheticPlan: Plan = {
    intent: 'review',
    question_rewrite: def.name,
    resolved: { metrics: [], dimensions: [], unresolved_terms: [] },
    time_range: { from: '', to: '' },
    needs_clarification: false,
    engine: 'rule',
    calls: steps.map((s) => ({
      tool: s.toolName as ToolCallPlan['tool'],
      purpose: s.toolName,
      args: s.input,
    })),
  }
  const draft = synthesizeTemplateReport(syntheticPlan, steps, evidence)
  const verification = verifyClaimPacket(draft, evidence, {
    allowEmptyClaims: steps.length === 0 && hitl.length > 0,
  })

  return {
    workflowKey: def.key,
    name: def.name,
    status: hitl.length > 0 ? 'pending_approval' : 'completed',
    steps,
    evidence,
    verification,
    outputs,
    hitl,
    trace,
    durationMs: Date.now() - startedAt,
  }
}

// ---------------------------------------------------------------------------
// 内置高价值电商经营闭环配方（Declarative Recipes）
// ---------------------------------------------------------------------------

export const BUILTIN_WORKFLOWS: Record<string, WorkflowDefinition> = {
  pre_live_inspection: {
    key: 'pre_live_inspection',
    name: '每日开播前全链路巡检闭环',
    description: '并发扫描备货安全库存、主播排班与平台告警，发现异常自动串联净ROI与合规规则排查，最终产开播前 HITL 确认卡。',
    version: '1.0.0',
    defaultAgentDomain: 'live_ops',
    steps: [
      {
        type: 'parallel',
        id: 'scan_basics',
        concurrency: 3,
        steps: [
          {
            type: 'tool',
            id: 'inventory_scan',
            tool: 'get_inventory_context',
            purpose: '检查安全库存预警商品',
            args: { lowStockOnly: true, limit: 15 },
            agentDomain: 'merchandising',
          },
          {
            type: 'tool',
            id: 'schedule_scan',
            tool: 'get_anchor_schedule_context',
            purpose: '核对今日主播排班与档期',
            args: { days: 3, limit: 15 },
            agentDomain: 'live_ops',
          },
          {
            type: 'tool',
            id: 'alerts_scan',
            tool: 'get_alerts_and_tasks_context',
            purpose: '排查未处理系统告警与待办',
            args: { limit: 15 },
            agentDomain: 'business_analyst',
          },
        ],
      },
      {
        type: 'if',
        id: 'check_alert_or_low_stock',
        condition: { field: 'alerts_scan.rowCount', op: 'gt', value: 0 },
        then: [
          {
            type: 'tool',
            id: 'compliance_double_check',
            tool: 'get_compliance_rules',
            purpose: '存在未结告警时联动核查平台合规红线',
            args: { limit: 10 },
            agentDomain: 'compliance_advisor',
          },
        ],
        else: [
          {
            type: 'tool',
            id: 'roi_baseline_check',
            tool: 'get_net_roi_summary',
            purpose: '拉取近 7 日净 ROI 基线作为开播投放参考',
            args: { days: 7 },
            agentDomain: 'ads_ops',
          },
        ],
      },
      {
        type: 'hitl_gate',
        id: 'pre_live_signoff',
        riskTier: 'R2',
        reason: '开播前巡检已完成，如需锁库补货或调整线上直播排班请运营负责人确认。',
      },
    ],
  },
  anomaly_root_cause_closure: {
    key: 'anomaly_root_cause_closure',
    name: '经营异动归因与合规排查闭环',
    description: '并发采集净 ROI 与售后退货情况，再联动数据质量与合规规则定位根本原因。',
    version: '1.0.0',
    defaultAgentDomain: 'business_analyst',
    steps: [
      {
        type: 'parallel',
        id: 'gather_signals',
        concurrency: 2,
        steps: [
          {
            type: 'tool',
            id: 'net_roi',
            tool: 'get_net_roi_summary',
            purpose: '获取全平台真实净 ROI 汇总',
            args: { days: 14 },
            agentDomain: 'finance',
          },
          {
            type: 'tool',
            id: 'after_sales',
            tool: 'get_after_sales_context',
            purpose: '检查近期售后与退货原因分布',
            args: { days: 14, limit: 15 },
            agentDomain: 'merchandising',
          },
        ],
      },
      {
        type: 'tool',
        id: 'data_quality',
        tool: 'get_data_quality_context',
        purpose: '排除数据批次未覆盖或口径异常干扰',
        args: { limit: 10 },
        agentDomain: 'business_analyst',
      },
      {
        type: 'tool',
        id: 'compliance_rules',
        tool: 'get_compliance_rules',
        purpose: '检索最新合规规则防止违规投放与口播',
        args: { limit: 10 },
        agentDomain: 'compliance_advisor',
      },
    ],
  },
}

export interface WorkflowListItem {
  key: string
  name: string
  description: string
  version: string
  stepCount: number
  source: 'builtin' | 'custom'
  definition: WorkflowDefinition
}

export function listBuiltinWorkflows(): WorkflowListItem[] {
  return Object.values(BUILTIN_WORKFLOWS).map((w) => ({
    key: w.key,
    name: w.name,
    description: w.description,
    version: w.version,
    stepCount: w.steps.length,
    source: 'builtin' as const,
    definition: w,
  }))
}

export function getBuiltinWorkflow(key: string): WorkflowDefinition | null {
  return BUILTIN_WORKFLOWS[key] || null
}

/** 列出当前租户全部可用工作流（内置 + 持久化自定义配方） */
export async function listAllWorkflows(
  db: DbExecutor,
  tenantId: number
): Promise<WorkflowListItem[]> {
  const map = new Map<string, WorkflowListItem>()
  for (const item of listBuiltinWorkflows()) {
    map.set(item.key, item)
  }

  try {
    const { rows } = await db.query<{
      workflow_key: string
      name: string
      description: string
      version: string
      definition: WorkflowDefinition
    }>(
      `SELECT workflow_key, name, description, version, definition
         FROM public.ai_workflows
        WHERE tenant_id = $1 AND is_enabled = TRUE
        ORDER BY updated_at DESC`,
      [tenantId]
    )
    for (const row of rows) {
      if (!row.definition || typeof row.definition !== 'object') continue
      const def = row.definition
      map.set(row.workflow_key, {
        key: row.workflow_key,
        name: row.name || def.name,
        description: row.description || def.description || '',
        version: row.version || def.version || '1.0.0',
        stepCount: Array.isArray(def.steps) ? def.steps.length : 0,
        source: 'custom',
        definition: def,
      })
    }
  } catch {
    // 迁移未跑时安全退化为内置配方，不影响可用性
  }

  return Array.from(map.values())
}

export async function getWorkflowDefinition(
  key: string,
  db?: DbExecutor,
  tenantId?: number
): Promise<WorkflowDefinition | null> {
  if (db && tenantId) {
    try {
      const { rows } = await db.query<{ definition: WorkflowDefinition }>(
        `SELECT definition
           FROM public.ai_workflows
          WHERE tenant_id = $1 AND workflow_key = $2 AND is_enabled = TRUE
          LIMIT 1`,
        [tenantId, key]
      )
      if (rows[0]?.definition) return rows[0].definition
    } catch {
      // fall through to built-in
    }
  }
  return getBuiltinWorkflow(key)
}

export async function upsertCustomWorkflow(
  db: DbExecutor,
  tenantId: number,
  rawDef: unknown,
  createdBy?: number | null
): Promise<WorkflowListItem> {
  const check = validateWorkflowDefinition(rawDef)
  if (!check.valid) {
    throw new Error(`工作流定义校验失败：${check.errors.join('；')}`)
  }
  const def = rawDef as WorkflowDefinition
  const version = String(def.version || '1.0.0').slice(0, 32)
  const description = String(def.description || '')

  await db.query(
    `INSERT INTO public.ai_workflows
       (tenant_id, workflow_key, name, description, version, definition, is_enabled, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, TRUE, $7)
     ON CONFLICT (tenant_id, workflow_key) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       version = EXCLUDED.version,
       definition = EXCLUDED.definition,
       is_enabled = TRUE,
       updated_at = now()`,
    [tenantId, def.key, def.name.trim(), description, version, JSON.stringify(def), createdBy ?? null]
  )

  return {
    key: def.key,
    name: def.name.trim(),
    description,
    version,
    stepCount: def.steps.length,
    source: 'custom',
    definition: def,
  }
}

export async function deleteCustomWorkflow(
  db: DbExecutor,
  tenantId: number,
  workflowKey: string
): Promise<boolean> {
  const { rowCount } = await db.query(
    `DELETE FROM public.ai_workflows WHERE tenant_id = $1 AND workflow_key = $2`,
    [tenantId, workflowKey]
  )
  return (rowCount || 0) > 0
}
