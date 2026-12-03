/**
 * modules/compliance/category-scope.ts — 分角色视角 + 订阅类目解析共享助手
 *
 * 优先级：
 *   1. compliance_subscription 中显式配置的 user / role 启用订阅（'*' 表示全量查看）；
 *   2. 未配置订阅时回落到角色默认合规视角映射。
 */

import type { DbExecutor } from '../../lib/db.js'

export function roleViewCategories(role: string): string[] {
  switch (role) {
    case 'ops_staff':
    case 'ops_director':
      return ['商品', '类目', '准入', '宣传', '大促', '营销', '招商', '平台招商与营销', '资质准入', '履约与售后']
    case 'ad_buyer':
      return ['广告', '素材', '落地页', '投放', '营销', '营销合规']
    case 'controller':
      return ['结算', '佣金', '发票', '退款', '财务', '结算合规']
    case 'hrbp':
      return ['主播', '资质', '实名', '行为', '资质准入']
    case 'anchor':
      return ['直播', '话术', '行为', '内容', '主播', '直播行为', '营销合规']
    default:
      return []
  }
}

export async function resolveEffectiveRuleCategories(
  db: DbExecutor,
  tenantId: number,
  userId: number | null | undefined,
  role: string
): Promise<string[]> {
  try {
    const keys: Array<{ type: 'user' | 'role'; key: string }> = []
    if (userId) keys.push({ type: 'user', key: String(userId) })
    if (role) keys.push({ type: 'role', key: String(role) })

    if (keys.length > 0) {
      const { rows } = await db.query<{ scope_type: string; category_code: string }>(
        `SELECT scope_type, category_code
           FROM public.compliance_subscription
          WHERE tenant_id = $1
            AND is_enabled = TRUE
            AND (
              ($2 <> '' AND scope_type = 'user' AND scope_key = $2)
              OR ($3 <> '' AND scope_type = 'role' AND scope_key = $3)
            )`,
        [tenantId, userId ? String(userId) : '', role ? String(role) : '']
      )
      if (rows.length > 0) {
        const userRows = rows.filter((r) => r.scope_type === 'user')
        const effective = userRows.length > 0 ? userRows : rows
        if (effective.some((r) => r.category_code === '*')) return []
        const list = Array.from(new Set(effective.map((r) => String(r.category_code || '').trim()).filter(Boolean)))
        if (list.length > 0) return list
      }
    }
  } catch {
    // compliance_subscription 未迁移或读取失败时回落默认角色映射
  }
  return roleViewCategories(role)
}
