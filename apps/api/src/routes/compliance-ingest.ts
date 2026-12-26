/**
 * routes/compliance-ingest.ts — 合规巡检暂存 → 人工核对 → 点击入库
 *
 * 硬约束：
 *   1. 媒体只接收原件 URL/路径与元信息，拒绝 data URL / base64 / OCR/ASR 转写字段；
 *   2. AI 只产出结构化草案；正式规则必须经人工 approve 才写入 compliance_rule_snapshot；
 *   3. 审核日志保留原始快照，满足第 117 号令 3 年留痕。
 */

import crypto from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { mediaDir } from '../media/ffmpeg.js'
import { tenantIdOf } from '../lib/tenant-context.js'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { requireAuth, requireRole, type RoleCode, type AuthUser } from '../lib/guard.js'
import { uploadToKnowledgeBaseStrict, type UploadResult } from '../lib/kb-client.js'
import { extractComplianceDraft } from '../modules/compliance/compliance-extractor.js'
import { resolveEffectiveRuleCategories } from '../modules/compliance/category-scope.js'
import { shanghaiDateOf } from '../services/ops-jobs.js'

const REVIEW_ROLES: RoleCode[] = ['super_admin', 'ops_director']

interface MediaAsset {
  url: string
  mimeType: string
  width?: number
  height?: number
  durationSeconds?: number
  sha256?: string
  sizeBytes?: number
}

const ALLOWED_MEDIA_MIME = /^(image\/(png|jpe?g|webp|gif)|video\/(mp4|quicktime|webm))$/

function optionalFiniteNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined
  const num = Number(value)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

/** 媒体资产只保留原件引用与元信息；data URL / base64 一律拒绝 */
function normalizeMediaAssets(input: unknown): MediaAsset[] {
  if (!Array.isArray(input)) return []
  const out: MediaAsset[] = []
  for (const raw of input.slice(0, 20)) {
    const item = raw as Record<string, unknown>
    const url = String(item?.url || item?.path || '').trim()
    const mimeType = String(item?.mimeType || '').slice(0, 100)
    if (!url || url.startsWith('data:') || url.includes('..')) continue
    if (!/^(https?:\/\/|\/uploads\/|\/media\/|\/api\/v1\/media\/files\/)/i.test(url)) continue
    if (mimeType && !ALLOWED_MEDIA_MIME.test(mimeType)) continue
    out.push({
      url,
      mimeType: mimeType || 'application/octet-stream',
      width: optionalFiniteNumber(item?.width),
      height: optionalFiniteNumber(item?.height),
      durationSeconds: optionalFiniteNumber(item?.durationSeconds),
      sha256: item?.sha256 ? String(item.sha256).slice(0, 64) : undefined,
      sizeBytes: optionalFiniteNumber(item?.sizeBytes),
    })
  }
  return out
}

function actor(user: AuthUser): number | null {
  return user.id ?? null
}

function canReview(user: AuthUser): boolean {
  return REVIEW_ROLES.includes(String(user.role) as RoleCode)
}

export async function complianceIngestRoutes(app: FastifyInstance) {
  // ── 待审队列 ──────────────────────────────────────────────
  app.get(
    '/api/v1/compliance/inbox',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const query = request.query as { status?: string; platformCode?: string; pageSize?: string }
      const status = ['fetched', 'extracting', 'pending_review', 'approved', 'rejected', 'expired'].includes(
        String(query.status)
      )
        ? String(query.status)
        : 'pending_review'
      const pageSize = Math.min(100, Math.max(1, Number(query.pageSize || 30)))

      try {
        const items = await withRlsContext(request, async (client) => {
          const params: unknown[] = [tenantIdOf(user), status]
          let platformClause = ''
          if (query.platformCode) {
            params.push(query.platformCode)
            platformClause = `AND platform_code = $${params.length}`
          }
          params.push(pageSize)
          const limitIdx = params.length
          const { rows } = await client.query(
            `SELECT id, platform_code, external_id, title, source_url, published_at, effective_at,
                    expired_at, status, media_assets, ai_summary, ai_changes, ai_categories,
                    ai_risk_level, ai_actions, ai_effective_at, ai_expires_at,
                    fetched_at, last_seen_at, reviewed_by, reviewed_at, review_note,
                    left(raw_content, 4000) AS raw_content
               FROM public.compliance_ingest_item
              WHERE tenant_id = $1 AND status = $2 ${platformClause}
              ORDER BY fetched_at DESC
              LIMIT $${limitIdx}`,
            params
          )
          return rows
        })
        return sendOk(reply, { items, total: items.length, status })
      } catch (err) {
        request.log.warn({ err }, 'compliance inbox list failed')
        return sendError(reply, 500, '查询合规待审队列失败')
      }
    }
  )

  app.get(
    '/api/v1/compliance/inbox/:id',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const { id } = request.params as { id: string }
      try {
        const item = await withRlsContext(request, async (client) => {
          const { rows } = await client.query(
            `SELECT *, left(raw_content, 20000) AS raw_content
               FROM public.compliance_ingest_item
              WHERE id = $1 AND tenant_id = $2`,
            [Number(id), tenantIdOf(user)]
          )
          const logs = await client.query(
            `SELECT action, actor_id, note, created_at
               FROM public.compliance_review_log
              WHERE ingest_item_id = $1 AND tenant_id = $2
              ORDER BY created_at DESC LIMIT 20`,
            [Number(id), tenantIdOf(user)]
          )
          return { item: rows[0] || null, logs: logs.rows }
        })
        if (!item.item) return sendError(reply, 404, '待审条目不存在')
        return sendOk(reply, item)
      } catch (err) {
        request.log.warn({ err }, 'compliance inbox detail failed')
        return sendError(reply, 500, '查询待审详情失败')
      }
    }
  )

  // ── 人工上传原件（图片/视频直存受控存储，仅提交引用）──────────
  app.post(
    '/api/v1/compliance/inbox',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const body = (request.body || {}) as {
        platformCode?: string
        externalId?: string
        title?: string
        sourceUrl?: string
        rawContent?: string
        publishedAt?: string
        effectiveAt?: string
        expiredAt?: string
        mediaAssets?: unknown
        aiSummary?: string
        aiChanges?: string
        aiCategories?: string[]
        aiRiskLevel?: string
        aiActions?: string[]
        aiEffectiveAt?: string
        aiExpiresAt?: string
      }
      const title = String(body.title || '').trim()
      const platformCode = String(body.platformCode || '').trim()
      if (!title || !platformCode) return sendError(reply, 400, '平台与规则标题不能为空')

      const mediaAssets = normalizeMediaAssets(body.mediaAssets)
      const rawContent = String(body.rawContent || '')
      const contentHash = crypto.createHash('sha256').update(rawContent || `${title}:${platformCode}`).digest('hex')
      const externalId = String(body.externalId || `MANUAL-${Date.now()}`).slice(0, 120)

      try {
        const item = await withRlsContext(request, async (client) => {
          const { rows } = await client.query(
            `INSERT INTO public.compliance_ingest_item
               (tenant_id, platform_code, external_id, title, source_url, published_at, effective_at,
                expired_at, raw_content, content_hash, status, media_assets,
                ai_summary, ai_changes, ai_categories, ai_risk_level, ai_actions,
                ai_effective_at, ai_expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending_review',$11::jsonb,$12,$13,$14,$15,$16,$17,$18)
             ON CONFLICT (tenant_id, platform_code, external_id) DO UPDATE SET
               title = EXCLUDED.title,
               source_url = EXCLUDED.source_url,
               raw_content = EXCLUDED.raw_content,
               content_hash = EXCLUDED.content_hash,
               media_assets = EXCLUDED.media_assets,
               ai_summary = EXCLUDED.ai_summary,
               ai_changes = EXCLUDED.ai_changes,
               ai_categories = EXCLUDED.ai_categories,
               ai_risk_level = EXCLUDED.ai_risk_level,
               ai_actions = EXCLUDED.ai_actions,
               ai_effective_at = EXCLUDED.ai_effective_at,
               ai_expires_at = EXCLUDED.ai_expires_at,
               status = 'pending_review',
               last_seen_at = now(),
               updated_at = now()
             RETURNING *`,
            [
              tenantIdOf(user),
              platformCode,
              externalId,
              title.slice(0, 300),
              String(body.sourceUrl || 'manual-upload').slice(0, 500),
              body.publishedAt || null,
              body.effectiveAt || null,
              body.expiredAt || null,
              rawContent,
              contentHash,
              JSON.stringify(mediaAssets),
              String(body.aiSummary || '').slice(0, 4000),
              String(body.aiChanges || '').slice(0, 4000),
              Array.isArray(body.aiCategories) ? body.aiCategories.slice(0, 12).map(String) : [],
              String(body.aiRiskLevel || 'medium'),
              Array.isArray(body.aiActions) ? body.aiActions.slice(0, 12).map(String) : [],
              body.aiEffectiveAt || null,
              body.aiExpiresAt || null,
            ]
          )
          return rows[0]
        })
        return sendOk(reply, item, 'created')
      } catch (err) {
        request.log.warn({ err }, 'compliance ingest create failed')
        return sendError(reply, 500, '创建待审条目失败')
      }
    }
  )

  // ── 人工确认入库 ───────────────────────────────────────────
  app.post(
    '/api/v1/compliance/inbox/:id/approve',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const { id } = request.params as { id: string }
      const body = (request.body || {}) as {
        riskLevel?: string
        categories?: string[]
        summary?: string
        changes?: string
        actions?: string[]
        effectiveAt?: string
        expiresAt?: string
        note?: string
      }
      const tenantId = tenantIdOf(user)

      try {
        // withRlsContext 已开启事务，这里直接复用，禁止再 BEGIN（避免嵌套事务）
        const result = await withRlsContext(request, async (client) => {
          {
            const { rows } = await client.query(
              `SELECT * FROM public.compliance_ingest_item
                WHERE id = $1 AND tenant_id = $2
                FOR UPDATE`,
              [Number(id), tenantId]
            )
            const item = rows[0]
            if (!item) throw new Error('NOT_FOUND')
            if (item.status !== 'pending_review') throw new Error('INVALID_STATUS')

            const categories = Array.isArray(body.categories) && body.categories.length > 0
              ? body.categories.slice(0, 12).map(String)
              : item.ai_categories || []
            const riskLevel = String(body.riskLevel || item.ai_risk_level || 'medium')
            const summary = String(body.summary ?? item.ai_summary ?? '')
            const actions = Array.isArray(body.actions) ? body.actions.slice(0, 12).map(String) : item.ai_actions || []
            const effectiveAt = body.effectiveAt || item.ai_effective_at || item.effective_at || null
            const expiresAt = body.expiresAt || item.ai_expires_at || item.expired_at || null

            const prior = await client.query(
              `SELECT 1 FROM public.compliance_rule_snapshot
                WHERE tenant_id = $1 AND platform_code = $2 AND external_id = $3
                LIMIT 1`,
              [tenantId, item.platform_code, item.external_id]
            )
            const changeType: 'new' | 'revised' = prior.rows.length > 0 ? 'revised' : 'new'

            const inserted = await client.query<{ id: number }>(
              `INSERT INTO public.compliance_rule_snapshot
                 (platform_code, external_id, title, category, source_url, published_at, effective_at,
                  fetch_method, content_text, content_hash, raw_metadata,
                  tenant_id, expired_at, risk_level, ai_summary, media_assets,
                  ingest_item_id, approved_by, approved_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'manual',$8,$9,$10::jsonb,$11,$12,$13,$14,$15::jsonb,$16,$17,now())
               RETURNING id`,
              [
                item.platform_code,
                item.external_id,
                item.title,
                categories[0] || '通用规则',
                item.source_url || 'manual-upload',
                item.published_at,
                effectiveAt,
                item.raw_content,
                item.content_hash,
                JSON.stringify({
                  ingestItemId: item.id,
                  aiSummary: summary,
                  aiChanges: body.changes || item.ai_changes || '',
                  aiCategories: categories,
                  aiActions: actions,
                  mediaAssets: item.media_assets || [],
                  reviewNote: body.note || '',
                }),
                tenantId,
                expiresAt,
                riskLevel,
                summary,
                JSON.stringify(item.media_assets || []),
                item.id,
                actor(user),
              ]
            )
            const ruleId = inserted.rows[0].id

            for (const category of categories) {
              await client.query(
                `INSERT INTO public.compliance_rule_category_rel (tenant_id, rule_id, category_code)
                 VALUES ($1, $2, $3)
                 ON CONFLICT (rule_id, category_code) DO NOTHING`,
                [tenantId, ruleId, category]
              )
            }

            // 人工确认入库后，才生成正式变更流与风险评级（RuleRadar 数据源）
            const severity = ['critical', 'high', 'medium', 'low'].includes(riskLevel)
              ? riskLevel
              : 'medium'
            const change = await client.query<{ id: number }>(
              `INSERT INTO public.compliance_rule_change
                 (tenant_id, snapshot_id, platform_code, external_id, change_type, diff_summary, severity, is_read)
               VALUES ($1,$2,$3,$4,$5,$6,$7,false)
               RETURNING id`,
              [
                tenantId,
                ruleId,
                item.platform_code,
                item.external_id,
                changeType,
                changeType === 'new'
                  ? `人工确认新规入库《${item.title}》`
                  : `人工确认规则修订入库《${item.title}》`,
                severity,
              ]
            )
            await client.query(
              `INSERT INTO public.compliance_risk_assessment
                 (tenant_id, change_id, risk_summary, operational_impact, recommended_actions, evidence_refs)
               VALUES ($1,$2,$3,$4,$5,$6::jsonb)`,
              [
                tenantId,
                change.rows[0].id,
                summary || `${item.title}（人工确认入库）`,
                `本规则涉及 ${categories[0] || '通用规则'}，可能影响 ${item.platform_code} 店铺的直播话术与履约流程。`,
                actions,
                JSON.stringify([{ source: item.external_id, url: item.source_url }]),
              ]
            )

            await client.query(
              `UPDATE public.compliance_ingest_item
                  SET status = 'approved', reviewed_by = $2, reviewed_at = now(),
                      review_note = $3, updated_at = now()
                WHERE id = $1`,
              [item.id, actor(user), String(body.note || '')]
            )
            await client.query(
              `INSERT INTO public.compliance_review_log
                 (tenant_id, ingest_item_id, action, actor_id, note, snapshot)
               VALUES ($1,$2,'approve',$3,$4,$5::jsonb)`,
              [
                tenantId,
                item.id,
                actor(user),
                String(body.note || ''),
                JSON.stringify({ ruleId, riskLevel, categories, summary }),
              ]
            )

            return {
              ruleId,
              itemId: item.id,
              pushMeta: {
                title: String(item.title || `#${ruleId}`),
                platformCode: String(item.platform_code || ''),
                riskLevel,
                categories,
                summary,
              },
            }
          }
        })
        // 正式入库后推送至 WeKnora 等外部知识库，真实结果随响应返回（P2-I8：禁止 fire-and-forget 假成功）
        let kbPush: UploadResult | null = null
        if (process.env.NODE_ENV !== 'test' && result.pushMeta) {
          const { title, platformCode, riskLevel, categories, summary } = result.pushMeta
          try {
            kbPush = await uploadToKnowledgeBaseStrict(
              `合规规则：${title}`,
              `# ${title}\n\n- 平台：${platformCode}\n- 风险等级：${riskLevel}\n- 分类：${categories.join('、') || '-'}\n- 摘要：${summary}\n`,
              { tenantId, sourceType: 'compliance_rule', ruleId: result.ruleId },
            )
          } catch (kbErr) {
            kbPush = { ok: false, notConfigured: false, documentId: null, error: kbErr instanceof Error ? kbErr.message : String(kbErr) }
          }
        }
        return sendOk(reply, { ruleId: result.ruleId, itemId: result.itemId, kbPush })
      } catch (err) {
        const message = (err as Error)?.message
        if (message === 'NOT_FOUND') return sendError(reply, 404, '待审条目不存在')
        if (message === 'INVALID_STATUS') return sendError(reply, 409, '该条目已审核，不能重复入库')
        request.log.warn({ err }, 'compliance approve failed')
        return sendError(reply, 500, '确认入库失败')
      }
    }
  )

  app.post(
    '/api/v1/compliance/inbox/:id/reject',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const { id } = request.params as { id: string }
      const body = (request.body || {}) as { note?: string }
      try {
        const done = await withRlsContext(request, async (client) => {
          const { rows } = await client.query(
            `UPDATE public.compliance_ingest_item
                SET status = 'rejected', reviewed_by = $3, reviewed_at = now(),
                    review_note = $4, updated_at = now()
              WHERE id = $1 AND tenant_id = $2 AND status = 'pending_review'
              RETURNING id`,
            [Number(id), tenantIdOf(user), actor(user), String(body.note || '')]
          )
          if (rows[0]) {
            await client.query(
              `INSERT INTO public.compliance_review_log
                 (tenant_id, ingest_item_id, action, actor_id, note, snapshot)
               VALUES ($1,$2,'reject',$3,$4,'{}'::jsonb)`,
              [tenantIdOf(user), rows[0].id, actor(user), String(body.note || '')]
            )
          }
          return Boolean(rows[0])
        })
        if (!done) return sendError(reply, 409, '条目不存在或已审核')
        return sendOk(reply, { rejected: true })
      } catch (err) {
        request.log.warn({ err }, 'compliance reject failed')
        return sendError(reply, 500, '驳回失败')
      }
    }
  )

  // ── 单一多模态大模型重新提炼待审草案（只写暂存箱，不写正式库）────────
  app.post(
    '/api/v1/compliance/inbox/:id/extract',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      const { id } = request.params as { id: string }
      const itemId = Number(id)
      if (!Number.isInteger(itemId) || itemId <= 0) return sendError(reply, 400, '条目 ID 不合法')
      const tenantId = tenantIdOf(user)

      try {
        const result = await withRlsContext(request, async (client) => {
          const { rows } = await client.query(
            `SELECT * FROM public.compliance_ingest_item
              WHERE id = $1 AND tenant_id = $2
              FOR UPDATE`,
            [itemId, tenantId]
          )
          const item = rows[0]
          if (!item) return { notFound: true as const }
          if (item.status !== 'pending_review') return { invalidStatus: true as const }

          const draft = await extractComplianceDraft(client, {
            tenantId,
            title: String(item.title || ''),
            platformCode: String(item.platform_code || ''),
            rawContent: String(item.raw_content || ''),
            mediaAssets: Array.isArray(item.media_assets) ? item.media_assets : [],
            // P2-D6 范围外批次：生效/失效日期按上海时区取日历日，避免北京 0-8 点条款日期前移一天
            effectiveAt: item.effective_at ? shanghaiDateOf(new Date(item.effective_at)) : null,
            expiredAt: item.expired_at ? shanghaiDateOf(new Date(item.expired_at)) : null,
          })

          if (!draft) {
            return {
              item,
              usedLlm: false,
              usedMultimodal: false,
            }
          }

          const updated = await client.query(
            `UPDATE public.compliance_ingest_item
                SET ai_summary = $2,
                    ai_changes = $3,
                    ai_categories = $4,
                    ai_risk_level = $5,
                    ai_actions = $6,
                    ai_effective_at = COALESCE($7::timestamptz, ai_effective_at),
                    ai_expires_at = COALESCE($8::timestamptz, ai_expires_at),
                    updated_at = now()
              WHERE id = $1
              RETURNING *`,
            [
              itemId,
              draft.summary,
              draft.changes,
              draft.categories,
              draft.riskLevel,
              draft.actions,
              draft.effectiveAt,
              draft.expiresAt,
            ]
          )

          await client.query(
            `INSERT INTO public.compliance_review_log
               (tenant_id, ingest_item_id, action, actor_id, note, snapshot)
             VALUES ($1,$2,'extract',$3,$4,$5::jsonb)`,
            [
              tenantId,
              itemId,
              actor(user),
              draft.usedMultimodal ? '多模态大模型提炼草案' : '大模型提炼草案',
              JSON.stringify(draft),
            ]
          )

          return {
            item: updated.rows[0],
            usedLlm: draft.usedLlm,
            usedMultimodal: draft.usedMultimodal,
          }
        })

        if ('notFound' in result) return sendError(reply, 404, '待审条目不存在')
        if ('invalidStatus' in result) return sendError(reply, 409, '仅待审核条目可重新提炼')
        return sendOk(reply, result)
      } catch (err) {
        request.log.warn({ err }, 'compliance extract failed')
        return sendError(reply, 500, 'AI 提炼草案失败')
      }
    }
  )

  // ── 分角色视角 + 首页风控提醒 ───────────────────────────────
  const remindersHandler = async (request: any, reply: any) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    const tenantId = tenantIdOf(user)

    try {
      const data = await withRlsContext(request, async (client) => {
        const categories = await resolveEffectiveRuleCategories(client, tenantId, user.id, String(user.role))
        const stats = await client.query<{
          new_rules: string
          high_risk: string
          effective_week: string
        }>(
          `SELECT
             COUNT(*) FILTER (WHERE fetched_at >= now() - interval '7 days')::text AS new_rules,
             COUNT(*) FILTER (WHERE fetched_at >= now() - interval '7 days'
                                AND risk_level IN ('high', 'critical'))::text AS high_risk,
             COUNT(*) FILTER (WHERE effective_at BETWEEN now() AND now() + interval '7 days')::text AS effective_week
           FROM public.compliance_rule_snapshot
          WHERE tenant_id = $1
            AND archived_at IS NULL
            AND (expired_at IS NULL OR expired_at > now())`,
          [tenantId]
        )

        const latest = await client.query(
          `SELECT s.id, s.platform_code, s.title, s.category, s.risk_level, s.source_url,
                  s.effective_at, s.expired_at, s.media_assets, s.ai_summary, s.fetched_at,
                  chg.id AS change_id, chg.is_read
             FROM public.compliance_rule_snapshot s
             LEFT JOIN LATERAL (
               SELECT id, is_read
                 FROM public.compliance_rule_change c
                WHERE c.snapshot_id = s.id
                ORDER BY c.created_at DESC
                LIMIT 1
             ) chg ON true
            WHERE s.tenant_id = $1
              AND s.archived_at IS NULL
              AND (s.expired_at IS NULL OR s.expired_at > now())
              AND (
                $2::text[] = '{}'::text[]
                OR s.category = ANY($2::text[])
                OR EXISTS (
                  SELECT 1 FROM public.compliance_rule_category_rel rel
                   WHERE rel.rule_id = s.id AND rel.category_code = ANY($2::text[])
                )
              )
            ORDER BY s.fetched_at DESC
            LIMIT 3`,
          [tenantId, categories]
        )

        return {
          counts: {
            newRules: Number(stats.rows[0]?.new_rules || 0),
            highRisk: Number(stats.rows[0]?.high_risk || 0),
            effectiveThisWeek: Number(stats.rows[0]?.effective_week || 0),
          },
          categories,
          latest: latest.rows,
        }
      })
      return sendOk(reply, data)
    } catch (err) {
      request.log.warn({ err }, 'compliance reminders failed')
      return sendError(reply, 500, '查询风控提醒失败')
    }
  }

  app.get('/api/v1/ai-ops/compliance-reminders', remindersHandler)
  app.get('/api/v1/compliance/reminders-summary', remindersHandler)

  app.get('/api/v1/compliance/role-profile', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = await requireAuth(request, reply)
    if (!user) return
    const tenantId = tenantIdOf(user)
    const categories = await withRlsContext(request, (client) =>
      resolveEffectiveRuleCategories(client, tenantId, user.id, String(user.role))
    )
    return sendOk(reply, {
      role: user.role,
      categories,
      canReview: canReview(user),
    })
  })

  // ── 人工上传合规原图/原视频（直接落盘，不转写文字）──────────
  const MANUAL_MEDIA_EXT: Record<string, { mime: string; kind: 'image' | 'video' }> = {
    '.png': { mime: 'image/png', kind: 'image' },
    '.jpg': { mime: 'image/jpeg', kind: 'image' },
    '.jpeg': { mime: 'image/jpeg', kind: 'image' },
    '.webp': { mime: 'image/webp', kind: 'image' },
    '.gif': { mime: 'image/gif', kind: 'image' },
    '.mp4': { mime: 'video/mp4', kind: 'video' },
    '.webm': { mime: 'video/webm', kind: 'video' },
    '.mov': { mime: 'video/quicktime', kind: 'video' },
  }
  const MANUAL_MEDIA_BY_MIME: Record<string, { ext: string; kind: 'image' | 'video' }> = {
    'image/png': { ext: 'png', kind: 'image' },
    'image/jpeg': { ext: 'jpg', kind: 'image' },
    'image/webp': { ext: 'webp', kind: 'image' },
    'image/gif': { ext: 'gif', kind: 'image' },
    'video/mp4': { ext: 'mp4', kind: 'video' },
    'video/webm': { ext: 'webm', kind: 'video' },
    'video/quicktime': { ext: 'mov', kind: 'video' },
  }

  app.post(
    '/api/v1/compliance/inbox/media',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const user = await requireAuth(request, reply)
      if (!user) return
      if (!request.isMultipart()) return sendError(reply, 400, '请使用 multipart/form-data 上传原图或原视频')

      const tenantId = tenantIdOf(user)
      const dir = mediaDir('source', tenantId)
      const uploaded: Array<{
        url: string
        mimeType: string
        kind: 'image' | 'video'
        fileName: string
        sha256: string
        sizeBytes: number
      }> = []

      try {
        for await (const part of request.parts()) {
          if (part.type !== 'file') continue
          if (uploaded.length >= 12) {
            part.file.resume()
            continue
          }
          const mime = String(part.mimetype || '').toLowerCase()
          const ext = extname(part.filename || '').toLowerCase()
          const byMime = MANUAL_MEDIA_BY_MIME[mime]
          const byExt = MANUAL_MEDIA_EXT[ext]
          const resolvedMime = byMime ? mime : byExt?.mime
          const resolvedExt = byMime ? byMime.ext : ext.replace(/^\./, '')
          const resolvedKind = byMime?.kind || byExt?.kind
          if (!resolvedMime || !resolvedKind || !resolvedExt) {
            part.file.resume()
            continue
          }

          const chunks: Buffer[] = []
          let bytes = 0
          let tooLarge = false
          for await (const chunk of part.file) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            bytes += buf.length
            if (bytes > 20 * 1024 * 1024) {
              tooLarge = true
              break
            }
            chunks.push(buf)
          }
          if (tooLarge || bytes === 0) continue

          const buffer = Buffer.concat(chunks)
          const sha256 = crypto.createHash('sha256').update(buffer).digest('hex')
          const fileName = `manual-${sha256.slice(0, 20)}.${resolvedExt}`
          await writeFile(resolve(dir, fileName), buffer)
          uploaded.push({
            url: `/api/v1/media/files/source/${tenantId}/${encodeURIComponent(fileName)}`,
            mimeType: resolvedMime,
            kind: resolvedKind,
            fileName,
            sha256,
            sizeBytes: buffer.length,
          })
        }

        if (uploaded.length === 0) {
          return sendError(reply, 400, '未识别到合法的图片或视频原件（支持 png/jpg/webp/gif/mp4/webm/mov，单文件 ≤ 20MB）')
        }
        return sendOk(reply, { mediaAssets: uploaded })
      } catch (err) {
        request.log.warn({ err }, 'compliance manual media upload failed')
        return sendError(reply, 500, '原件上传失败')
      }
    }
  )

  // ── 类目巡检关键词管理（dim_category.compliance_keywords）──
  app.get(
    '/api/v1/compliance/category-keywords',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      try {
        const items = await withRlsContext(request, async (client) => {
          const { rows } = await client.query<{
            code: string
            parent_code: string | null
            level: number
            name: string
            compliance_keywords: string[]
          }>(
            `SELECT code, parent_code, level, name, COALESCE(compliance_keywords, '{}'::text[]) AS compliance_keywords
               FROM public.dim_category
              WHERE status = 'active'
              ORDER BY level ASC, sort_order ASC, code ASC`
          )
          return rows.map((r) => ({
            code: r.code,
            parentCode: r.parent_code,
            level: Number(r.level),
            name: r.name,
            keywords: Array.isArray(r.compliance_keywords) ? r.compliance_keywords : [],
          }))
        })
        return sendOk(reply, { items })
      } catch (err) {
        request.log.warn({ err }, 'compliance category-keywords list failed')
        return sendError(reply, 500, '获取类目关键词失败')
      }
    }
  )

  app.put(
    '/api/v1/compliance/category-keywords/:code',
    { preHandler: [requireRole(REVIEW_ROLES)] },
    async (request, reply) => {
      const { code } = request.params as { code: string }
      const body = (request.body || {}) as { keywords?: unknown }
      if (!Array.isArray(body.keywords)) {
        return sendError(reply, 400, 'keywords 必须为字符串数组')
      }
      const keywords = Array.from(
        new Set(
          body.keywords
            .map((k) => String(k || '').trim().slice(0, 40))
            .filter(Boolean)
        )
      ).slice(0, 50)

      try {
        const updated = await withRlsContext(request, async (client) => {
          const { rows } = await client.query<{ code: string; name: string; compliance_keywords: string[] }>(
            `UPDATE public.dim_category
                SET compliance_keywords = $2::text[], updated_at = now()
              WHERE code = $1
              RETURNING code, name, compliance_keywords`,
            [code.trim(), keywords]
          )
          return rows[0] || null
        })
        if (!updated) return sendError(reply, 404, '类目不存在')
        return sendOk(reply, {
          code: updated.code,
          name: updated.name,
          keywords: updated.compliance_keywords || [],
        })
      } catch (err) {
        request.log.warn({ err }, 'compliance category-keywords update failed')
        return sendError(reply, 500, '更新类目关键词失败')
      }
    }
  )
}
