import { getPool } from '../lib/db.js'
import { logger } from '../lib/logger.js'
import { runComplianceScan } from '../modules/compliance/compliance-scanner.js'
import { listBusinessTenantIds } from '../services/ops-jobs.js'

/**
 * 每日 3 次全网合规风控巡检任务
 * 时间点：09:30 / 13:00 / 18:30
 *
 * M3：runComplianceScan 自行管理 advisory lock 连接与三阶段调度，
 * 这里只传池，不再手动占用一个连接跑全程。
 * P1：多租户遍历——不再写死租户 1，按 dim_shop 出现过的业务租户逐一巡检；
 * 单个租户失败不阻断其余租户。
 */
export async function runCompliancePatrolJob() {
  const results: Array<{ tenantId: number; scanned: unknown }> = []
  try {
    const tenantIds = await listBusinessTenantIds(getPool())
    logger.info({ tenantIds }, '[compliance-patrol] Starting daily 3x compliance scan...')
    for (const tenantId of tenantIds) {
      try {
        const result = await runComplianceScan(getPool(), tenantId)
        results.push({ tenantId, scanned: result })
      } catch (err) {
        logger.error({ err, tenantId }, '[compliance-patrol] Compliance scan failed for tenant')
      }
    }
    logger.info({ tenants: results.length }, '[compliance-patrol] Compliance scan completed')
    return results
  } catch (err) {
    logger.error({ err }, '[compliance-patrol] Compliance scan failed')
    throw err
  }
}
