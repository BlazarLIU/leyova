/**
 * compliance-scanner.ts — 平台规则巡检（暂存制）
 *
 * 红线（验收第 4 条）：
 *   自动抓取只能写入 `compliance_ingest_item`（暂存箱），
 *   正式规则库 `compliance_rule_snapshot` 仅允许人工在 /compliance/inbox 点击入库。
 *   本文件不再直接写 snapshot / change / risk_assessment。
 *
 * M3 修复：
 *   1. 删除「12 小时 last_seen 跳过」——修订版规则不再因近期已抓取而被吞掉；
 *      防重复改由「正式库 content_hash 对比（一致仅刷 last_seen）+ 暂存箱幂等 upsert」承担；
 *   2. 扫描改为三阶段：DB 短查询（阶段 A）→ 纯网络抓取/媒体下载/LLM 提炼
 *      （阶段 B，不持有任何 DB 连接）→ 单一显式事务逐条 SAVEPOINT 入库（阶段 C），
 *      避免 advisory lock 连接被长时间网络 IO 占用，也避免在事务外误用 SAVEPOINT。
 */

import type { Pool, PoolClient } from 'pg'
import { getPool } from '../../lib/db.js'
import { getAllCollectors, type RulePage } from './collector/index.js'
import { captureComplianceMedia, type ComplianceMediaAsset } from './media-capture.js'
import { extractComplianceDraft } from './compliance-extractor.js'

export function isExpiredRulePage(page: Pick<RulePage, 'title' | 'contentText' | 'expiredAt' | 'isRepealed' | 'rawMetadata'>): boolean {
  if (page.isRepealed || /已废止|已失效|停止执行|旧版归档/.test(String(page.title || ''))) {
    return true
  }
  if (page.expiredAt && page.expiredAt.getTime() <= Date.now()) {
    return true
  }
  const metaExp = page.rawMetadata?.expiredAt
  if (metaExp) {
    const d = new Date(String(metaExp))
    if (!isNaN(d.getTime()) && d.getTime() <= Date.now()) return true
  }
  const match = String(page.contentText || '').match(
    /(?:有效期至|失效(?:日期|时间)?|废止(?:日期|时间)?|截止(?:日期|至|到)?|到期(?:日期|日))\s*[：:]?\s*(20\d{2})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/
  )
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59)
    if (!isNaN(d.getTime()) && d.getTime() <= Date.now()) return true
  }
  return false
}

export interface ScanResult {
  locked: boolean
  scannedCount: number
  newCount: number
  revisedCount: number
  durationMs: number
}

export interface StagedItem {
  id: number
  changeType: 'new' | 'revised'
}

function assessSeverity(text: string, title: string): 'critical' | 'high' | 'medium' | 'low' {
  const combined = `${title} ${text}`
  if (/绝对化|第一|封号|掐断|清退|违禁词|严重违规/.test(combined)) {
    return 'critical'
  }
  if (/赔付|处罚|扣分|限制|超时|SLA|48小时/.test(combined)) {
    return 'high'
  }
  if (/售后|退款|质保|退货|账期/.test(combined)) {
    return 'medium'
  }
  return 'low'
}

export interface CategoryKeywordRow {
  name: string
  compliance_keywords: string[]
}

/** 预取启用类目的合规关键词（M3：扫描开始时读取一次，全程内存匹配，避免每条规则重复查库） */
export async function loadCategoryKeywordRows(client: PoolClient): Promise<CategoryKeywordRow[]> {
  try {
    const { rows } = await client.query<CategoryKeywordRow>(
      `SELECT name, compliance_keywords
         FROM public.dim_category
        WHERE status = 'active'
          AND cardinality(compliance_keywords) > 0`,
    )
    return rows
  } catch {
    return []
  }
}

/** 纯内存关键词匹配（不访问数据库，供阶段 B 网络抓取期间使用） */
export function matchCategoriesFromRows(
  rows: CategoryKeywordRow[],
  title: string,
  contentText: string,
): string[] {
  const haystack = `${title}\n${contentText.slice(0, 2000)}`.toLowerCase()
  const matched: string[] = []
  for (const row of rows) {
    if ((row.compliance_keywords || []).some((kw) => kw && haystack.includes(String(kw).toLowerCase()))) {
      matched.push(row.name)
    }
  }
  return Array.from(new Set(matched)).slice(0, 8)
}

/**
 * 将一条抓取结果写入暂存箱（幂等）。
 * 只写 compliance_ingest_item，status 固定 pending_review，等待人工确认。
 */
export async function stageComplianceIngestItem(
  client: PoolClient,
  tenantId: number,
  page: RulePage,
  changeType: 'new' | 'revised',
  mediaAssets: ComplianceMediaAsset[] = [],
  extraCategories: string[] = [],
): Promise<StagedItem> {
  const severity = assessSeverity(page.contentText, page.title)
  const isNew = changeType === 'new'
  const aiSummary = isNew
    ? `监测到平台发布全新合规规则《${page.title}》`
    : `平台对既有规则《${page.title}》进行了修订，文本指纹发生变更`
  const aiChanges = isNew
    ? '首次发现该规则，尚无历史版本可对比。'
    : '规则正文指纹与正式库最近版本不一致，请人工核对差异后再入库。'
  const aiActions = isNew
    ? ['研读新规全文', '排查违禁词库与履约流程', '在运营方案生成前引入红线校验']
    : ['对比新旧版本差异', '更新主播提词卡与合规审查清单']
  const categories = Array.from(
    new Set([page.category || '通用规则', ...extraCategories].filter(Boolean)),
  )
  const expiredAt =
    page.expiredAt ||
    (page.rawMetadata?.expiredAt ? new Date(String(page.rawMetadata.expiredAt)) : null)

  const { rows } = await client.query(
    `INSERT INTO public.compliance_ingest_item
       (tenant_id, platform_code, external_id, title, source_url, published_at, effective_at,
        expired_at, raw_content, content_hash, status, media_assets,
        ai_summary, ai_changes, ai_categories, ai_risk_level, ai_actions, ai_effective_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$16,$8,$9,'pending_review',$15::jsonb,
             $10,$11,$12,$13,$14,$7)
     ON CONFLICT (tenant_id, platform_code, external_id) DO UPDATE SET
       title = EXCLUDED.title,
       source_url = EXCLUDED.source_url,
       published_at = EXCLUDED.published_at,
       effective_at = EXCLUDED.effective_at,
       expired_at = EXCLUDED.expired_at,
       raw_content = EXCLUDED.raw_content,
       content_hash = EXCLUDED.content_hash,
       ai_summary = EXCLUDED.ai_summary,
       ai_changes = EXCLUDED.ai_changes,
       ai_categories = EXCLUDED.ai_categories,
       ai_risk_level = EXCLUDED.ai_risk_level,
       ai_actions = EXCLUDED.ai_actions,
       ai_effective_at = EXCLUDED.ai_effective_at,
       media_assets = CASE
         WHEN jsonb_array_length(EXCLUDED.media_assets) > 0 THEN EXCLUDED.media_assets
         ELSE public.compliance_ingest_item.media_assets
       END,
       status = 'pending_review',
       fetched_at = now(),
       last_seen_at = now(),
       updated_at = now()
     RETURNING id`,
    [
      tenantId,
      page.platformCode,
      page.externalId,
      page.title.slice(0, 300),
      page.sourceUrl.slice(0, 500),
      page.publishedAt || null,
      page.effectiveAt || null,
      page.contentText,
      page.contentHash,
      aiSummary.slice(0, 4000),
      aiChanges.slice(0, 4000),
      categories.slice(0, 12),
      severity,
      aiActions,
      JSON.stringify(mediaAssets),
      expiredAt && !isNaN(expiredAt.getTime()) ? expiredAt : null,
    ],
  )

  return { id: Number(rows[0].id), changeType }
}

async function startScanRun(client: PoolClient, tenantId: number, platformCode: string): Promise<number | null> {
  try {
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO public.compliance_scan_run (tenant_id, platform_code, status)
       VALUES ($1, $2, 'running')
       RETURNING id`,
      [tenantId, platformCode],
    )
    return Number(rows[0]?.id) || null
  } catch {
    return null
  }
}

async function finishScanRun(
  client: PoolClient,
  runId: number | null,
  patch: {
    status: 'success' | 'failed'
    fetched: number
    created: number
    changed: number
    skipped: number
    error?: string
  },
): Promise<void> {
  if (!runId) return
  await client
    .query(
      `UPDATE public.compliance_scan_run
          SET status = $2, fetched_count = $3, new_count = $4, changed_count = $5,
              skipped_expired = $6, error = $7, finished_at = now()
        WHERE id = $1`,
      [runId, patch.status, patch.fetched, patch.created, patch.changed, patch.skipped, (patch.error || '').slice(0, 2000)],
    )
    .catch(() => undefined)
}

/** 阶段 B 产物：待入库的完整草案（入库动作推迟到阶段 C 的显式事务） */
interface PreparedStaging {
  page: RulePage
  changeType: 'new' | 'revised'
  mediaAssets: ComplianceMediaAsset[]
  categories: string[]
  llmDraft: Awaited<ReturnType<typeof extractComplianceDraft>>
}

/**
 * 运行全平台合规巡检扫描（M3 三阶段版）。
 * 只负责「发现并暂存」，不产生任何正式规则、变更流或风险评级。
 *
 * 阶段 A：在 advisory lock 专用连接上做短查询（启用平台 / 类目关键词 / 正式库指纹批量预取）；
 * 阶段 B：不持有任何 DB 连接，完成 discover / fetch / 媒体下载 / LLM 提炼；
 * 阶段 C：另取连接开显式事务，逐条 SAVEPOINT 入库，单条失败只回滚该条。
 */
export async function runComplianceScan(pool: Pool, tenantId = 1): Promise<ScanResult> {
  const startTime = Date.now()

  // advisory lock 必须在同一连接上加锁与解锁：本连接全程只做短查询，绝不承载网络 IO
  const lockClient = await pool.connect()
  let acquired = false

  try {
    const lockRes = await lockClient.query<{ acquired: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('compliance_scan')) AS acquired`,
    )
    acquired = Boolean(lockRes.rows[0]?.acquired)
  } catch {
    acquired = false
  }
  if (!acquired) {
    lockClient.release()
    return { locked: false, scannedCount: 0, newCount: 0, revisedCount: 0, durationMs: Date.now() - startTime }
  }

  let scannedCount = 0
  let newCount = 0
  let revisedCount = 0

  try {
    // ── 阶段 A：启用平台 + 类目关键词预取 ──
    const pfRes = await lockClient.query(
      `SELECT platform_code FROM public.system_platform_configs WHERE is_enabled = true`,
    )
    const enabledPlatforms = new Set<string>(pfRes.rows.map((r: { platform_code: string }) => r.platform_code))
    const categoryRows = await loadCategoryKeywordRows(lockClient)

    for (const collector of getAllCollectors()) {
      if (!enabledPlatforms.has(collector.platformCode)) continue

      let runId: number | null = null
      let platformFetched = 0
      let platformNew = 0
      let platformChanged = 0
      let platformSkipped = 0

      try {
        runId = await startScanRun(lockClient, tenantId, collector.platformCode)

        // ── 阶段 B1：网络抓取（不占用任何 DB 连接/事务） ──
        const discoveries = await collector.discover()
        platformFetched = discoveries.length
        const validPages: RulePage[] = []
        for (const item of discoveries) {
          scannedCount++
          const page = await collector.fetch(item.url, item.externalId)
          if (!page || !enabledPlatforms.has(page.platformCode)) continue

          // 只巡检最新有效规则：已废止或已过期的规则直接跳过，不重复入待审
          if (isExpiredRulePage(page)) {
            platformSkipped++
            continue
          }
          validPages.push(page)
        }

        // ── 阶段 A2：按平台批量预取正式库最新指纹（避免逐条查询） ──
        const platformGroups = new Map<string, RulePage[]>()
        for (const page of validPages) {
          const group = platformGroups.get(page.platformCode)
          if (group) group.push(page)
          else platformGroups.set(page.platformCode, [page])
        }

        const prepared: PreparedStaging[] = []
        // 与正式库一致的外部 ID：仅刷新暂存箱 last_seen，不产生待审项
        const seenByPlatform = new Map<string, string[]>()

        for (const [pagePlatform, groupPages] of platformGroups) {
          const extIds = groupPages.map((p) => p.externalId)
          let officialHashes = new Map<string, string>()
          let stagedHashes = new Map<string, string>()
          try {
            const hashRes = await lockClient.query<{ external_id: string; content_hash: string }>(
              `SELECT external_id, content_hash
                 FROM (
                   SELECT external_id, content_hash,
                          ROW_NUMBER() OVER (PARTITION BY external_id ORDER BY fetched_at DESC) AS rn
                     FROM public.compliance_rule_snapshot
                    WHERE tenant_id = $1 AND platform_code = $2 AND external_id = ANY($3)
                 ) ranked
                WHERE rn = 1`,
              [tenantId, pagePlatform, extIds],
            )
            officialHashes = new Map(hashRes.rows.map((r) => [r.external_id, r.content_hash]))

            const stagedRes = await lockClient.query<{ external_id: string; content_hash: string }>(
              `SELECT external_id, content_hash
                 FROM public.compliance_ingest_item
                WHERE tenant_id = $1 AND platform_code = $2 AND external_id = ANY($3)`,
              [tenantId, pagePlatform, extIds],
            )
            stagedHashes = new Map(stagedRes.rows.map((r) => [r.external_id, r.content_hash]))
          } catch {
            // 预取失败时按全新规则处理，由暂存箱 upsert 保证幂等
          }

          for (const page of groupPages) {
            const officialHash = officialHashes.get(page.externalId)
            const stagedHash = stagedHashes.get(page.externalId)

            if (
              (officialHash !== undefined && officialHash === page.contentHash) ||
              (stagedHash !== undefined && stagedHash === page.contentHash)
            ) {
              const seen = seenByPlatform.get(pagePlatform)
              if (seen) seen.push(page.externalId)
              else seenByPlatform.set(pagePlatform, [page.externalId])
              platformSkipped++
              continue
            }

            const changeType: 'new' | 'revised' = officialHash !== undefined ? 'revised' : 'new'

            // ── 阶段 B2：媒体原件下载 + LLM 提炼（纯网络/本地 IO，不持 DB 连接） ──
            // 原件直存：只保存图片/视频原文件，不做 OCR/ASR
            const mediaAssets = await captureComplianceMedia(tenantId, page, 6).catch(() => [])
            const matchedCats = matchCategoriesFromRows(categoryRows, page.title, page.contentText)
            const llmDraft = await extractComplianceDraft(pool, {
              tenantId,
              title: page.title,
              platformCode: page.platformCode,
              rawContent: page.contentText,
              mediaAssets,
            }).catch(() => null)

            prepared.push({ page, changeType, mediaAssets, categories: matchedCats, llmDraft })
          }
        }

        // ── 阶段 C：单一显式事务入库，逐条 SAVEPOINT 隔离失败 ──
        if (prepared.length > 0 || seenByPlatform.size > 0) {
          const writeClient = await pool.connect()
          try {
            await writeClient.query('BEGIN')

            // 与正式库一致的规则：批量刷新暂存箱 last_seen（无对应暂存行时 UPDATE 自然落空）
            for (const [pagePlatform, extIds] of seenByPlatform) {
              await writeClient.query(
                `UPDATE public.compliance_ingest_item
                    SET last_seen_at = now(), updated_at = now()
                  WHERE tenant_id = $1 AND platform_code = $2 AND external_id = ANY($3)`,
                [tenantId, pagePlatform, extIds],
              )
            }

            for (const prep of prepared) {
              await writeClient.query('SAVEPOINT ingest_item_sp')
              try {
                const staged = await stageComplianceIngestItem(
                  writeClient,
                  tenantId,
                  prep.page,
                  prep.changeType,
                  prep.mediaAssets,
                  prep.categories,
                )
                if (prep.llmDraft) {
                  await writeClient.query(
                    `UPDATE public.compliance_ingest_item
                        SET ai_summary = $2,
                            ai_changes = $3,
                            ai_categories = $4,
                            ai_risk_level = $5,
                            ai_actions = $6,
                            ai_effective_at = COALESCE($7::timestamptz, ai_effective_at),
                            ai_expires_at = COALESCE($8::timestamptz, ai_expires_at),
                            updated_at = now()
                      WHERE id = $1`,
                    [
                      staged.id,
                      prep.llmDraft.summary,
                      prep.llmDraft.changes,
                      prep.llmDraft.categories,
                      prep.llmDraft.riskLevel,
                      prep.llmDraft.actions,
                      prep.llmDraft.effectiveAt,
                      prep.llmDraft.expiresAt,
                    ]
                  )
                }
                if (prep.changeType === 'new') {
                  newCount++
                  platformNew++
                } else {
                  revisedCount++
                  platformChanged++
                }
                await writeClient.query('RELEASE SAVEPOINT ingest_item_sp')
              } catch (itemErr) {
                await writeClient.query('ROLLBACK TO SAVEPOINT ingest_item_sp')
                console.error(
                  `[ComplianceScanner] Error staging rule ${prep.page.platformCode}/${prep.page.externalId}:`,
                  itemErr,
                )
              }
            }

            await writeClient.query('COMMIT')
          } catch (txErr) {
            await writeClient.query('ROLLBACK').catch(() => undefined)
            throw txErr
          } finally {
            writeClient.release()
          }
        }

        await finishScanRun(lockClient, runId, {
          status: 'success',
          fetched: platformFetched,
          created: platformNew,
          changed: platformChanged,
          skipped: platformSkipped,
        })
      } catch (err) {
        await finishScanRun(lockClient, runId, {
          status: 'failed',
          fetched: platformFetched,
          created: platformNew,
          changed: platformChanged,
          skipped: platformSkipped,
          error: err instanceof Error ? err.message : String(err),
        })
        console.error(`[ComplianceScanner] Collector error for ${collector.platformCode}:`, err)
      }
    }
  } finally {
    try {
      await lockClient.query(`SELECT pg_advisory_unlock(hashtext('compliance_scan'))`)
    } catch {
      // 避免锁释放因事务状态问题产生次生报错
    }
    lockClient.release()
  }

  return {
    locked: true,
    scannedCount,
    newCount,
    revisedCount,
    durationMs: Date.now() - startTime,
  }
}

/**
 * 供路由层调用的入口（M3）：内部获取默认连接池。
 * 路由层禁止直接 getPool()（guardrails RLS-BYPASS），池的获取统一在模块/cron 层完成；
 * tenantId 来自 requireAuth 解出的登录用户，SQL 全部显式带租户条件。
 */
export async function runComplianceScanForTenant(tenantId: number): Promise<ScanResult> {
  return runComplianceScan(getPool(), tenantId)
}
