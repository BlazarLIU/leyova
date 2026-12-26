/**
 * ai/run/memory-store.ts — 记忆存储抽象 + Memory ACL 网关 + 衰减排序
 *
 * 关键决策（与最终方案一致）：
 *   1. PG-first：默认使用 PostgreSQL assistant_memory_items（含 supersede 覆写与审计）。
 *   2. OpenViking 仅作可选适配器：OPENVIKING_MEMORY_ENABLED=true 且服务可用时启用；
 *      任何检索/写入失败自动无感降级回 PG，绝不阻断主 Run。
 *   3. 所有检索前先由控制面算出最小 allowed scopes（deny-overrides），检索后再做二次脱敏。
 *   4. 引入遗忘衰减：会话记忆衰减最快，组织术语最慢；排序分 = 相关度 × 置信度 × 衰减。
 */

import crypto from 'node:crypto'
import type { DbExecutor } from '../../lib/db.js'
import { env } from '../../config/env.js'
import {
  sanitizeMemoryText,
  scoreMemoryRelevance,
  writeMemory,
  type MemoryContextItem,
  type MemoryScope,
  type WriteMemoryInput,
  type WriteMemoryResult,
} from './memory.js'
import {
  addSessionMessage,
  buildOpenVikingIdentity,
  commitSession as ovCommitSession,
  createSession as ovCreateSession,
  searchMemory as ovSearchMemory,
  writeMemory as ovWriteMemory,
} from '../../lib/openviking-client.js'
import type { AiScopeContext } from '../../lib/ai-types.js'

export interface MemoryQueryContext {
  tenantId: number
  userId?: number | null
  role?: string | null
  conversationId?: string | null
  platform?: string | null
  shopIds?: number[]
  categoryCodes?: string[]
  /** 显式拒绝的范围（deny-overrides，优先级最高） */
  denyScopes?: MemoryScope[]
}

export interface MemoryStore {
  readonly kind: 'pg' | 'openviking'
  search(question: string, ctx: MemoryQueryContext, limit?: number): Promise<MemoryContextItem[]>
  write(input: WriteMemoryInput, options?: { allowSupersede?: boolean }): Promise<WriteMemoryResult>
  /** 会话结束异步沉淀（OpenViking 用；PG 实现为空操作） */
  commitSession?(input: { conversationId: string; summary: string; ctx: MemoryQueryContext }): Promise<void>
}

// ---------------------------------------------------------------------------
// ACL 网关
// ---------------------------------------------------------------------------

export interface MemoryAclDecision {
  tenantId: number
  userId: number | null
  role: string
  allowedScopes: MemoryScope[]
  deniedScopes: MemoryScope[]
  elevated: boolean
  reasons: string[]
}

const ALL_SCOPES: MemoryScope[] = ['session', 'personal', 'role', 'org']
const ELEVATED_ROLES = ['super_admin', 'tenant_admin', 'admin']

export function buildMemoryAcl(ctx: MemoryQueryContext): MemoryAclDecision {
  const denied = new Set<MemoryScope>(ctx.denyScopes || [])
  const allowed = new Set<MemoryScope>(ALL_SCOPES)
  const reasons: string[] = []
  const role = String(ctx.role || '')
  const userId = ctx.userId ?? null
  const elevated = ELEVATED_ROLES.includes(role)

  if (!userId) {
    allowed.delete('personal')
    allowed.delete('session')
    denied.add('personal')
    denied.add('session')
    reasons.push('缺少用户上下文，禁止读取个人/会话记忆')
  }
  if (!role) {
    allowed.delete('role')
    denied.add('role')
    reasons.push('缺少角色上下文，禁止读取角色记忆')
  }

  // deny-overrides：显式拒绝永远优先
  for (const scope of denied) allowed.delete(scope)

  return {
    tenantId: ctx.tenantId,
    userId,
    role,
    allowedScopes: Array.from(allowed),
    deniedScopes: Array.from(denied),
    elevated,
    reasons,
  }
}

const SENSITIVE_MASKERS: Array<{ re: RegExp; replacement: string }> = [
  { re: /(身份证|证件号)\s*[:：]?\s*[0-9Xx]{6,18}/g, replacement: '$1：[已脱敏]' },
  { re: /(银行卡|收款账号|账号)\s*[:：]?\s*\d{6,}/g, replacement: '$1：[已脱敏]' },
  { re: /\b\d{16,19}\b/g, replacement: '[已脱敏]' },
]

/** 检索后二次脱敏：即便控制面漏配 ACL，也不允许敏感数字进入上下文 */
export function maskMemoryContent(text: unknown): string {
  let out = sanitizeMemoryText(text)
  for (const masker of SENSITIVE_MASKERS) out = out.replace(masker.re, masker.replacement)
  return out.trim()
}

export function filterMemoriesByAcl(
  items: MemoryContextItem[],
  acl: MemoryAclDecision,
  ctx: MemoryQueryContext
): MemoryContextItem[] {
  const allowed = new Set(acl.allowedScopes)
  const out: MemoryContextItem[] = []

  for (const item of items) {
    if (!allowed.has(item.scope)) continue
    // 租户归属必须由数据本身携带，不能由当前上下文兜底；缺失即拒绝
    if (item.tenantId == null || Number(item.tenantId) !== acl.tenantId) continue

    if (item.scope === 'personal' || item.scope === 'session') {
      // 个人/会话记忆必须能证明归属当前用户，缺失归属一律拒绝
      if (item.ownerUserId == null || Number(item.ownerUserId) !== Number(acl.userId)) continue
    } else if (item.scope === 'role') {
      // 角色记忆必须能证明 role_key，缺失一律拒绝
      if (!item.roleKey || item.roleKey !== acl.role) continue
    }
    if (item.sensitivity !== 'normal' && !acl.elevated) continue
    if (ctx.platform && item.platform && item.platform !== ctx.platform) continue

    out.push({ ...item, content: maskMemoryContent(item.content) })
  }
  return out
}

// ---------------------------------------------------------------------------
// 遗忘衰减
// ---------------------------------------------------------------------------

const HALF_LIFE_DAYS: Record<MemoryScope, number> = {
  session: 3,
  personal: 180,
  role: 365,
  org: 730,
}

export function memoryDecayFactor(createdAt: string | undefined, scope: MemoryScope, now = Date.now()): number {
  if (!createdAt) return 1
  const created = new Date(createdAt).getTime()
  if (!Number.isFinite(created)) return 1
  const ageDays = Math.max(0, (now - created) / 86_400_000)
  const halfLife = HALF_LIFE_DAYS[scope] || 180
  return Math.pow(0.5, ageDays / halfLife)
}

export interface RankedMemory extends MemoryContextItem {
  score: number
}

/** 排序分 = 相关度 × 置信度 × 衰减；会话摘要按当前会话直接给满分相关度 */
export function rankMemories(
  items: MemoryContextItem[],
  question: string,
  now = Date.now()
): RankedMemory[] {
  return items
    .map((item) => {
      const relevance =
        item.scope === 'session' ? 1 : scoreMemoryRelevance(question, item.content)
      const confidence = Math.min(1, Math.max(0, Number(item.confidence || 0)))
      const score = relevance * confidence * memoryDecayFactor(item.createdAt, item.scope, now)
      return { ...item, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
}

// ---------------------------------------------------------------------------
// PG 实现（默认）
// ---------------------------------------------------------------------------

interface PgMemoryRow {
  id: string
  tenant_id: number
  scope: MemoryScope
  owner_user_id: number | null
  role_key: string | null
  memory_key: string
  content: string
  confidence: string | number
  sensitivity: string
  created_at: Date | string
}

const MAX_CANDIDATES = 200
const DEFAULT_LIMIT = 5

export class PgMemoryStore implements MemoryStore {
  readonly kind = 'pg' as const

  constructor(private readonly db: DbExecutor) {}

  async search(question: string, ctx: MemoryQueryContext, limit = DEFAULT_LIMIT): Promise<MemoryContextItem[]> {
    try {
      const acl = buildMemoryAcl(ctx)
      if (acl.allowedScopes.length === 0) return []

      const params: unknown[] = [ctx.tenantId, acl.allowedScopes, ctx.userId ?? 0, ctx.role || '']
      let sessionClause = ''
      if (ctx.conversationId) {
        params.push(`session:${ctx.conversationId}`)
        sessionClause = `OR (scope = 'session' AND owner_user_id = $3 AND memory_key = $5)`
      }

      const { rows } = await this.db.query<PgMemoryRow>(
        `SELECT id, tenant_id, scope, owner_user_id, role_key, memory_key, content,
                confidence, sensitivity, created_at
           FROM public.assistant_memory_items
          WHERE tenant_id = $1
            AND status = 'active'
            AND sensitivity = 'normal'
            AND scope = ANY($2::text[])
            AND valid_from <= now()
            AND (valid_to IS NULL OR valid_to > now())
            AND (
              (scope IN ('personal', 'session') AND owner_user_id = $3)
              OR (scope = 'role' AND role_key = $4)
              OR scope = 'org'
              ${sessionClause}
            )
          ORDER BY created_at DESC
          LIMIT ${MAX_CANDIDATES}`,
        params
      )

      const items: MemoryContextItem[] = rows.map((row) => ({
        id: row.id,
        scope: row.scope,
        memoryKey: row.memory_key,
        content: row.content,
        confidence: Number(row.confidence || 0),
        sensitivity: row.sensitivity,
        tenantId: row.tenant_id,
        ownerUserId: row.owner_user_id,
        roleKey: row.role_key,
        createdAt: new Date(row.created_at).toISOString(),
      }))

      return rankMemories(filterMemoriesByAcl(items, acl, ctx), question).slice(0, limit)
    } catch {
      // 记忆是旁路能力，失败不影响主 Run
      return []
    }
  }

  async write(input: WriteMemoryInput, options?: { allowSupersede?: boolean }): Promise<WriteMemoryResult> {
    return writeMemory(this.db, input, options)
  }
}

// ---------------------------------------------------------------------------
// OpenViking 可选适配器（PG 控制面 + 失败降级）
// ---------------------------------------------------------------------------

function isOpenVikingConfigured(): boolean {
  return Boolean(env.OPENVIKING_API_BASE && env.OPENVIKING_API_KEY)
}

function toScopeContext(ctx: MemoryQueryContext): AiScopeContext {
  const userId = ctx.userId ?? 0
  const identity = buildOpenVikingIdentity(ctx.tenantId, userId)
  return {
    userId,
    username: `user_${userId}`,
    role: ctx.role || 'ops_staff',
    scopeType: 'user',
    scopeId: String(userId),
    roomScope: [],
    openvikingAccount: identity.account,
    openvikingUser: identity.user,
  }
}

const OV_ACL_HEADER_RE = /^<!--leyova-acl:(\{[\s\S]*?\})-->\s*/

function parseOvChunk(chunk: string): {
  meta: {
    t?: number
    u?: number | null
    r?: string | null
    s?: string
    k?: string
    n?: string
    c?: number
  } | null
  body: string
} {
  const matched = chunk.match(OV_ACL_HEADER_RE)
  if (!matched) return { meta: null, body: chunk }
  try {
    return { meta: JSON.parse(matched[1]), body: chunk.slice(matched[0].length) }
  } catch {
    return { meta: null, body: chunk }
  }
}

/** 把 OpenViking 的 rendered 文本切成可追溯的记忆条目 */
export function parseOpenVikingRendered(rendered: string, _fallbackTenantId?: number): MemoryContextItem[] {
  const chunks = String(rendered || '')
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .slice(0, 20)

  return chunks.map((chunk) => {
    const { meta, body } = parseOvChunk(chunk)
    const category = body.match(/^\[([^\]]+)\]/)?.[1] || meta?.s || 'personal'
    const normalized = String(meta?.s || category)
    const scope: MemoryScope = normalized.includes('session')
      ? 'session'
      : normalized.includes('role')
        ? 'role'
        : normalized.includes('org')
          ? 'org'
          : 'personal'
    const hash = crypto.createHash('sha1').update(body).digest('hex')
    return {
      id: `ov_${hash.slice(0, 12)}`,
      scope,
      memoryKey: meta?.k ? String(meta.k) : `ov:${scope}:${hash.slice(0, 8)}`,
      content: body.replace(/^\[[^\]]+\]\s*/, ''),
      confidence: 0.5,
      sensitivity: meta?.n ? String(meta.n) : 'normal',
      // 没有归属头的条目不给租户，交给 ACL 直接丢弃（fail-closed）
      tenantId: meta?.t != null ? Number(meta.t) : undefined,
      ownerUserId: meta?.u != null ? Number(meta.u) : null,
      roleKey: meta?.r ? String(meta.r) : null,
      createdAt: meta?.c ? new Date(Number(meta.c)).toISOString() : new Date().toISOString(),
    }
  })
}

export class OpenVikingMemoryStore implements MemoryStore {
  readonly kind = 'openviking' as const

  constructor(
    private readonly db: DbExecutor,
    private readonly pg: PgMemoryStore
  ) {}

  async search(question: string, ctx: MemoryQueryContext, limit = DEFAULT_LIMIT): Promise<MemoryContextItem[]> {
    if (!isOpenVikingConfigured()) return this.pg.search(question, ctx, limit)

    try {
      const rendered = await ovSearchMemory(question, toScopeContext(ctx))
      if (!rendered) return this.pg.search(question, ctx, limit)

      const acl = buildMemoryAcl(ctx)
      const visible = filterMemoriesByAcl(parseOpenVikingRendered(rendered, ctx.tenantId), acl, ctx)
      if (visible.length === 0) return this.pg.search(question, ctx, limit)

      // OpenViking 负责召回，PG 控制面仍按同一问题做补充，保证不丢企业术语
      const controlPlane = await this.pg.search(question, ctx, limit)
      const merged = new Map<string, MemoryContextItem>()
      for (const item of [...visible, ...controlPlane]) {
        if (!merged.has(item.memoryKey)) merged.set(item.memoryKey, item)
      }
      return rankMemories(Array.from(merged.values()), question).slice(0, limit)
    } catch {
      return this.pg.search(question, ctx, limit)
    }
  }

  async write(input: WriteMemoryInput, options?: { allowSupersede?: boolean }): Promise<WriteMemoryResult> {
    // PG 始终是控制面与审计底座：写入成功后才同步 OpenViking
    const result = await this.pg.write(input, options)
    if (result.action === 'rejected' || result.action === 'duplicate' || !isOpenVikingConfigured()) {
      return result
    }

    // 角色/组织记忆只留在 PG 控制面，避免多角色共写同一个 OpenViking 用户空间
    if (input.scope !== 'personal' && input.scope !== 'session') return result

    const ctx = toScopeContext({
      tenantId: input.tenantId,
      userId: input.ownerUserId ?? null,
      role: input.roleKey ?? null,
    })
    try {
      await ovWriteMemory(input.content, ctx, 'memories', {
        tenantId: input.tenantId,
        scope: input.scope,
        ownerUserId: input.ownerUserId ?? null,
        roleKey: input.roleKey ?? null,
        memoryKey: input.memoryKey,
        sensitivity: input.sensitivity || 'normal',
      })
    } catch {
      // 同步失败不影响 PG 已落库的记忆
    }
    return result
  }

  async commitSession(input: {
    conversationId: string
    summary: string
    ctx: MemoryQueryContext
  }): Promise<void> {
    if (!isOpenVikingConfigured() || !input.summary) return
    const scope = toScopeContext(input.ctx)
    try {
      const sessionId = await ovCreateSession(scope, `leyova-conv-${input.conversationId}`)
      if (!sessionId) return
      await addSessionMessage(sessionId, 'assistant', input.summary, scope)
      await ovCommitSession(sessionId, scope)
    } catch {
      // 异步沉淀失败不影响主 Run
    }
  }
}

/** 根据开关选择记忆引擎：默认 PG；OpenViking 失败时由适配器内部降级 */
export function resolveMemoryStore(db: DbExecutor): MemoryStore {
  const pg = new PgMemoryStore(db)
  if (!env.OPENVIKING_MEMORY_ENABLED) return pg
  return new OpenVikingMemoryStore(db, pg)
}
