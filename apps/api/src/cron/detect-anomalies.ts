import { getPool, type DbExecutor } from '../lib/db.js'
import { logger } from '../lib/logger.js'

const JOB_NAME = 'detect-anomalies'

/** 异步发送告警 Webhook 通知 (钉钉/飞书/通用) */
async function sendWebhookNotification(
  webhookUrl: string,
  channelType: string,
  ruleName: string,
  description: string
) {
  try {
    // 触发时间按上海时区展示（容器 TZ=UTC 默认会差 8 小时）
    const text = `【Leyova 告警触发通知】\n规则：${ruleName}\n详情：${description}\n触发时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
    const payload =
      channelType === 'feishu'
        ? { msg_type: 'text', content: { text } }
        : { msgtype: 'text', text: { content: text } }

    await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    })
  } catch (err: any) {
    logger.warn({ err: err?.message, webhookUrl }, '[alert] Webhook delivery failed')
  }
}

/**
 * B8: 写入 24 小时去重的告警事件——按 (租户, 标题, 描述) 维度去重，
 * 未闭环前不重复创建；跨租户的相同告警互不影响。
 */
async function insertDedupAlert(
  pool: ReturnType<typeof getPool>,
  tenantId: number,
  severity: 'critical' | 'warning',
  title: string,
  description: string,
): Promise<boolean> {
  const exist = await pool.query(
    `SELECT 1 FROM alert_events
     WHERE tenant_id = $1
       AND title = $2
       AND description = $3
       AND event_time >= NOW() - INTERVAL '24 hours'
       AND status IN ('pending', 'processing')
     LIMIT 1`,
    [tenantId, title, description],
  )
  if (exist.rows.length > 0) return false
  await pool.query(
    `INSERT INTO alert_events (tenant_id, severity, title, description, event_time, status)
     VALUES ($1, $2, $3, $4, NOW(), 'pending')`,
    [tenantId, severity, title, description],
  )
  return true
}

export async function detectAnomalies(scopeTenantId?: number): Promise<void> {
  const pool = getPool()
  const start = Date.now()
  logger.info({ job: JOB_NAME }, 'Starting anomaly detection and alert rules evaluation')

  try {
    // B8: 按租户维度执行检测，杜绝跨租户数据混算与告警串扰；
    //     Hands 传租户上下文时只跑该租户，定时任务遍历全部业务租户。
    let tenantIds: number[]
    if (Number.isFinite(scopeTenantId as number)) {
      tenantIds = [Number(scopeTenantId)]
    } else {
      const tenantRes = await pool.query<{ tenant_id: number }>(
        `SELECT DISTINCT tenant_id FROM public.dim_shop WHERE tenant_id IS NOT NULL ORDER BY tenant_id`
      )
      tenantIds = tenantRes.rows.map((row) => Number(row.tenant_id))
      if (tenantIds.length === 0) tenantIds = [1]
    }

    let gmvCreated = 0
    let roomCreated = 0
    let ruleAlertsCount = 0
    let chainAlertsCount = 0

    for (const tenantId of tenantIds) {
      const counts = await detectTenantAnomalies(pool, tenantId)
      gmvCreated += counts.gmv
      roomCreated += counts.room
      ruleAlertsCount += counts.rule
      chainAlertsCount += counts.chain
    }

    const elapsed = ((Date.now() - start) / 1000).toFixed(2)
    logger.info(
      {
        job: JOB_NAME,
        elapsed: `${elapsed}s`,
        tenants: tenantIds.length,
        gmvAlertsCreated: gmvCreated,
        roomAlertsCreated: roomCreated,
        ruleAlertsCreated: ruleAlertsCount,
        chainAlertsCreated: chainAlertsCount,
      },
      'Anomaly detection and alert evaluation completed'
    )
  } catch (err) {
    logger.error({ job: JOB_NAME, err }, 'Anomaly detection failed')
    // P2-I9：向上抛出让 pg-boss 真实重试，禁止吞错
    throw err
  }
}

interface TenantAnomalyCounts {
  gmv: number
  room: number
  rule: number
  chain: number
}

/** 单租户内的确定性异常检测（所有 SQL 均带租户条件，告警落库带 tenant_id） */
async function detectTenantAnomalies(
  pool: ReturnType<typeof getPool>,
  tenantId: number
): Promise<TenantAnomalyCounts> {
  const counts: TenantAnomalyCounts = { gmv: 0, room: 0, rule: 0, chain: 0 }

  // 1. GMV 异动检测（今日 GMV 与近 7 日均值偏离 >±50%，仅统计本租户场次）
  const gmvAnomalies = await pool.query(
    `
    WITH scoped AS (
      SELECT ls.gmv, ls.date, ls.status
        FROM public.live_sessions ls
        JOIN public.live_rooms lr ON lr.id = ls.room_id
        JOIN public.dim_shop ds ON ds.id = lr.shop_id
       WHERE ds.tenant_id = $1
    ),
    weekly_avg AS (
      SELECT AVG(gmv) AS avg_gmv FROM scoped
       WHERE date >= CURRENT_DATE - 7 AND date < CURRENT_DATE AND status = 'completed'
    ),
    today_stats AS (
      SELECT COALESCE(SUM(gmv), 0) AS today_gmv FROM scoped
       WHERE date = CURRENT_DATE AND status IN ('live', 'completed')
    )
    SELECT today_gmv, avg_gmv
      FROM today_stats, weekly_avg
     WHERE avg_gmv > 0
       AND (today_gmv < avg_gmv * 0.5 OR today_gmv > avg_gmv * 1.5)
    `,
    [tenantId],
  )

  if (gmvAnomalies.rows.length > 0) {
    const { today_gmv, avg_gmv } = gmvAnomalies.rows[0]
    const deviation = (((parseFloat(today_gmv) - parseFloat(avg_gmv)) / parseFloat(avg_gmv)) * 100).toFixed(1)

    // 去重检查：24 小时内未闭环同租户同名告警严禁重复生成
    const existGmv = await pool.query(
      `SELECT 1 FROM alert_events
       WHERE tenant_id = $1
         AND title = 'GMV 异常波动检测'
         AND event_time >= NOW() - INTERVAL '24 hours'
         AND status IN ('pending', 'processing')
       LIMIT 1`,
      [tenantId],
    )
    if (existGmv.rows.length === 0) {
      await pool.query(
        `INSERT INTO alert_events (tenant_id, severity, title, description, event_time, status)
         VALUES ($1, $2, $3, $4, NOW(), 'pending')`,
        [
          tenantId,
          Math.abs(parseFloat(deviation)) > 50 ? 'critical' : 'warning',
          'GMV 异常波动检测',
          `今日GMV ¥${(parseFloat(today_gmv) / 10000).toFixed(1)}万，较7日均值偏差 ${deviation}%`,
        ]
      )
      counts.gmv++
      logger.warn(
        { job: JOB_NAME, tenantId, deviation: `${deviation}%`, today_gmv, avg_gmv },
        'GMV anomaly detected'
      )
    }
  }

  // 2. 低活动直播间检测（本租户 3 天无开播记录）
  const lowActivity = await pool.query(
    `
    SELECT lr.id, lr.name
      FROM public.live_rooms lr
      JOIN public.dim_shop ds ON ds.id = lr.shop_id
     WHERE ds.tenant_id = $1
       AND NOT EXISTS (
         SELECT 1
           FROM public.live_sessions ls2
           JOIN public.live_rooms lr2 ON lr2.id = ls2.room_id
           JOIN public.dim_shop ds2 ON ds2.id = lr2.shop_id
          WHERE ds2.tenant_id = $1
            AND ls2.date >= CURRENT_DATE - 3
            AND ls2.room_id = lr.id
       )
    `,
    [tenantId],
  )

  for (const room of lowActivity.rows) {
    // 去重检查：24 小时内同租户同一直播间无活动告警不重复生成
    const existRoom = await pool.query(
      `SELECT 1 FROM alert_events
       WHERE tenant_id = $1
         AND title = '直播间无活动'
         AND description LIKE $2
         AND event_time >= NOW() - INTERVAL '24 hours'
         AND status IN ('pending', 'processing')
       LIMIT 1`,
      [tenantId, `%${room.name}%`],
    )
    if (existRoom.rows.length === 0) {
      await pool.query(
        `INSERT INTO alert_events (tenant_id, severity, title, description, event_time, status)
         VALUES ($1, 'warning', $2, $3, NOW(), 'pending')`,
        [tenantId, '直播间无活动', `直播间"${room.name}"近3天无开播记录`],
      )
      counts.room++
    }
  }

  // 3. 动态评测已启用的 alert_rules 自定义告警规则（仅本租户规则）
  const enabledRules = await pool.query(
    `
    SELECT id, name, metric, condition, threshold, notify_channels, severity
      FROM public.alert_rules
     WHERE enabled = true AND tenant_id = $1
    `,
    [tenantId],
  )

  for (const rule of enabledRules.rows) {
    let triggered = false
    let triggerDesc = ''
    // 能定位到具体场次的规则（如单场 GMV 门槛）显式挂 session_id，便于盯盘按场次过滤
    let triggerSessionId: number | null = null

    if (rule.metric === 'refund_rate') {
      const refRes = await pool.query(
        `
        SELECT COALESCE(SUM(f.refund_amount), 0) AS total_refund, COALESCE(SUM(f.gmv), 0) AS total_gmv
          FROM public.fact_trade_daily f
          JOIN public.dim_shop ds ON ds.id = f.shop_id AND ds.tenant_id = $1
          JOIN public.platform_caliber_config pcc
            ON pcc.platform_code = f.platform_code
           AND pcc.metric_code = 'gmv'
           AND pcc.is_default = true
         WHERE f.biz_date = CURRENT_DATE
           AND f.amount_type = pcc.amount_type  -- P0-B-2: fail-closed
        `,
        [tenantId],
      )
      const refGmv = parseFloat(refRes.rows[0]?.total_gmv || 0)
      const refAmount = parseFloat(refRes.rows[0]?.total_refund || 0)
      if (refGmv > 0) {
        const curRate = refAmount / refGmv
        if (rule.condition === 'gt' && curRate > parseFloat(rule.threshold)) {
          triggered = true
          triggerDesc = `今日全店退款率 ${(curRate * 100).toFixed(1)}% 超过预警阈值 ${(parseFloat(rule.threshold) * 100).toFixed(1)}%`
        }
      }
    } else if (rule.metric === 'gmv') {
      // M5: 去重从「按规则名」细化为「按 (规则名, 场次)」——同规则不同场次各自可告警，
      //     已告警场次 24h 内不重复；首轮指首场、后续运行可覆盖到其余低 GMV 场次。
      const gmvRes = await pool.query(
        `
        SELECT ls.id, ls.title, ls.gmv
          FROM public.live_sessions ls
          JOIN public.live_rooms lr ON lr.id = ls.room_id
          JOIN public.dim_shop ds ON ds.id = lr.shop_id
         WHERE ds.tenant_id = $1
           AND ls.date = CURRENT_DATE
           AND ls.status = 'completed'
           AND ls.gmv < $2
           AND NOT EXISTS (
             SELECT 1 FROM public.alert_events ae
              WHERE ae.title = $3
                AND ae.session_id = ls.id
                AND ae.status IN ('pending', 'processing')
                AND ae.event_time >= NOW() - INTERVAL '24 hours'
           )
         ORDER BY ls.gmv ASC LIMIT 1
        `,
        [tenantId, rule.threshold, rule.name],
      )
      if (gmvRes.rows.length > 0 && rule.condition === 'lt') {
        triggered = true
        triggerSessionId = Number(gmvRes.rows[0].id)
        triggerDesc = `场次 "${gmvRes.rows[0].title}" GMV ¥${gmvRes.rows[0].gmv} 低于预警门槛 ¥${rule.threshold}`
      }
    } else if (rule.metric === 'data_upload') {
      const upRes = await pool.query(
        `SELECT count(*)::int as cnt
           FROM public.data_uploads
          WHERE business_date = CURRENT_DATE AND status = 'completed' AND tenant_id = $1`,
        [tenantId],
      )
      if (Number(upRes.rows[0]?.cnt || 0) === 0 && rule.condition === 'eq' && parseFloat(rule.threshold) === 0) {
        triggered = true
        triggerDesc = `今日截至当前尚未检测到任何已完成的数据上传记录`
      }
    }

    if (triggered) {
      // M5: 去重键含 session_id——场次级告警按场次独立去重，无场次的全局告警按规则名去重
      const existRule = await pool.query(
        `SELECT 1 FROM alert_events
         WHERE tenant_id = $1
           AND title = $2
           AND session_id IS NOT DISTINCT FROM $3
           AND event_time >= NOW() - INTERVAL '24 hours'
           AND status IN ('pending', 'processing')
         LIMIT 1`,
        [tenantId, rule.name, triggerSessionId],
      )
      if (existRule.rows.length === 0) {
        await pool.query(
          `INSERT INTO alert_events (tenant_id, severity, title, description, event_time, status, session_id)
           VALUES ($1, $2, $3, $4, NOW(), 'pending', $5)`,
          [
            tenantId,
            rule.severity === '严重' ? 'critical' : 'warning',
            rule.name,
            triggerDesc,
            triggerSessionId,
          ]
        )

        // 刷新规则最后触发时间
        await pool.query(`UPDATE public.alert_rules SET last_triggered_at = NOW() WHERE id = $1`, [rule.id])
        counts.rule++

        // 触发已绑定的 Webhook 外部通知
        const channels = Array.isArray(rule.notify_channels) ? rule.notify_channels : []
        for (const ch of channels) {
          if (ch?.webhookUrl) {
            sendWebhookNotification(ch.webhookUrl, ch.type || 'dingtalk', rule.name, triggerDesc).catch(() => {})
          }
        }
      }
    }
  }

  // 4. 核心业务链 SLA 与库存风控巡检（低库存 / 48h发货24h揽收违约 / 售后审单倒计时临期）
  //    B8: 一律经 dim_shop 按租户过滤，无法归属店铺的行按 fail-closed 跳过。

  // 4a. 低库存预警（available_qty < safety_stock）
  const lowStockRes = await pool.query(
    `
    SELECT p.sku_code, p.product_name, s.warehouse_name, s.available_qty, s.safety_stock
      FROM public.fact_inventory_stock s
      JOIN public.dim_shop ds ON ds.id = s.shop_id AND ds.tenant_id = $1
      JOIN public.dim_product p ON p.id = s.product_id
     WHERE p.status = 'active' AND s.available_qty < s.safety_stock
     ORDER BY (s.safety_stock - s.available_qty) DESC
     LIMIT 10
    `,
    [tenantId],
  )
  for (const row of lowStockRes.rows) {
    const desc = `SKU "${row.sku_code}"（${row.product_name}，${row.warehouse_name}）可用库存 ${row.available_qty} 低于安全库存阈值 ${row.safety_stock}`
    if (await insertDedupAlert(pool, tenantId, Number(row.available_qty) <= 5 ? 'critical' : 'warning', '全渠道低库存预警', desc)) {
      counts.chain++
    }
  }

  // 4b. 刷新动态超时运单状态（全量事实表状态刷新）并按租户触发违约预警
  await pool.query(`
    UPDATE fact_fulfillment_waybill
    SET is_ship_delayed = CASE WHEN shipped_at IS NULL AND NOW() > ship_deadline_at THEN true ELSE is_ship_delayed END,
        is_fake_ship_risk = CASE WHEN shipped_at IS NOT NULL AND pickup_at IS NULL AND NOW() - shipped_at > INTERVAL '24 hours' THEN true ELSE is_fake_ship_risk END,
        updated_at = NOW()
    WHERE fulfillment_status IN ('pending_ship', 'shipped_no_pickup')
      AND ((shipped_at IS NULL AND NOW() > ship_deadline_at AND is_ship_delayed = false)
        OR (shipped_at IS NOT NULL AND pickup_at IS NULL AND NOW() - shipped_at > INTERVAL '24 hours' AND is_fake_ship_risk = false))
  `)
  const slaRiskRes = await pool.query(
    `
    SELECT w.platform_code, w.order_no, w.estimated_penalty_amount, w.sla_risk_reason, w.is_fake_ship_risk
      FROM public.fact_fulfillment_waybill w
      JOIN public.dim_shop ds ON ds.id = w.shop_id AND ds.tenant_id = $1
     WHERE w.fulfillment_status IN ('pending_ship', 'shipped_no_pickup')
       AND (w.is_ship_delayed = true OR w.is_fake_ship_risk = true)
     ORDER BY w.estimated_penalty_amount DESC
     LIMIT 10
    `,
    [tenantId],
  )
  for (const w of slaRiskRes.rows) {
    const title = w.is_fake_ship_risk ? '24h无揽收虚假发货风控' : '48h履约延迟发货预警'
    const desc = `平台[${w.platform_code}]订单 ${w.order_no}：${w.sla_risk_reason || title}（预估赔付 ¥${w.estimated_penalty_amount}）`
    if (await insertDedupAlert(pool, tenantId, 'critical', title, desc)) {
      counts.chain++
    }
  }

  // 4c. 售后工单自审倒计时临期预警（剩余不足 6 小时）
  const afterSaleRes = await pool.query(
    `
    SELECT t.ticket_no, t.platform_code, t.refund_type, t.refund_amount,
           ROUND(EXTRACT(EPOCH FROM (t.audit_deadline_at - NOW())) / 3600.0, 1) AS rem_hours
      FROM public.fact_after_sale_tickets t
      JOIN public.dim_shop ds ON ds.id = t.shop_id AND ds.tenant_id = $1
     WHERE t.ticket_status IN ('pending_audit', 'waiting_return')
       AND t.audit_deadline_at IS NOT NULL
       AND t.audit_deadline_at <= NOW() + INTERVAL '6 hours'
     ORDER BY t.audit_deadline_at ASC
     LIMIT 10
    `,
    [tenantId],
  )
  for (const t of afterSaleRes.rows) {
    const desc = `售后工单 ${t.ticket_no}（${t.platform_code} / ¥${t.refund_amount}）距离平台自动同意截点仅余 ${t.rem_hours} 小时`
    if (await insertDedupAlert(pool, tenantId, Number(t.rem_hours) <= 2 ? 'critical' : 'warning', '售后审单超时预警', desc)) {
      counts.chain++
    }
  }

  return counts
}
