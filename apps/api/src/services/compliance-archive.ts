/**
 * compliance-archive.ts — 合规规则 3 年留痕归档（Wave 3）
 *
 * 规则：
 *   1. 规则过期即从正式列表归档，但归档不等于删除；
 *   2. 留痕到期 = max(入库时间, 失效时间) + 3 年，到期前禁止清除（第 117 号令）；
 *   3. 归档与清理均写入 compliance_archive_log 不可变审计流水；
 *   4. 清理默认 dry-run，只有显式确认后才真正删除。
 */

import type { Queryable } from './attribution-engine.js'

export const RETENTION_YEARS = 3

export interface ArchiveStats {
  active: number
  archived: number
  pendingPurge: number
  nextRetentionAt: string | null
}

export interface ArchiveResult {
  archived: number
  rules: Array<{ id: number; platformCode: string; retentionUntil: string | null; reason: string }>
}

export interface PurgePreview {
  dryRun: boolean
  candidates: Array<{ id: number; platformCode: string; retentionUntil: string | null }>
  purged: number
}

export async function archiveStats(db: Queryable, tenantId: number): Promise<ArchiveStats> {
  const { rows } = await db.query(
    `SELECT
       COUNT(*) FILTER (WHERE archived_at IS NULL)::int AS active,
       COUNT(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived,
       COUNT(*) FILTER (
         WHERE archived_at IS NOT NULL AND retention_until IS NOT NULL AND retention_until < now()
       )::int AS pending_purge,
       MIN(retention_until) FILTER (
         WHERE archived_at IS NOT NULL AND retention_until IS NOT NULL AND retention_until >= now()
       ) AS next_retention
     FROM public.compliance_rule_snapshot
     WHERE tenant_id = $1`,
    [tenantId],
  )
  const row = rows[0] || {}
  return {
    active: Number(row.active) || 0,
    archived: Number(row.archived) || 0,
    pendingPurge: Number(row.pending_purge) || 0,
    nextRetentionAt: row.next_retention ? new Date(row.next_retention).toISOString() : null,
  }
}

/**
 * 将已失效的规则归档（M2）。
 * 归档条件只认 expired_at（官方已废止/失效）——「生效满 3 年」不代表失效，
 * 长期有效的规则（如通用宣传禁语）不得因年限被误归档。
 * 幂等：已归档规则不会重复处理；已归档记录不删除，等待留痕到期。
 */
export async function archiveExpiredRules(
  db: Queryable,
  tenantId: number,
  options: { limit?: number; operatedBy?: number | null } = {},
): Promise<ArchiveResult> {
  const limit = Math.min(500, Math.max(1, options.limit ?? 200))
  const { rows } = await db.query(
    `WITH expired AS (
       SELECT id
         FROM public.compliance_rule_snapshot
        WHERE tenant_id = $1
          AND archived_at IS NULL
          AND expired_at IS NOT NULL
          AND expired_at <= now()
        ORDER BY expired_at ASC
        LIMIT $2
     )
     UPDATE public.compliance_rule_snapshot s
        SET archived_at = now(),
            archive_reason = 'expired',
            retention_until = GREATEST(
              COALESCE(s.approved_at, s.fetched_at, s.created_at),
              COALESCE(s.expired_at, now())
            ) + make_interval(years => $3::int)
       FROM expired
      WHERE s.tenant_id = $1 AND s.id = expired.id
      RETURNING s.id, s.platform_code, s.retention_until, s.archive_reason`,
    [tenantId, limit, RETENTION_YEARS],
  )

  for (const row of rows) {
    await db.query(
      `INSERT INTO public.compliance_archive_log
         (tenant_id, rule_id, platform_code, action, reason, retention_until, payload, operated_by)
       VALUES ($1, $2, $3, 'archived', $4, $5, $6::jsonb, $7)`,
      [
        tenantId,
        row.id,
        row.platform_code,
        row.archive_reason,
        row.retention_until,
        JSON.stringify({ archivedAt: new Date().toISOString() }),
        options.operatedBy ?? null,
      ],
    )
  }

  return {
    archived: rows.length,
    rules: rows.map((r) => ({
      id: Number(r.id),
      platformCode: r.platform_code,
      retentionUntil: r.retention_until ? new Date(r.retention_until).toISOString() : null,
      reason: r.archive_reason,
    })),
  }
}

/**
 * 清理留痕已到期的归档规则。
 * dryRun=true（默认）只返回候选；只有显式 dryRun=false 才删除并写审计。
 */
export async function purgeBeyondRetention(
  db: Queryable,
  tenantId: number,
  options: { dryRun?: boolean; operatedBy?: number | null; limit?: number } = {},
): Promise<PurgePreview> {
  const dryRun = options.dryRun !== false
  const limit = Math.min(500, Math.max(1, options.limit ?? 200))
  const { rows: candidates } = await db.query(
    `SELECT id, platform_code, retention_until, title
       FROM public.compliance_rule_snapshot
      WHERE tenant_id = $1
        AND archived_at IS NOT NULL
        AND retention_until IS NOT NULL
        AND retention_until < now()
      ORDER BY retention_until ASC
      LIMIT $2`,
    [tenantId, limit],
  )

  const preview = {
    dryRun,
    candidates: candidates.map((r) => ({
      id: Number(r.id),
      platformCode: r.platform_code,
      retentionUntil: r.retention_until ? new Date(r.retention_until).toISOString() : null,
    })),
    purged: 0,
  }
  if (dryRun || candidates.length === 0) return preview

  for (const row of candidates) {
    await db.query(
      `INSERT INTO public.compliance_archive_log
         (tenant_id, rule_id, platform_code, action, reason, retention_until, payload, operated_by)
       VALUES ($1, $2, $3, 'purged', 'retention_expired', $4, $5::jsonb, $6)`,
      [
        tenantId,
        row.id,
        row.platform_code,
        row.retention_until,
        JSON.stringify({ title: row.title, purgedAt: new Date().toISOString() }),
        options.operatedBy ?? null,
      ],
    )
  }
  await db.query(
    `DELETE FROM public.compliance_rule_snapshot
      WHERE tenant_id = $1 AND id = ANY($2::bigint[])`,
    [tenantId, candidates.map((r) => row_id(r))],
  )
  preview.purged = candidates.length
  return preview
}

/** 兼容 pg 返回的 bigint 字符串/数字 */
function row_id(row: { id: number | string }): number {
  return Number(row.id)
}
