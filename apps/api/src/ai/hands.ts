/**
 * ai/hands.ts — Hands 定时自驱 Agent（纯 TypeScript + pg-boss）
 *
 * 三类高频 Hand：
 *   1. pre_live_brief            开播前 2 小时自动生成作战简报；
 *   2. stream_anomaly_attribution 场中掉流 / GMV 异动归因汇总（复用 detectAnomalies）；
 *   3. compliance_digest          合规巡检新规提炼草案。
 *
 * 约束：
 *   - 只读生成，不自动修改任何业务事实；写操作仍走审批。
 *   - 结果通过飞书 / 钉钉 / 通用 Webhook 主动推送，并附系统深链。
 *   - 无新内容时不打扰（shouldPush=false），运行记录仍落审计表。
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { getPool, type DbExecutor } from '../lib/db.js'
import { env } from '../config/env.js'
import { detectAnomalies } from '../cron/detect-anomalies.js'
import { logger } from '../lib/logger.js'
import { isLocalOrPrivateHost } from './llm/provider.js'

export type HandKind = 'pre_live_brief' | 'stream_anomaly_attribution' | 'compliance_digest'

export const HAND_LABELS: Record<HandKind, string> = {
  pre_live_brief: '开播前作战简报',
  stream_anomaly_attribution: '场中异动归因',
  compliance_digest: '合规新规提炼',
}

export const HAND_DEEP_LINKS: Record<HandKind, string> = {
  pre_live_brief: '/ai-ops/cockpit',
  stream_anomaly_attribution: '/ai-ops/cockpit',
  compliance_digest: '/compliance/rules',
}

export interface HandTarget {
  url: string
  type: 'feishu' | 'dingtalk' | 'generic'
}

export interface HandResult {
  kind: HandKind
  label: string
  title: string
  summary: string
  markdown: string
  deepLink: string
  pushed: boolean
  shouldPush: boolean
  targets: number
  detail: Record<string, unknown>
  durationMs: number
}

interface HandRunOptions {
  tenantId?: number
  db?: DbExecutor
  /** 是否推送；默认 true */
  push?: boolean
  /** 强制生成（即使无新内容也推送） */
  force?: boolean
}

function webOrigin(): string {
  return String(env.WEB_ORIGIN || '').replace(/\/+$/, '')
}

function deepLinkUrl(kind: HandKind): string {
  return `${webOrigin()}${HAND_DEEP_LINKS[kind]}`
}

/** 解析推送目标：优先租户级 ai_hand_config，其次环境变量，最后不推送 */
export async function resolveHandTargets(
  db: DbExecutor,
  tenantId: number,
  kind: HandKind
): Promise<HandTarget[]> {
  try {
    const { rows } = await db.query<{ webhook_url: string; webhook_type: string }>(
      `SELECT webhook_url, webhook_type
         FROM public.ai_hand_config
        WHERE tenant_id = $1
          AND hand_key IN ($2, '*')
          AND is_enabled = TRUE
          AND webhook_url <> ''
        ORDER BY (hand_key = $2) DESC
        LIMIT 3`,
      [tenantId, kind]
    )
    if (rows.length > 0) {
      return rows.map((row) => ({
        url: row.webhook_url,
        type: normalizeWebhookType(row.webhook_type),
      }))
    }
  } catch {
    // 表尚未迁移或查询失败时回落到环境变量
  }

  if (env.AI_HANDS_WEBHOOK_URL) {
    return [{ url: env.AI_HANDS_WEBHOOK_URL, type: env.AI_HANDS_WEBHOOK_TYPE }]
  }
  return []
}

function normalizeWebhookType(value: string): HandTarget['type'] {
  return value === 'dingtalk' || value === 'generic' ? value : 'feishu'
}

function buildWebhookPayload(target: HandTarget, text: string): Record<string, unknown> {
  if (target.type === 'feishu') return { msg_type: 'text', content: { text } }
  if (target.type === 'dingtalk') return { msgtype: 'text', text: { content: text } }
  return { text }
}

function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '').toLowerCase()
  const mapped = clean.startsWith('::ffff:') ? clean.slice(7) : clean
  if (isIP(mapped) === 4) {
    const parts = mapped.split('.').map(Number)
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
    const [a, b] = parts
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    return false
  }
  if (isIP(clean) === 6) {
    if (clean === '::' || clean === '::1') return true
    if (/^(fe[89ab]|fc|fd)/i.test(clean)) return true
    return false
  }
  return true
}

/** 校验 Hands Webhook 目标地址：仅允许公网 http(s)，拒绝环回/内网/云元数据与 DNS 重绑定 */
export async function validateSafeWebhookUrl(
  rawUrl: string,
  options: { skipDns?: boolean } = {}
): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
  const trimmed = String(rawUrl || '').trim()
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, reason: 'Webhook 地址必须为 http(s) URL' }
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, reason: 'Webhook 地址格式不合法' }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Webhook 地址禁止包含认证凭据' }
  }
  if (isLocalOrPrivateHost(trimmed)) {
    return { ok: false, reason: 'Webhook 地址禁止指向本机或内网地址' }
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isIP(hostname) !== 0) {
    return isPrivateIpAddress(hostname)
      ? { ok: false, reason: 'Webhook IP 属于受限私网或保留网段' }
      : { ok: true, url: trimmed }
  }
  if (options.skipDns) return { ok: true, url: trimmed }
  try {
    const resolved = await dnsLookup(hostname, { all: true })
    if (!resolved.length || resolved.some((entry) => isPrivateIpAddress(entry.address))) {
      return { ok: false, reason: 'Webhook 域名解析结果包含私网或无效地址' }
    }
  } catch {
    return { ok: false, reason: 'Webhook 域名无法解析，已拒绝发送' }
  }
  return { ok: true, url: trimmed }
}

async function deliver(targets: HandTarget[], text: string): Promise<boolean> {
  let ok = false
  for (const target of targets) {
    const safe = await validateSafeWebhookUrl(target.url)
    if (!safe.ok) {
      logger.warn({ reason: safe.reason }, '[Hands] blocked unsafe webhook target')
      continue
    }
    try {
      const response = await fetch(safe.url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildWebhookPayload(target, text)),
        signal: AbortSignal.timeout(6000),
      })
      if (response.ok) ok = true
      else logger.warn({ status: response.status }, '[Hands] webhook returned non-2xx')
    } catch (err) {
      logger.warn({ err: (err as Error)?.message }, '[Hands] webhook delivery failed')
    }
  }
  return ok
}

async function recordHandRun(
  db: DbExecutor,
  input: {
    tenantId: number
    kind: HandKind
    status: 'success' | 'skipped' | 'failed'
    summary: string
    detail: Record<string, unknown>
    pushed: boolean
  }
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO public.ai_hand_run (tenant_id, hand_key, status, summary, detail, pushed)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [input.tenantId, input.kind, input.status, input.summary.slice(0, 2000), JSON.stringify(input.detail), input.pushed]
    )
  } catch {
    // 审计表不可用时不影响推送结果
  }
}

// ---------------------------------------------------------------------------
// Hand 1：开播前 2 小时作战简报
// ---------------------------------------------------------------------------

interface UpcomingSessionRow {
  id: number
  title: string
  start_time: string | null
  status: string
  anchor_name: string | null
  room_name: string | null
  anchor_id: number | null
}

async function buildPreLiveBrief(db: DbExecutor, tenantId: number): Promise<{
  markdown: string
  summary: string
  shouldPush: boolean
  detail: Record<string, unknown>
}> {
  const { rows } = await db.query<UpcomingSessionRow>(
    `SELECT ls.id, ls.title, ls.start_time::text AS start_time, ls.status,
            a.name AS anchor_name, r.name AS room_name, ls.anchor_id
       FROM public.live_sessions ls
       LEFT JOIN public.anchors a ON a.id = ls.anchor_id
       LEFT JOIN public.live_rooms r ON r.id = ls.room_id
       LEFT JOIN public.dim_shop s ON s.id = r.shop_id
      WHERE ls.date = (now() AT TIME ZONE 'Asia/Shanghai')::date
        AND ls.status IN ('scheduled', 'live')
        AND (s.tenant_id = $1 OR s.id IS NULL)
        AND (ls.start_time IS NULL OR (ls.date + ls.start_time)
             BETWEEN (now() AT TIME ZONE 'Asia/Shanghai')
             AND (now() AT TIME ZONE 'Asia/Shanghai') + interval '2 hours')
      ORDER BY ls.start_time ASC NULLS LAST
      LIMIT 10`,
    [tenantId]
  ).catch(() => ({ rows: [] as UpcomingSessionRow[] }))

  if (rows.length === 0) {
    return {
      markdown: '### 🎬 开播前作战简报\n近 2 小时无待开播场次。',
      summary: '近 2 小时无待开播场次',
      shouldPush: false,
      detail: { sessions: 0 },
    }
  }

  const lines: string[] = ['### 🎬 开播前作战简报']
  const details: Array<Record<string, unknown>> = []

  for (const session of rows) {
    let lastGmv = 0
    let lastOrders = 0
    if (session.anchor_id) {
      const history = await db
        .query<{ gmv: string; orders: string }>(
          `SELECT COALESCE(SUM(gmv), 0)::text AS gmv, COALESCE(SUM(orders), 0)::text AS orders
             FROM public.live_sessions
            WHERE anchor_id = $1
              AND date = (now() AT TIME ZONE 'Asia/Shanghai')::date - 1
              AND status = 'completed'`,
          [session.anchor_id]
        )
        .catch(() => ({ rows: [{ gmv: '0', orders: '0' }] }))
      lastGmv = Number(history.rows[0]?.gmv || 0)
      lastOrders = Number(history.rows[0]?.orders || 0)
    }

    const startTime = session.start_time ? session.start_time.slice(0, 5) : '待定'
    lines.push(
      `- **${startTime} ${session.room_name || '未分配直播间'}**｜主播：${session.anchor_name || '未分配'}｜场次：${session.title || '未命名'}`
    )
    lines.push(
      `  - 昨日同主播参考：GMV ${lastGmv.toFixed(2)} 元，订单 ${lastOrders} 单`
    )
    details.push({
      sessionId: session.id,
      anchor: session.anchor_name,
      room: session.room_name,
      startTime,
      lastGmv,
      lastOrders,
    })
  }

  lines.push('')
  lines.push('#### ✅ 开播前清单')
  lines.push('- 核对直播间网络与推流状态，确认备用线路')
  lines.push('- 复核今日货盘与库存，爆品链接提前置顶')
  lines.push('- 检查投放计划余额与出价，避免开局掉量')
  lines.push('- 主播提词卡与合规红线话术确认')

  return {
    markdown: lines.join('\n'),
    summary: `未来 2 小时 ${rows.length} 场待开播`,
    shouldPush: true,
    detail: { sessions: details.length, details },
  }
}

// ---------------------------------------------------------------------------
// Hand 2：场中掉流 / GMV 异动归因
// ---------------------------------------------------------------------------

interface AnomalyRow {
  id: number
  severity: string
  title: string
  description: string
  event_time: string
}

async function buildAnomalyDigest(db: DbExecutor, tenantId: number): Promise<{
  markdown: string
  summary: string
  shouldPush: boolean
  detail: Record<string, unknown>
}> {
  // 复用现有确定性异常检测（幂等、写 alert_events），失败不阻断汇总
  await detectAnomalies(tenantId).catch((err) => {
    logger.warn({ err: (err as Error)?.message }, '[Hands] detectAnomalies failed')
  })

  // B8: 只取本租户告警；M5: 只取未推送过的告警（pushed_at 水位），防止轮询重复推送
  const { rows } = await db.query<AnomalyRow>(
    `SELECT id, severity, title, description, event_time::text AS event_time
       FROM public.alert_events
      WHERE tenant_id = $1
        AND event_time >= now() - interval '2 hours'
        AND status IN ('pending', 'processing')
        AND pushed_at IS NULL
      ORDER BY (severity = 'critical') DESC, event_time DESC
      LIMIT 8`,
    [tenantId]
  ).catch(() => ({ rows: [] as AnomalyRow[] }))

  if (rows.length === 0) {
    return {
      markdown: '### 📉 场中异动归因\n近 2 小时无新增异常事件。',
      summary: '近 2 小时无新增异动',
      shouldPush: false,
      detail: { anomalies: 0 },
    }
  }

  const critical = rows.filter((row) => row.severity === 'critical').length
  const lines: string[] = ['### 📉 场中异动归因']
  lines.push(`近 2 小时新增 **${rows.length}** 条异动，其中严重 **${critical}** 条。`)
  lines.push('')
  for (const row of rows) {
    lines.push(`- **[${row.severity}] ${row.title}**：${row.description || '无描述'}`)
  }
  lines.push('')
  lines.push('#### 🔍 建议排查顺序')
  lines.push('1. 先看直播间推流与在线人数是否骤降（掉流 / 限流）')
  lines.push('2. 再看投放计划消耗与出价是否异常（断量 / 成本飙升）')
  lines.push('3. 最后核对商品库存与优惠券状态（售罄 / 价格错误）')

  return {
    markdown: lines.join('\n'),
    summary: `近 2 小时 ${rows.length} 条异动（严重 ${critical} 条）`,
    shouldPush: true,
    detail: {
      anomalies: rows.length,
      critical,
      alertIds: rows.map((row) => row.id),
      items: rows.map((row) => ({ severity: row.severity, title: row.title })),
    },
  }
}

/**
 * M5 推送水位：成功推送到 Webhook 后落 pushed_at，
 * 下一轮 Hands 轮询不再重复推送同一批告警。
 */
export async function markAlertsPushed(db: DbExecutor, alertIds: number[]): Promise<void> {
  if (alertIds.length === 0) return
  await db.query(
    `UPDATE public.alert_events
        SET pushed_at = now()
      WHERE id = ANY($1::bigint[])
        AND pushed_at IS NULL`,
    [alertIds]
  )
}

// ---------------------------------------------------------------------------
// Hand 3：合规新规提炼草案
// ---------------------------------------------------------------------------

interface ComplianceRow {
  platform_code: string
  category: string
  title: string
  published_at: string | null
  source_url: string
}

async function buildComplianceDigest(db: DbExecutor): Promise<{
  markdown: string
  summary: string
  shouldPush: boolean
  detail: Record<string, unknown>
}> {
  const { rows } = await db.query<ComplianceRow>(
    `SELECT platform_code, category, title, published_at::text AS published_at, source_url
       FROM public.compliance_rule_snapshot
      WHERE fetched_at >= now() - interval '24 hours'
      ORDER BY fetched_at DESC
      LIMIT 12`
  ).catch(() => ({ rows: [] as ComplianceRow[] }))

  if (rows.length === 0) {
    return {
      markdown: '### 🛡️ 合规新规提炼\n近 24 小时无新增规则。',
      summary: '近 24 小时无新增合规规则',
      shouldPush: false,
      detail: { rules: 0 },
    }
  }

  const byCategory = new Map<string, ComplianceRow[]>()
  for (const row of rows) {
    const key = `${row.platform_code} / ${row.category || '通用规则'}`
    const list = byCategory.get(key) || []
    list.push(row)
    byCategory.set(key, list)
  }

  const lines: string[] = ['### 🛡️ 合规新规提炼草案']
  lines.push(`近 24 小时新增 **${rows.length}** 条平台规则，按类目归纳如下：`)
  lines.push('')
  for (const [key, list] of byCategory) {
    lines.push(`#### ${key}（${list.length} 条）`)
    for (const item of list.slice(0, 4)) {
      lines.push(`- ${item.title}`)
    }
    lines.push('')
  }
  lines.push('> 以上为巡检草案，需在 `/compliance/inbox` 人工核对原文与原件后点击入库。')

  return {
    markdown: lines.join('\n'),
    summary: `近 24 小时 ${rows.length} 条合规新规待人工入库`,
    shouldPush: true,
    detail: { rules: rows.length, categories: Array.from(byCategory.keys()) },
  }
}

// ---------------------------------------------------------------------------
// 统一入口
// ---------------------------------------------------------------------------

export async function runHand(kind: HandKind, options: HandRunOptions = {}): Promise<HandResult> {
  const startedAt = Date.now()
  const tenantId = options.tenantId ?? 1
  const db = options.db || getPool()
  const label = HAND_LABELS[kind] || kind

  if (!env.AI_HANDS_ENABLED) {
    return {
      kind,
      label,
      title: label,
      summary: 'Hands 已通过 AI_HANDS_ENABLED=false 关闭',
      markdown: '',
      deepLink: deepLinkUrl(kind),
      pushed: false,
      shouldPush: false,
      targets: 0,
      detail: { disabled: true },
      durationMs: Date.now() - startedAt,
    }
  }

  let built: {
    markdown: string
    summary: string
    shouldPush: boolean
    detail: Record<string, unknown>
  }

  try {
    if (kind === 'pre_live_brief') built = await buildPreLiveBrief(db, tenantId)
    else if (kind === 'stream_anomaly_attribution') built = await buildAnomalyDigest(db, tenantId)
    else built = await buildComplianceDigest(db)
  } catch (err) {
    const message = (err as Error)?.message || String(err)
    await recordHandRun(db, {
      tenantId,
      kind,
      status: 'failed',
      summary: message,
      detail: { error: message },
      pushed: false,
    })
    logger.warn({ err: message, kind }, '[Hands] run failed')
    return {
      kind,
      label,
      title: label,
      summary: message,
      markdown: '',
      deepLink: deepLinkUrl(kind),
      pushed: false,
      shouldPush: false,
      targets: 0,
      detail: { error: message },
      durationMs: Date.now() - startedAt,
    }
  }

  const shouldPush = options.force ? true : built.shouldPush
  const pushEnabled = options.push !== false
  const targets = shouldPush && pushEnabled ? await resolveHandTargets(db, tenantId, kind) : []

  let pushed = false
  if (targets.length > 0 && shouldPush) {
    const text = [
      `【Leyova Hands · ${label}】`,
      built.markdown.replace(/^#+\s*/gm, ''),
      '',
      `处理入口：${deepLinkUrl(kind)}`,
    ].join('\n')
    pushed = await deliver(targets, text)
    // M5 水位落点：仅在本租户告警成功送达后标记，推送失败则下轮重试
    if (pushed && kind === 'stream_anomaly_attribution') {
      const alertIds = Array.isArray(built.detail.alertIds)
        ? (built.detail.alertIds as number[]).filter((id) => Number.isFinite(id))
        : []
      await markAlertsPushed(db, alertIds).catch(() => undefined)
    }
  }

  await recordHandRun(db, {
    tenantId,
    kind,
    status: shouldPush ? 'success' : 'skipped',
    summary: built.summary,
    detail: built.detail,
    pushed,
  })

  return {
    kind,
    label,
    title: label,
    summary: built.summary,
    markdown: built.markdown,
    deepLink: deepLinkUrl(kind),
    pushed,
    shouldPush,
    targets: targets.length,
    detail: built.detail,
    durationMs: Date.now() - startedAt,
  }
}

/** 查询最近 Hand 运行记录（供页面/巡检使用） */
export async function listHandRuns(
  db: DbExecutor,
  options: { tenantId: number; limit?: number }
): Promise<Array<Record<string, unknown>>> {
  const { rows } = await db.query(
    `SELECT id, hand_key, status, summary, detail, pushed, created_at
       FROM public.ai_hand_run
      WHERE tenant_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
    [options.tenantId, Math.min(100, Math.max(1, options.limit ?? 30))]
  )
  return rows as Array<Record<string, unknown>>
}
