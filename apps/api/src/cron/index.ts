import { logger } from '../lib/logger.js'
import { getPool } from '../lib/db.js'
import { aggregateDailyStats } from './aggregate-stats.js'
import { searchMemory } from '../lib/openviking-client.js'
import { retrieveKnowledge } from '../ai/run/knowledge.js'
import { getLlmProvider } from '../ai/llm/index.js'
import type { AiScopeContext } from '../lib/ai-types.js'

const LEYOVA_SYSTEM_PROMPT = '你是乐友电商经营分析助手，请基于提供的经营指标输出准确的分析报告。'

async function requestLlmReply(prompt: string, tenantId = 1): Promise<{ reply: string; model: string } | null> {
  const { config, provider } = await getLlmProvider()
  if (provider.isAvailable()) {
    const res = await provider.chat(
      [
        { role: 'system', content: LEYOVA_SYSTEM_PROMPT },
        { role: 'user', content: prompt },
      ],
      { trace: { operationName: 'cron.requestLlmReply', tenantId } }
    )
    if (res?.reply) return { reply: res.reply, model: res.model || config.model || 'llm' }
  }
  return null
}

/**
 * Runs a one-off data sync for initial load / catch-up.
 * Called once at startup if needed.
 */
export async function runInitialDataSync(): Promise<void> {
  logger.info('Running initial data sync (aggregating today\'s stats)...')
  await aggregateDailyStats()
  logger.info('Initial data sync completed')
}

export async function runReviewDrafts(): Promise<void> {
  const pool = getPool()

  const { rows: sessions } = await pool.query(
    `SELECT ranked.id, ranked.title, ranked.date, ranked.gmv, ranked.orders, ranked.views,
            ranked.uv_value, ranked.interaction_rate, ranked.retention_rate, ranked.gpm,
            ranked.tenant_id, ranked.anchor_name, ranked.room_name
     FROM (
       SELECT ls.id, ls.title, ls.date, ls.gmv, ls.orders, ls.views,
              ls.uv_value, ls.interaction_rate, ls.retention_rate, ls.gpm,
              ds.tenant_id::int AS tenant_id,
              a.name AS anchor_name, r.name AS room_name,
              ROW_NUMBER() OVER (PARTITION BY ds.tenant_id ORDER BY ls.gmv DESC) AS rn
       FROM live_sessions ls
       JOIN live_rooms r ON r.id = ls.room_id
       JOIN dim_shop ds ON ds.id = r.shop_id
       LEFT JOIN anchors a ON a.id = ls.anchor_id
       WHERE ls.status = 'completed'
         AND ls.date = CURRENT_DATE - 1
     ) ranked
     WHERE ranked.rn <= 5
     ORDER BY ranked.tenant_id, ranked.gmv DESC`
  )
  // P2-I4：① 改为按租户分窗取各自 GMV top5，防止单租户场次占满全局 5 个名额；
  // ② 去掉 COALESCE(ds.tenant_id, 1)——无法归属租户的场次不生成复盘草稿，
  //    避免把其他租户的经营数据写进租户 1 的会话。

  if (sessions.length === 0) return

  for (const s of sessions) {
    const tenantId = Number(s.tenant_id)
    const scope: AiScopeContext = {
      userId: 0,
      username: 'system',
      role: 'system',
      scopeType: 'org',
      scopeId: `org:${tenantId}`,
      roomScope: [],
      openvikingAccount: `tenant_${tenantId}`,
      openvikingUser: `leyova_${tenantId}_0`,
    }

    // 复盘草稿必须归属于该场次所在租户的用户，不能固定写 user_id=1
    const { rows: ownerRows } = await pool.query<{ id: number }>(
      `SELECT id FROM public.users
        WHERE tenant_id = $1
        ORDER BY (role = 'super_admin') DESC, id
        LIMIT 1`,
      [tenantId]
    )
    const ownerUserId = ownerRows[0]?.id
    if (!ownerUserId) continue

    const reviewTitle = `review-${s.id}-${s.date}`
    const { rows: existing } = await pool.query(
      `SELECT id FROM ai_conversations WHERE title = $1 LIMIT 1`,
      [reviewTitle]
    )
    if (existing.length > 0) continue

    const memory = await searchMemory(
      `复盘 直播 ${s.room_name} ${s.anchor_name} GMV下降`,
      scope
    ).catch(() => null)

    const kbResult = await retrieveKnowledge('直播复盘 SOP 异常归因', {
      tenantId,
      role: 'system',
      topK: 4,
    }).catch(() => null)
    const knowledge =
      kbResult && kbResult.citations.length > 0
        ? kbResult.citations.map((c) => `[${c.seq}] 《${c.documentName}》：${c.snippet}`).join('\n')
        : null

    const prompt = [
      `请为以下直播场次生成一份结构化复盘草稿，输出：`,
      `1. 问题`,
      `2. 原因`,
      `3. 改进建议`,
      ``,
      `场次信息：`,
      `- 场次ID：${s.id}`,
      `- 日期：${s.date}`,
      `- 直播间：${s.room_name || '未知'}`,
      `- 主播：${s.anchor_name || '未知'}`,
      `- GMV：${s.gmv}`,
      `- 订单：${s.orders}`,
      `- 观看：${s.views}`,
      `- UV价值：${s.uv_value}`,
      `- 互动率：${s.interaction_rate}`,
      `- 留存率：${s.retention_rate}`,
      `- GPM：${s.gpm}`,
      memory ? `\n历史记忆参考：\n${memory}` : '',
      knowledge ? `\n知识库参考：\n${knowledge}` : '',
    ].join('\n')

    const llmOutcome = await requestLlmReply(prompt, tenantId)
    const replyText = llmOutcome?.reply ||
      `### 🎙️ 直播场次自动复盘（确定性汇总）\n- 场次：${s.title}\n- 主播：${s.anchor_name || '未知'}\n- GMV：${s.gmv} 元\n- 订单：${s.orders}\n- 千次展现成交 (GPM)：${s.gpm} 元`
    const modelName = llmOutcome?.model || 'rule-engine-fallback'

    if (replyText) {
      const { rows: convRows } = await pool.query(
        `INSERT INTO ai_conversations (user_id, title, model_name, status)
         VALUES ($1, $2, $3, 'active') RETURNING id`,
        [ownerUserId, reviewTitle, modelName]
      ).catch(() => ({ rows: [] as any[] }))

      if (convRows.length > 0) {
        await pool.query(
          `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'assistant', $2)`,
          [convRows[0].id, replyText]
        ).catch(() => { })
      }
    }
  }
}
