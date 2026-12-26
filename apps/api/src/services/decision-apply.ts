/**
 * decision-apply.ts — 审批通过后的幂等回写（Wave 2）
 *
 * 规则：
 *   1. 一个决策案对同一回写目标只写一次（decision_apply_log 唯一约束）；
 *   2. 回写目标必须由人工选定方案携带的 writeback 载荷提供，缺失即跳过并记录原因，不做兜底猜测；
 *   3. 回写动作全部落审计日志，且写入的改善任务同样幂等（decision_case_id 唯一语义）。
 */

import type { Queryable } from './attribution-engine.js'
import type { DecisionCaseRow, DecisionOption } from './decision-cases.js'

export type ApplyTargetKind = 'schedule' | 'assortment' | 'script'

export interface ApplyTarget {
  kind: ApplyTargetKind
  ref: string
  payload: Record<string, any>
}

export interface ApplyResultDetail {
  kind: ApplyTargetKind
  ref: string
  status: 'applied' | 'skipped' | 'already_applied' | 'failed'
  reason?: string
}

export interface ApplyResult {
  applied: number
  skipped: number
  details: ApplyResultDetail[]
}

const SCENE_TO_KIND: Record<string, ApplyTargetKind> = {
  'SCENE-SCHEDULE': 'schedule',
  'SCENE-ASSORTMENT': 'assortment',
  'SCENE-SCRIPT': 'script',
}

function pickOption(caseRow: DecisionCaseRow): DecisionOption | null {
  if (!caseRow.chosenOption) return null
  return caseRow.options.find((o) => o.key === caseRow.chosenOption) || null
}

/** 从已选方案推导回写目标；信息不足时返回空数组（不猜测、不兜底） */
export function buildWritebackTargets(caseRow: DecisionCaseRow): ApplyTarget[] {
  const option = pickOption(caseRow)
  if (!option) return []
  const optionWb = (option as any).writeback
  const wb =
    optionWb && typeof optionWb === 'object' && Object.keys(optionWb).length > 0
      ? optionWb
      : (caseRow.expectedImpact as any)?.writeback || {}
  const kind = SCENE_TO_KIND[String(caseRow.sceneKey || '')]
  if (!kind) return []

  if (kind === 'script') {
    const content = String(wb.content || '').trim()
    if (!content) return []
    return [
      {
        kind,
        ref: `script:${caseRow.id}`,
        payload: {
          title: String(wb.title || caseRow.title).slice(0, 200),
          category: String(wb.category || '直播话术').slice(0, 50),
          scenario: String(wb.scenario || caseRow.problemStatement).slice(0, 2000),
          content,
        },
      },
    ]
  }

  if (kind === 'schedule') {
    const roomId = Number(wb.roomId)
    const anchorId = Number(wb.anchorId)
    const planDate = String(wb.planDate || '').trim()
    if (!Number.isInteger(roomId) || !Number.isInteger(anchorId) || !/^\d{4}-\d{2}-\d{2}$/.test(planDate)) {
      return []
    }
    return [
      {
        kind,
        ref: `schedule:${roomId}:${anchorId}:${planDate}`,
        payload: {
          roomId,
          anchorId,
          planDate,
          notes: String(wb.notes || `决策案 ${caseRow.caseNo}：${option.label}`).slice(0, 2000),
        },
      },
    ]
  }

  const sessionId = Number(wb.sessionId)
  const productId = wb.productId != null ? String(wb.productId) : ''
  const businessDate = String(wb.businessDate || '').trim()
  if (!Number.isInteger(sessionId) || !productId || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
    return []
  }
  return [
    {
      kind,
      ref: `assortment:${sessionId}:${productId}`,
      payload: {
        sessionId,
        productId,
        businessDate,
        productName: String(wb.productName || productId).slice(0, 255),
        productOrder: Number.isInteger(Number(wb.productOrder)) ? Number(wb.productOrder) : null,
        price: Number.isFinite(Number(wb.price)) ? Number(wb.price) : null,
      },
    },
  ]
}

async function claimTarget(
  db: Queryable,
  tenantId: number,
  caseId: number,
  target: ApplyTarget,
  userId: number | null,
): Promise<boolean> {
  const { rows } = await db.query(
    `INSERT INTO public.decision_apply_log
       (tenant_id, case_id, target_kind, target_ref, status, payload, applied_by)
     VALUES ($1, $2, $3, $4, 'applied', $5::jsonb, $6)
     ON CONFLICT (tenant_id, case_id, target_kind, target_ref) DO NOTHING
     RETURNING id`,
    [tenantId, caseId, target.kind, target.ref, JSON.stringify(target.payload), userId],
  )
  return rows.length > 0
}

async function writeTarget(db: Queryable, target: ApplyTarget): Promise<void> {
  if (target.kind === 'script') {
    const existing = await db.query(
      `SELECT id FROM public.anchor_script_templates WHERE category = $1 AND title = $2 LIMIT 1`,
      [target.payload.category, target.payload.title],
    )
    if (existing.rows[0]) {
      await db.query(
        `UPDATE public.anchor_script_templates
            SET scenario = $2, content = $3, updated_at = now()
          WHERE id = $1`,
        [existing.rows[0].id, target.payload.scenario, target.payload.content],
      )
      return
    }
    await db.query(
      `INSERT INTO public.anchor_script_templates (category, title, scenario, content)
       VALUES ($1, $2, $3, $4)`,
      [target.payload.category, target.payload.title, target.payload.scenario, target.payload.content],
    )
    return
  }
  if (target.kind === 'schedule') {
    const existing = await db.query(
      `SELECT id FROM public.session_plans
        WHERE room_id = $1 AND plan_date = $2::date AND anchor_id = $3
        LIMIT 1`,
      [target.payload.roomId, target.payload.planDate, target.payload.anchorId],
    )
    if (existing.rows[0]) {
      await db.query(
        `UPDATE public.session_plans SET notes = $2, updated_at = now() WHERE id = $1`,
        [existing.rows[0].id, target.payload.notes],
      )
      return
    }
    await db.query(
      `INSERT INTO public.session_plans (room_id, plan_date, anchor_id, notes)
       VALUES ($1, $2::date, $3, $4)`,
      [target.payload.roomId, target.payload.planDate, target.payload.anchorId, target.payload.notes],
    )
    return
  }
  const existing = await db.query(
    `SELECT id FROM public.session_plan_products
      WHERE session_id = $1 AND product_id = $2
      LIMIT 1`,
    [target.payload.sessionId, target.payload.productId],
  )
  if (existing.rows[0]) {
    await db.query(
      `UPDATE public.session_plan_products
          SET business_date = COALESCE($2::date, business_date),
              product_name = COALESCE($3, product_name),
              product_order = COALESCE($4, product_order),
              price = COALESCE($5, price)
        WHERE id = $1`,
      [
        existing.rows[0].id,
        target.payload.businessDate,
        target.payload.productName,
        target.payload.productOrder,
        target.payload.price,
      ],
    )
    return
  }
  await db.query(
    `INSERT INTO public.session_plan_products
       (session_id, business_date, product_id, product_name, product_order, price)
     VALUES ($1, $2::date, $3, $4, $5, $6)`,
    [
      target.payload.sessionId,
      target.payload.businessDate,
      target.payload.productId,
      target.payload.productName,
      target.payload.productOrder,
      target.payload.price,
    ],
  )
}

/**
 * 执行幂等回写。返回逐目标结果；已回写过的目标记为 already_applied，不重复写入。
 */
export async function applyDecisionWriteback(
  db: Queryable,
  tenantId: number,
  caseRow: DecisionCaseRow,
  userId: number | null,
): Promise<ApplyResult> {
  const details: ApplyResultDetail[] = []
  const targets = buildWritebackTargets(caseRow)

  for (const target of targets) {
    const claimed = await claimTarget(db, tenantId, caseRow.id, target, userId)
    if (!claimed) {
      details.push({ kind: target.kind, ref: target.ref, status: 'already_applied' })
      continue
    }
    try {
      await writeTarget(db, target)
      details.push({ kind: target.kind, ref: target.ref, status: 'applied' })
    } catch (err: any) {
      // 回写失败时释放占位，允许修复后重试
      await db.query(
        `DELETE FROM public.decision_apply_log
          WHERE tenant_id = $1 AND case_id = $2 AND target_kind = $3 AND target_ref = $4`,
        [tenantId, caseRow.id, target.kind, target.ref],
      )
      details.push({ kind: target.kind, ref: target.ref, status: 'failed', reason: err?.message || '回写失败' })
    }
  }

  return {
    applied: details.filter((d) => d.status === 'applied').length,
    skipped: details.filter((d) => d.status !== 'applied').length,
    details,
  }
}

/**
 * 确保改善任务只创建一次（apply 从 APPROVED 只触发一次，但历史数据可能已存在）。
 */
export async function ensureImprovementTask(
  db: Queryable,
  caseRow: DecisionCaseRow,
  optionLabel: string,
): Promise<boolean> {
  const existing = await db.query(
    `SELECT id FROM public.improvement_tasks WHERE decision_case_id = $1 LIMIT 1`,
    [caseRow.id],
  )
  if (existing.rows.length > 0) return false
  await db.query(
    `INSERT INTO public.improvement_tasks
       (title, description, assignee, priority, source, source_id, due_date,
        decision_case_id, expected_impact, measure_at, outcome_status)
     VALUES ($1, $2, $3, $4, 'decision_case', $5, CURRENT_DATE + 3, $6, $7::jsonb, $8::date, 'pending')`,
    [
      caseRow.title,
      `${caseRow.problemStatement}\n执行方案：${optionLabel}`,
      caseRow.ownerName || '运营团队',
      caseRow.riskLevel === 'R3' || caseRow.riskLevel === 'R4' ? 'high' : 'medium',
      String(caseRow.id),
      caseRow.id,
      JSON.stringify(caseRow.expectedImpact || {}),
      caseRow.measureAfter,
    ],
  )
  return true
}
