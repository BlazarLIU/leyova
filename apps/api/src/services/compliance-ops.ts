/**
 * compliance-ops.ts — 合规巡检健康与类目订阅（Wave 3 / P1 页面）
 */

import type { DbExecutor } from '../lib/db.js'
import { getPool } from '../lib/db.js'

export interface ScanRunItem {
  id: number
  platformCode: string
  status: 'running' | 'success' | 'failed'
  fetchedCount: number
  newCount: number
  changedCount: number
  skippedCount: number
  cursor: string
  error: string
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
}

export interface ScanHealth {
  todayRuns: number
  failedPlatforms: number
  lastSuccessAt: string | null
}

export interface SubscriptionItem {
  id: number
  scopeType: 'role' | 'user' | 'shop'
  scopeKey: string
  categoryCode: string
  isEnabled: boolean
  createdAt: string
}

export async function listScanRuns(
  db: DbExecutor | undefined,
  tenantId: number,
  limit = 50,
): Promise<{ items: ScanRunItem[]; health: ScanHealth }> {
  const executor = db || getPool()
  const size = Math.min(200, Math.max(1, limit))
  const { rows } = await executor.query<any>(
    `SELECT id, platform_code, status, fetched_count, new_count, changed_count,
            skipped_expired, cursor, error, started_at, finished_at,
            EXTRACT(EPOCH FROM (COALESCE(finished_at, now()) - started_at)) * 1000 AS duration_ms
       FROM public.compliance_scan_run
      WHERE tenant_id = $1
      ORDER BY started_at DESC
      LIMIT $2`,
    [tenantId, size],
  )
  const { rows: healthRows } = await executor.query<any>(
    `SELECT
       COUNT(*) FILTER (WHERE started_at >= CURRENT_DATE)::int AS today_runs,
       COUNT(DISTINCT platform_code) FILTER (
         WHERE status = 'failed' AND started_at >= now() - interval '24 hours'
       )::int AS failed_platforms,
       MAX(finished_at) FILTER (WHERE status = 'success') AS last_success_at
     FROM public.compliance_scan_run
     WHERE tenant_id = $1`,
    [tenantId],
  )

  return {
    items: rows.map((r) => ({
      id: Number(r.id),
      platformCode: r.platform_code,
      status: r.status,
      fetchedCount: Number(r.fetched_count) || 0,
      newCount: Number(r.new_count) || 0,
      changedCount: Number(r.changed_count) || 0,
      skippedCount: Number(r.skipped_expired) || 0,
      cursor: r.cursor || '',
      error: r.error || '',
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      durationMs: r.duration_ms == null ? null : Math.round(Number(r.duration_ms)),
    })),
    health: {
      todayRuns: Number(healthRows[0]?.today_runs) || 0,
      failedPlatforms: Number(healthRows[0]?.failed_platforms) || 0,
      lastSuccessAt: healthRows[0]?.last_success_at
        ? new Date(healthRows[0].last_success_at).toISOString()
        : null,
    },
  }
}

export async function listSubscriptions(
  db: DbExecutor | undefined,
  tenantId: number,
): Promise<SubscriptionItem[]> {
  const executor = db || getPool()
  const { rows } = await executor.query<any>(
    `SELECT id, scope_type, scope_key, category_code, is_enabled, created_at
       FROM public.compliance_subscription
      WHERE tenant_id = $1
      ORDER BY created_at DESC`,
    [tenantId],
  )
  return rows.map((r) => ({
    id: Number(r.id),
    scopeType: r.scope_type,
    scopeKey: r.scope_key,
    categoryCode: r.category_code,
    isEnabled: Boolean(r.is_enabled),
    createdAt: new Date(r.created_at).toISOString(),
  }))
}

export async function upsertSubscription(
  db: DbExecutor | undefined,
  tenantId: number,
  input: { scopeType: 'role' | 'user' | 'shop'; scopeKey: string; categoryCode?: string; isEnabled?: boolean },
): Promise<SubscriptionItem> {
  const executor = db || getPool()
  const { rows } = await executor.query<any>(
    `INSERT INTO public.compliance_subscription
       (tenant_id, scope_type, scope_key, category_code, is_enabled)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, scope_type, scope_key, category_code)
     DO UPDATE SET is_enabled = EXCLUDED.is_enabled
     RETURNING id, scope_type, scope_key, category_code, is_enabled, created_at`,
    [tenantId, input.scopeType, input.scopeKey, input.categoryCode || '*', input.isEnabled !== false],
  )
  const r = rows[0]
  return {
    id: Number(r.id),
    scopeType: r.scope_type,
    scopeKey: r.scope_key,
    categoryCode: r.category_code,
    isEnabled: Boolean(r.is_enabled),
    createdAt: new Date(r.created_at).toISOString(),
  }
}

export async function setSubscriptionEnabled(
  db: DbExecutor | undefined,
  tenantId: number,
  id: number,
  isEnabled: boolean,
): Promise<SubscriptionItem | null> {
  const executor = db || getPool()
  const { rows } = await executor.query<any>(
    `UPDATE public.compliance_subscription
        SET is_enabled = $3
      WHERE tenant_id = $1 AND id = $2
      RETURNING id, scope_type, scope_key, category_code, is_enabled, created_at`,
    [tenantId, id, isEnabled],
  )
  const r = rows[0]
  if (!r) return null
  return {
    id: Number(r.id),
    scopeType: r.scope_type,
    scopeKey: r.scope_key,
    categoryCode: r.category_code,
    isEnabled: Boolean(r.is_enabled),
    createdAt: new Date(r.created_at).toISOString(),
  }
}

export async function deleteSubscription(
  db: DbExecutor | undefined,
  tenantId: number,
  id: number,
): Promise<boolean> {
  const executor = db || getPool()
  const { rowCount } = await executor.query(
    `DELETE FROM public.compliance_subscription WHERE tenant_id = $1 AND id = $2`,
    [tenantId, id],
  )
  return (rowCount || 0) > 0
}
