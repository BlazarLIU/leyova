/**
 * ai/run/capability-gate.ts — 统一外部引擎与技能能力门禁（方案 3 P1-2）
 *
 * 设计参照 PraisonAI `skills/models.ts`：
 *   1. 为 OpenViking 记忆、WeKnora 知识库、本地知识平台、LLM 对话/多模态槽位、MCP 服务端定义统一状态：
 *      SkillState: active | degraded | unavailable | unknown
 *   2. 按 EnforcementLevel（disabled | telemetry | warn | strict）决定前置放行、降级告警或 fail-closed 阻断；
 *   3. 运行时热路径默认只做轻量配置检查（零外网阻塞），运维接口可通过 probeExternal=true 做实测探测。
 */

import { getPool, withSystemRlsContext, type DbExecutor } from '../../lib/db.js'
import { env } from '../../config/env.js'
import { getKbConfig } from '../../lib/kb-client.js'
import { inspectExternalAiServices } from '../../services/ai-services-manager.js'
import { loadModelProfiles, type ModelProfile } from '../llm/gateway.js'

export type CapabilityKey =
  | 'memory.openviking'
  | 'kb.weknora'
  | 'kb.local'
  | 'llm.chat'
  | 'llm.multimodal'
  | 'mcp.server'

export type SkillState = 'active' | 'degraded' | 'unavailable' | 'unknown'

export type EnforcementLevel = 'disabled' | 'telemetry' | 'warn' | 'strict'

export interface CapabilityEntry {
  key: CapabilityKey
  label: string
  state: SkillState
  enforcement: EnforcementLevel
  reason?: string
  details?: Record<string, unknown>
}

export interface CapabilitySnapshot {
  checkedAt: string
  tenantId: number
  entries: Record<CapabilityKey, CapabilityEntry>
}

export interface CapabilityRequirement {
  hasImages?: boolean
  needsKnowledge?: boolean
  strictCapabilities?: CapabilityKey[]
  enforcementOverrides?: Partial<Record<CapabilityKey, EnforcementLevel>>
}

export interface CapabilityWarning {
  key: CapabilityKey
  state: SkillState
  enforcement: EnforcementLevel
  message: string
}

export interface CapabilityGateDecision {
  blocked: boolean
  blockReason?: string
  blockedBy: CapabilityKey[]
  warnings: CapabilityWarning[]
  snapshot: CapabilitySnapshot
}

let cachedExternalProbe: {
  at: number
  data: Awaited<ReturnType<typeof inspectExternalAiServices>>
} | null = null
const EXTERNAL_PROBE_TTL_MS = 15_000

async function getExternalProbeCached() {
  if (cachedExternalProbe && Date.now() - cachedExternalProbe.at < EXTERNAL_PROBE_TTL_MS) {
    return cachedExternalProbe.data
  }
  const data = await inspectExternalAiServices()
  cachedExternalProbe = { at: Date.now(), data }
  return data
}

function resolveChatCapability(profiles: ModelProfile[]): CapabilityEntry {
  const usable = profiles.filter((p) => Boolean(p.apiBase && p.apiKey))
  if (usable.length === 0) {
    return {
      key: 'llm.chat',
      label: '文本推理模型槽位',
      state: 'unavailable',
      enforcement: 'warn',
      reason: '未配置可用的外部对话大模型（将回落规则分析引擎）',
    }
  }
  return {
    key: 'llm.chat',
    label: '文本推理模型槽位',
    state: 'active',
    enforcement: 'warn',
    details: { profileCount: usable.length, primaryModel: usable[0].model },
  }
}

function resolveMultimodalCapability(profiles: ModelProfile[]): CapabilityEntry {
  const mm = profiles.filter(
    (p) =>
      Boolean(p.apiBase && p.apiKey) &&
      (p.capability === 'multimodal' || (p.inputModalities || []).includes('image'))
  )
  if (mm.length === 0) {
    return {
      key: 'llm.multimodal',
      label: '多模态识图槽位',
      state: 'unavailable',
      enforcement: 'warn',
      reason: '未配置支持图片输入的多模态模型（将仅保留附件元信息）',
    }
  }
  return {
    key: 'llm.multimodal',
    label: '多模态识图槽位',
    state: 'active',
    enforcement: 'warn',
    details: { profileCount: mm.length, model: mm[0].model },
  }
}

async function resolveLocalKbCapability(db?: DbExecutor): Promise<CapabilityEntry> {
  if (!db) {
    return {
      key: 'kb.local',
      label: '本地 PG 知识平台',
      state: 'unknown',
      enforcement: 'telemetry',
      reason: '未传入数据库连接，跳过本地知识表检查',
    }
  }
  try {
    const { rows } = await db.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'kb_chunks'
       ) AS exists`
    )
    if (rows[0]?.exists) {
      return {
        key: 'kb.local',
        label: '本地 PG 知识平台',
        state: 'active',
        enforcement: 'telemetry',
      }
    }
    return {
      key: 'kb.local',
      label: '本地 PG 知识平台',
      state: 'unavailable',
      enforcement: 'telemetry',
      reason: '未检测到 public.kb_chunks 知识分片表',
    }
  } catch (err) {
    return {
      key: 'kb.local',
      label: '本地 PG 知识平台',
      state: 'degraded',
      enforcement: 'telemetry',
      reason: (err as Error)?.message || '本地知识表探测失败',
    }
  }
}

/**
 * 采集当前租户下各类 AI 能力实时状态；默认只检查配置完整性，probeExternal=true 时额外做网络探活。
 */
export async function inspectCapabilitySnapshot(options: {
  db?: DbExecutor
  tenantId: number
  probeExternal?: boolean
}): Promise<CapabilitySnapshot> {
  const [profiles, kbCfg, localKb] = await Promise.all([
    loadModelProfiles(options.db, options.tenantId).catch(() => [] as ModelProfile[]),
    getKbConfig().catch(() => ({
      provider: 'none' as const,
      baseUrl: '',
      apiKey: '',
      datasetIds: [],
      topK: 5,
      similarityThreshold: 0.2,
    })),
    resolveLocalKbCapability(options.db),
  ])

  let weknoraEntry: CapabilityEntry =
    kbCfg.provider !== 'none' && kbCfg.baseUrl && kbCfg.apiKey
      ? {
          key: 'kb.weknora',
          label: 'WeKnora 企业知识库',
          state: 'active',
          enforcement: 'warn',
          details: { provider: kbCfg.provider, baseUrl: kbCfg.baseUrl },
        }
      : {
          key: 'kb.weknora',
          label: 'WeKnora 企业知识库',
          state: 'unavailable',
          enforcement: 'warn',
          reason: '未配置外部企业知识库地址或密钥，将自动降级本地知识检索',
        }

  const ovConfigured = Boolean(env.OPENVIKING_API_BASE && env.OPENVIKING_MEMORY_ENABLED)
  let openvikingEntry: CapabilityEntry = ovConfigured
    ? {
        key: 'memory.openviking',
        label: 'OpenViking 长期记忆',
        state: 'active',
        enforcement: 'warn',
        details: { baseUrl: env.OPENVIKING_API_BASE },
      }
    : {
        key: 'memory.openviking',
        label: 'OpenViking 长期记忆',
        state: 'unavailable',
        enforcement: 'telemetry',
        reason: 'OpenViking 未启用或未配置，记忆自动使用 PostgreSQL 主存储',
      }

  if (options.probeExternal) {
    try {
      const ext = await getExternalProbeCached()
      if (ext.weknora.providerActive) {
        weknoraEntry = {
          ...weknoraEntry,
          state: ext.weknora.healthy ? 'active' : ext.weknora.reachable ? 'degraded' : 'unavailable',
          reason: ext.weknora.healthy ? undefined : ext.weknora.error || 'WeKnora 探活异常',
        }
      }
      if (ext.openviking.memoryEnabled) {
        openvikingEntry = {
          ...openvikingEntry,
          state: ext.openviking.healthy
            ? 'active'
            : ext.openviking.reachable
              ? 'degraded'
              : 'unavailable',
          reason: ext.openviking.healthy ? undefined : ext.openviking.error || 'OpenViking 探活异常',
        }
      }
    } catch {
      // ignore probe failure; retain config-derived state
    }
  }

  let mcpPluginsSummary: Record<string, unknown> | undefined
  try {
    mcpPluginsSummary = await withSystemRlsContext(options.tenantId, async (client) => {
      const { rows } = await client.query<{ total: number; enabled: number; healthy: number }>(
        `SELECT
           count(*)::int AS total,
           count(*) FILTER (WHERE enabled)::int AS enabled,
           count(*) FILTER (WHERE enabled AND health_status = 'healthy')::int AS healthy
         FROM public.mcp_plugins
         WHERE tenant_id = $1`,
        [options.tenantId],
      )
      return rows[0] || { total: 0, enabled: 0, healthy: 0 }
    })
  } catch {
    mcpPluginsSummary = undefined
  }

  const mcpEntry: CapabilityEntry = env.LEYOVA_MCP_TOKEN
    ? {
        key: 'mcp.server',
        label: 'Streamable HTTP MCP 与插件网关',
        state: 'active',
        enforcement: 'telemetry',
        ...(mcpPluginsSummary ? { details: mcpPluginsSummary } : {}),
      }
    : {
        key: 'mcp.server',
        label: 'Streamable HTTP MCP 与插件网关',
        state: 'unavailable',
        enforcement: 'telemetry',
        reason: '未配置 LEYOVA_MCP_TOKEN，外部 MCP 客户端接入已禁用',
      }

  return {
    checkedAt: new Date().toISOString(),
    tenantId: options.tenantId,
    entries: {
      'memory.openviking': openvikingEntry,
      'kb.weknora': weknoraEntry,
      'kb.local': localKb,
      'llm.chat': resolveChatCapability(profiles),
      'llm.multimodal': resolveMultimodalCapability(profiles),
      'mcp.server': mcpEntry,
    },
  }
}

/**
 * 纯函数门禁评估：结合能力状态与本次任务需求（多模态/强知识依赖/strict 列表）给出放行、告警或阻断结论。
 */
export function evaluateCapabilityGates(
  snapshot: CapabilitySnapshot,
  requirement: CapabilityRequirement = {}
): CapabilityGateDecision {
  const strictSet = new Set<CapabilityKey>(requirement.strictCapabilities || [])
  const overrides = requirement.enforcementOverrides || {}
  const blockedBy: CapabilityKey[] = []
  const warnings: CapabilityWarning[] = []

  const relevantKeys = new Set<CapabilityKey>(['llm.chat', 'memory.openviking', 'kb.weknora'])
  if (requirement.hasImages) relevantKeys.add('llm.multimodal')
  if (requirement.needsKnowledge) relevantKeys.add('kb.local')
  for (const k of strictSet) relevantKeys.add(k)
  for (const k of Object.keys(overrides) as CapabilityKey[]) relevantKeys.add(k)

  for (const key of relevantKeys) {
    const entry = snapshot.entries[key]
    if (!entry) continue
    const effectiveEnforcement: EnforcementLevel = strictSet.has(key)
      ? 'strict'
      : overrides[key] || entry.enforcement

    if (effectiveEnforcement === 'disabled' || entry.state === 'active') continue

    const message = entry.reason || `${entry.label} 当前状态为 ${entry.state}`
    if (effectiveEnforcement === 'strict' && (entry.state === 'unavailable' || entry.state === 'degraded')) {
      blockedBy.push(key)
    } else if (effectiveEnforcement === 'warn' || effectiveEnforcement === 'telemetry') {
      if (effectiveEnforcement === 'warn') {
        warnings.push({
          key,
          state: entry.state,
          enforcement: effectiveEnforcement,
          message,
        })
      }
    }
  }

  const blockReason =
    blockedBy.length > 0
      ? `前置能力门禁未通过（${blockedBy.map((k) => snapshot.entries[k]?.label || k).join('、')} 不可用）`
      : undefined

  return {
    blocked: blockedBy.length > 0,
    blockReason,
    blockedBy,
    warnings,
    snapshot,
  }
}
