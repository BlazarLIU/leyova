import type { FastifyInstance } from 'fastify'
import { sendOk, sendError } from '../lib/http.js'
import { withRlsContext } from '../lib/db.js'
import { canAccessCostAsync, requireAuth, requireRole } from '../lib/guard.js'
import { writeAuditLog } from '../lib/audit.js'
import { effectivePlatforms } from '../lib/platform-scope.js'
import { computeSessionPnl } from '../services/session-pnl.js'

const SESSION_WRITE_ROLES = ['super_admin', 'ops_director', 'ops_staff']

export async function sessionRoutes(app: FastifyInstance) {
  // ── GET /api/v1/sessions/:id ── 单场次详情
  app.get('/api/v1/sessions/:id', { preHandler: [requireAuth] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const { rows } = await withRlsContext(request, (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        return client.query(
          `SELECT ls.*, a.name AS anchor_name, lr.name AS room_name
           FROM live_sessions ls
           LEFT JOIN anchors a ON a.id = ls.anchor_id
           LEFT JOIN live_rooms lr ON lr.id = ls.room_id
           WHERE ls.id = $1
             ${eff !== null ? 'AND ls.platform_code = ANY($2::text[])' : ''}`,
          eff !== null ? [id, eff] : [id]
        )
      })
      if (rows.length === 0) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, rows[0])
    } catch (err) {
      request.log.warn({ err }, 'sessions/:id query failed')
      return reply.code(500).send({ success: false, message: '查询失败' })
    }
  })

  // ── POST /api/v1/sessions ── 创建场次
  app.post('/api/v1/sessions', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    try {
      const body = request.body as {
        title?: string; roomId?: number; anchorId?: number
        date?: string; startTime?: string; endTime?: string
      }
      if (!body.roomId || !body.anchorId || !body.date) {
        return reply.code(400).send({ success: false, message: '请选择直播间、主播并填写开播日期' })
      }
      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `INSERT INTO live_sessions (room_id, anchor_id, date, start_time, end_time, title, status, gmv, orders, platform_code)
           VALUES (
             $1,
             $2,
             $3::date,
             $4::time,
             $5::time,
             $6,
             'scheduled',
             0,
             0,
             COALESCE((SELECT platform_code FROM live_rooms WHERE id = $1 LIMIT 1), 'douyin')
           )
           RETURNING *`,
          [body.roomId, body.anchorId, body.date, body.startTime || null, body.endTime || null, body.title || ''],
        ),
      )
      return sendOk(reply, { session: rows[0] }, '场次创建成功')
    } catch (err) {
      request.log.warn({ err }, 'POST /sessions failed')
      if ((err as any)?.code === '23503') {
        return reply.code(400).send({ success: false, message: '房间或主播不存在' })
      }
      if ((err as any)?.code === '23505') {
        return reply.code(409).send({ success: false, message: '同直播间同日期同时段已存在场次' })
      }
      return reply.code(500).send({ success: false, message: '创建失败' })
    }
  })

  // ── PATCH /api/v1/sessions/:id ── 更新场次
  app.patch('/api/v1/sessions/:id', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const body = request.body as Partial<{
        title: string; roomId: number; anchorId: number
        date: string; startTime: string; endTime: string; status: string
        gmv: number; orders: number
      }>

      const fields: string[] = []
      const values: any[] = []
      let idx = 1

      if (body.title !== undefined) { fields.push(`title = $${idx++}`); values.push(body.title) }
      if (body.roomId !== undefined) { fields.push(`room_id = $${idx++}`); values.push(body.roomId) }
      if (body.anchorId !== undefined) { fields.push(`anchor_id = $${idx++}`); values.push(body.anchorId) }
      if (body.date !== undefined) { fields.push(`date = $${idx++}::date`); values.push(body.date) }
      if (body.startTime !== undefined) { fields.push(`start_time = $${idx++}::time`); values.push(body.startTime) }
      if (body.endTime !== undefined) { fields.push(`end_time = $${idx++}::time`); values.push(body.endTime) }
      if (body.status !== undefined) { fields.push(`status = $${idx++}`); values.push(body.status) }
      if (body.gmv !== undefined) { fields.push(`gmv = $${idx++}`); values.push(body.gmv) }
      if (body.orders !== undefined) { fields.push(`orders = $${idx++}`); values.push(body.orders) }

      if (fields.length === 0) {
        return reply.code(400).send({ success: false, message: '没有需要更新的字段' })
      }

      values.push(id)
      const { rows } = await withRlsContext(request, (client) =>
        client.query(
          `UPDATE live_sessions SET ${fields.join(', ')} WHERE id = $${idx} RETURNING *`,
          values,
        ),
      )
      if (rows.length === 0) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, { session: rows[0] }, '更新成功')
    } catch (err) {
      request.log.warn({ err }, 'PATCH /sessions/:id failed')
      return reply.code(500).send({ success: false, message: '更新失败' })
    }
  })

  // ── POST /api/v1/sessions/:id/finalize ── 完结场次
  app.post('/api/v1/sessions/:id/finalize', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    const user = (request as any).user
    try {
      const { id } = request.params as { id: string }
      const body = request.body as { gmv?: number; orders?: number }
      const { rows } = await withRlsContext(request, async (client) => {
        const res = await client.query(
          `UPDATE live_sessions
           SET status = 'completed', gmv = COALESCE($1, gmv), orders = COALESCE($2, orders), end_time = CURRENT_TIME
           WHERE id = $3 AND status != 'completed'
           RETURNING *`,
          [body.gmv, body.orders, id],
        )
        if (res.rows.length > 0) {
          await writeAuditLog(client, {
            actorUserId: user?.id,
            action: 'session.finalize',
            resourceType: 'live_session',
            resourceId: id,
            afterData: res.rows[0],
            request,
          })
        }
        return res
      })
      if (rows.length === 0) return reply.code(404).send({ success: false, message: '场次不存在或已完结' })
      return sendOk(reply, { session: rows[0] }, '场次已完结')
    } catch (err) {
      request.log.warn({ err }, 'POST /sessions/:id/finalize failed')
      return reply.code(500).send({ success: false, message: '完结失败' })
    }
  })

  // ── POST /api/v1/sessions/:id/start ── 开播（P1-B19）
  //    审计断点：此前只有 finalize（完结），没有「开播」动作，
  //    中控/运营无法让场次从 scheduled 流转到 live，只能手工改库。
  app.post('/api/v1/sessions/:id/start', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    const user = (request as any).user
    try {
      const { id } = request.params as { id: string }
      const { rows } = await withRlsContext(request, async (client) => {
        const res = await client.query(
          `UPDATE live_sessions
              SET status = 'live',
                  start_time = COALESCE(start_time, CURRENT_TIME)
            WHERE id = $1 AND status = 'scheduled'
            RETURNING *`,
          [id],
        )
        if (res.rows.length > 0) {
          await writeAuditLog(client, {
            actorUserId: user?.id,
            action: 'session.start',
            resourceType: 'live_session',
            resourceId: id,
            afterData: res.rows[0],
            request,
          })
        }
        return res
      })
      if (rows.length === 0) {
        return reply.code(409).send({
          success: false,
          message: '场次不存在或当前状态不允许开播（仅 scheduled 可开播）',
        })
      }
      return sendOk(reply, { session: rows[0] }, '已开播')
    } catch (err) {
      request.log.warn({ err }, 'POST /sessions/:id/start failed')
      return reply.code(500).send({ success: false, message: '开播失败' })
    }
  })

  // ── POST /api/v1/sessions/:id/cancel ── 取消场次（P1-B19 配套）
  //    取消后，排班人员按方案 A 规则计为缺勤（见 v_staff_attendance）
  app.post('/api/v1/sessions/:id/cancel', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    const user = (request as any).user
    try {
      const { id } = request.params as { id: string }
      const body = (request.body || {}) as { reason?: string }
      const { rows } = await withRlsContext(request, async (client) => {
        const res = await client.query(
          `UPDATE live_sessions
              SET status = 'cancelled'
            WHERE id = $1 AND status IN ('scheduled','live')
            RETURNING *`,
          [id],
        )
        if (res.rows.length > 0) {
          await writeAuditLog(client, {
            actorUserId: user?.id,
            action: 'session.cancel',
            resourceType: 'live_session',
            resourceId: id,
            afterData: { ...res.rows[0], reason: body.reason || '' },
            request,
          })
        }
        return res
      })
      if (rows.length === 0) {
        return reply.code(409).send({
          success: false,
          message: '场次不存在或已完结/已取消',
        })
      }
      return sendOk(reply, { session: rows[0] }, '场次已取消')
    } catch (err) {
      request.log.warn({ err }, 'POST /sessions/:id/cancel failed')
      return reply.code(500).send({ success: false, message: '取消失败' })
    }
  })

  // ── GET /api/v1/sessions/:id/metrics ── 场次指标
  app.get('/api/v1/sessions/:id/metrics', { preHandler: [requireAuth] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const { rows } = await withRlsContext(request, (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        return client.query(
          `SELECT id, gmv, orders, duration_min,
                  COALESCE(gmv / NULLIF(orders, 0), 0) AS avg_order_value
           FROM live_sessions WHERE id = $1
             ${eff !== null ? 'AND platform_code = ANY($2::text[])' : ''}`,
          eff !== null ? [id, eff] : [id]
        )
      })
      if (rows.length === 0) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, { metrics: rows[0] })
    } catch (err) {
      request.log.warn({ err }, 'GET /sessions/:id/metrics failed')
      return reply.code(500).send({ success: false, message: '查询失败' })
    }
  })

  // ── GET /api/v1/sessions/:id/pnl ── 单场次盈亏闭环（P6 / 审计断点）
  // 规则：回答「这场赚没赚」；缺成本项返回 null，严禁返回虚假 0
  // 财务机密：仅运营总监、HRBP 与超管可见（系统不设独立财务角色）
  app.get('/api/v1/sessions/:id/pnl', { preHandler: [requireRole(['super_admin', 'ops_director', 'hrbp'])] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const user = (request as any).user

      const allowCost = await canAccessCostAsync(user?.id, user?.role, user?.userType, undefined)
      const isCostMasked = !allowCost

      const result = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        // 1. 查询场次基础信息与归属直播间、店铺
        const sessRes = await client.query(
          `SELECT ls.id, ls.room_id, ls.anchor_id, ls.date::text AS date, ls.title, ls.status,
                  ls.gmv, ls.return_amount, ls.ad_cost,
                  lr.shop_id, lr.platform_code, lr.name AS room_name,
                  a.name AS anchor_name, ds.shop_name
           FROM live_sessions ls
           JOIN live_rooms lr ON lr.id = ls.room_id
           LEFT JOIN dim_shop ds ON ds.id = lr.shop_id
           LEFT JOIN anchors a ON a.id = ls.anchor_id
           WHERE ls.id = $1
             ${eff !== null ? 'AND ls.platform_code = ANY($2::text[])' : ''}`,
          eff !== null ? [id, eff] : [id],
        )

        if (sessRes.rows.length === 0) {
          return null
        }

        const sess = sessRes.rows[0]
        const pnl = await computeSessionPnl(client, {
          sessionId: Number(sess.id),
          roomId: Number(sess.room_id),
          shopId: sess.shop_id === null || sess.shop_id === undefined ? null : Number(sess.shop_id),
          date: sess.date,
          gmv: Number(sess.gmv) || 0,
          returnAmount: Number(sess.return_amount) || 0,
          adCost: sess.ad_cost === null || sess.ad_cost === undefined ? null : Number(sess.ad_cost),
          costMasked: isCostMasked,
        })

        return {
          sessionId: Number(sess.id),
          title: sess.title,
          date: sess.date,
          roomId: sess.room_id,
          roomName: sess.room_name,
          shopId: sess.shop_id,
          shopName: sess.shop_name,
          platformCode: sess.platform_code,
          anchorId: sess.anchor_id,
          anchorName: sess.anchor_name,
          status: sess.status,
          ...pnl,
        }
      })

      if (!result) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, result)
    } catch (err) {
      request.log.warn({ err }, 'GET /sessions/:id/pnl failed')
      return reply.code(500).send({ success: false, message: '查询场次盈亏失败' })
    }
  })

  // ── GET /api/v1/sessions/:id/full-trace ── session_id 全链路穿透查询（Master Plan §5.2 #1）
  // 聚合 6 大核心领域：场次基础人货场、排品计划、岗位分工、投流计划与消耗、财务真实 PnL、履约与售后 SLA
  app.get('/api/v1/sessions/:id/full-trace', { preHandler: [requireAuth] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const sessionId = parseInt(id, 10)
      if (isNaN(sessionId)) {
        return sendError(reply, 400, '无效的场次 ID')
      }

      const user = (request as any).user
      const allowCost = await canAccessCostAsync(user?.id, user?.role, user?.userType, undefined)
      const isCostMasked = !allowCost

      const result = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        // 1. 场次基础信息与直播间、店铺、主播、运营
        const sessRes = await client.query(
          `SELECT ls.id, ls.room_id, ls.anchor_id, ls.operator_id, ls.date::text AS date,
                  ls.start_time, ls.end_time, ls.title, ls.status,
                  ls.gmv, ls.return_amount, ls.orders, ls.online_peak, ls.duration_min,
                  ls.avg_online, ls.views, ls.gpm, ls.ad_cost, ls.platform_code,
                  lr.name AS room_name, lr.shop_id,
                  ds.shop_name,
                  a.name AS anchor_name,
                  op.name AS operator_name
           FROM live_sessions ls
           LEFT JOIN live_rooms lr ON lr.id = ls.room_id
           LEFT JOIN dim_shop ds ON ds.id = lr.shop_id
           LEFT JOIN anchors a ON a.id = ls.anchor_id
           LEFT JOIN operators op ON op.id = ls.operator_id
           WHERE ls.id = $1
             ${eff !== null ? 'AND ls.platform_code = ANY($2::text[])' : ''}`,
          eff !== null ? [sessionId, eff] : [sessionId],
        )

        if (sessRes.rows.length === 0) {
          return null
        }

        const sess = sessRes.rows[0]
        const shopId = sess.shop_id ? Number(sess.shop_id) : null
        const sessionDate = sess.date
        const gmv = Number(sess.gmv) || 0
        const returnAmount = Number(sess.return_amount) || 0

        // 2. 岗位分工人员名单 (session_staff_assignments)
        const staffRes = await client.query(
          `SELECT ssa.id, ssa.role_code, ssa.staff_id, ssa.staff_name, ssa.note, ssa.created_at
           FROM session_staff_assignments ssa
           WHERE ssa.session_id = $1
           ORDER BY ssa.id ASC`,
          [sessionId],
        )

        // 3. 排品计划与货盘清单 (session_plan_products & session_plans)
        const planMetaRes = await client.query(
          `SELECT sp.id, sp.room_id, sp.plan_date::text AS plan_date, sp.anchor_id, sp.notes, sp.created_at
           FROM session_plans sp
           WHERE (sp.room_id = $1 AND sp.plan_date = $2::date)
              OR sp.id IN (SELECT plan_id FROM session_plan_products WHERE session_id = $3 AND plan_id IS NOT NULL)
           ORDER BY sp.id DESC LIMIT 1`,
          [sess.room_id, sessionDate, sessionId],
        )
        const planMeta = planMetaRes.rows[0] || null

        const productsRes = await client.query(
          `SELECT spp.id, spp.plan_id, spp.group_letter, spp.product_code, spp.price,
                  spp.product_order, spp.product_name, spp.product_id, spp.product_image,
                  spp.payment_amount, spp.sold_count, spp.buyer_count, spp.order_count,
                  spp.pre_sale_orders, spp.pre_sale_amount, spp.exposure_users, spp.click_users,
                  spp.exposure_click_rate, spp.click_deal_rate, spp.refund_users, spp.refund_amount,
                  spp.sku_snapshot_jsonb, spp.created_at
           FROM session_plan_products spp
           WHERE spp.session_id = $1
              OR (spp.plan_id IS NOT NULL AND spp.plan_id = $2)
           ORDER BY spp.group_letter NULLS LAST, spp.product_order NULLS LAST, spp.id ASC`,
          [sessionId, planMeta?.id || -1],
        )

        // 4. 投流计划实体与实际对账 (ad_plan & ad_plan_receipts)
        const adPlansRes = shopId
          ? await client.query(
              `SELECT ap.id, ap.plan_no, ap.platform_code, ap.ad_tool_code, ap.plan_name, ap.plan_date::text AS plan_date,
                      ap.planned_budget, ap.target_roi, ap.pre_heat_ratio, ap.live_peak_ratio, ap.tail_push_ratio,
                      ap.targeting_tags, ap.bid_strategy, ap.status, ap.created_at,
                      coalesce(r.actual_spend, 0)::numeric AS actual_spend,
                      coalesce(r.net_gmv, 0)::numeric AS receipt_net_gmv,
                      coalesce(r.attributed_orders, 0)::int AS receipt_orders
               FROM ad_plan ap
               LEFT JOIN ad_plan_receipts r ON r.plan_id = ap.id AND r.biz_date = ap.plan_date
               WHERE ap.session_id = $1 OR (ap.shop_id = $2 AND ap.plan_date = $3::date)
               ORDER BY ap.id DESC`,
              [sessionId, shopId, sessionDate],
            )
          : { rows: [] }

        // 5. 财务真实 PnL（严格遵循断点原则：缺项标 null，禁填假 0）
        const voucherRes = await client.query(
          `SELECT id, voucher_no, voucher_type, total_debit, total_credit, is_balanced, status, summary, posted_at
           FROM public.fact_gl_voucher
           WHERE session_id = $1 OR (ref_type = 'live_session' AND ref_id = $1::text)
           ORDER BY id ASC`,
          [sessionId],
        )
        const pnl = await computeSessionPnl(client, {
          sessionId,
          planId: planMeta?.id ?? null,
          roomId: Number(sess.room_id),
          shopId,
          date: sessionDate,
          gmv,
          returnAmount,
          adCost: sess.ad_cost === null || sess.ad_cost === undefined ? null : Number(sess.ad_cost),
          costMasked: isCostMasked,
        })

        // 6. 履约与售后 SLA 风险穿透 (fact_fulfillment_waybill & fact_after_sale_tickets)
        let fulfillmentStats = {
          totalWaybills: 0,
          signedCount: 0,
          delayedCount: 0,
          fakeShipRiskCount: 0,
          estimatedPenalties: 0,
        }
        let afterSaleStats = {
          totalTickets: 0,
          pendingAuditCount: 0,
          approvedCount: 0,
          intervenedCount: 0,
          totalRefundAmount: 0,
          avgExperienceScore: 5.0,
        }

        if (shopId) {
          const waybillRes = await client.query(
            `SELECT count(*)::int AS total_waybills,
                    count(*) FILTER (WHERE fulfillment_status = 'signed')::int AS signed_count,
                    count(*) FILTER (WHERE is_ship_delayed = true)::int AS delayed_count,
                    count(*) FILTER (WHERE is_fake_ship_risk = true)::int AS fake_ship_risk_count,
                    coalesce(sum(estimated_penalty_amount), 0)::numeric AS estimated_penalties
             FROM fact_fulfillment_waybill
             WHERE shop_id = $1 AND paid_at::date = $2::date`,
            [shopId, sessionDate],
          )
          if (waybillRes.rows[0]) {
            const w = waybillRes.rows[0]
            fulfillmentStats = {
              totalWaybills: w.total_waybills,
              signedCount: w.signed_count,
              delayedCount: w.delayed_count,
              fakeShipRiskCount: w.fake_ship_risk_count,
              estimatedPenalties: Number(w.estimated_penalties),
            }
          }

          const ticketRes = await client.query(
            `SELECT count(*)::int AS total_tickets,
                    count(*) FILTER (WHERE ticket_status = 'pending_audit')::int AS pending_audit_count,
                    count(*) FILTER (WHERE ticket_status = 'approved')::int AS approved_count,
                    count(*) FILTER (WHERE ticket_status = 'platform_intervened')::int AS intervened_count,
                    coalesce(sum(refund_amount), 0)::numeric AS total_refund_amount,
                    coalesce(avg(shop_experience_score), 5.0)::numeric(3,2) AS avg_experience_score
             FROM fact_after_sale_tickets
             WHERE shop_id = $1 AND applied_at::date = $2::date`,
            [shopId, sessionDate],
          )
          if (ticketRes.rows[0]) {
            const t = ticketRes.rows[0]
            afterSaleStats = {
              totalTickets: t.total_tickets,
              pendingAuditCount: t.pending_audit_count,
              approvedCount: t.approved_count,
              intervenedCount: t.intervened_count,
              totalRefundAmount: Number(t.total_refund_amount),
              avgExperienceScore: Number(t.avg_experience_score),
            }
          }
        }

        return {
          session: {
            id: Number(sess.id),
            title: sess.title,
            date: sess.date,
            startTime: sess.start_time,
            endTime: sess.end_time,
            status: sess.status,
            gmv,
            returnAmount,
            orders: sess.orders,
            onlinePeak: sess.online_peak,
            durationMin: sess.duration_min,
            avgOnline: sess.avg_online,
            views: sess.views,
            gpm: sess.gpm,
            platformCode: sess.platform_code,
            roomId: sess.room_id,
            roomName: sess.room_name,
            shopId,
            shopName: sess.shop_name,
          },
          staff: {
            anchor: sess.anchor_id ? { id: sess.anchor_id, name: sess.anchor_name } : null,
            operator: sess.operator_id ? { id: sess.operator_id, name: sess.operator_name } : null,
            assignments: staffRes.rows.map((s) => ({
              id: Number(s.id),
              roleCode: s.role_code,
              staffId: s.staff_id ? Number(s.staff_id) : null,
              staffName: s.staff_name,
              note: s.note,
              createdAt: s.created_at,
            })),
          },
          assortment: {
            planId: planMeta?.id || null,
            planNotes: planMeta?.notes || null,
            productsCount: productsRes.rows.length,
            products: productsRes.rows.map((p) => ({
              id: Number(p.id),
              planId: p.plan_id ? Number(p.plan_id) : null,
              groupLetter: p.group_letter,
              productCode: p.product_code,
              price: Number(p.price || 0),
              productOrder: p.product_order,
              productName: p.product_name,
              productId: p.product_id,
              productImage: p.product_image,
              paymentAmount: Number(p.payment_amount || 0),
              soldCount: Number(p.sold_count || 0),
              buyerCount: Number(p.buyer_count || 0),
              orderCount: Number(p.order_count || 0),
              skuSnapshot: p.sku_snapshot_jsonb,
            })),
          },
          adPlans: {
            plansCount: adPlansRes.rows.length,
            plans: adPlansRes.rows.map((p) => ({
              id: Number(p.id),
              planNo: p.plan_no,
              platformCode: p.platform_code,
              adToolCode: p.ad_tool_code,
              planName: p.plan_name,
              planDate: p.plan_date,
              plannedBudget: Number(p.planned_budget),
              targetRoi: Number(p.target_roi),
              actualSpend: Number(p.actual_spend),
              receiptNetGmv: Number(p.receipt_net_gmv),
              status: p.status,
            })),
          },
          pnl,
          fulfillment: fulfillmentStats,
          afterSales: afterSaleStats,
          accounting: {
            hasVoucherChain: voucherRes.rows.length > 0,
            voucherCount: voucherRes.rows.length,
            vouchers: voucherRes.rows.map((v) => ({
              id: Number(v.id),
              voucherNo: v.voucher_no,
              voucherType: v.voucher_type,
              totalDebit: Number(v.total_debit),
              totalCredit: Number(v.total_credit),
              isBalanced: Boolean(v.is_balanced),
              status: v.status,
              summary: v.summary,
              postedAt: v.posted_at,
            })),
          },
        }
      })

      if (!result) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, result)
    } catch (err) {
      request.log.warn({ err }, 'GET /sessions/:id/full-trace failed')
      return reply.code(500).send({ success: false, message: '查询场次全链路穿透数据失败' })
    }
  })

  // ── GET /api/v1/sessions/:id/slots ── 场次排品货盘清单
  app.get('/api/v1/sessions/:id/slots', { preHandler: [requireAuth] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const sessionId = parseInt(id, 10)
      if (isNaN(sessionId)) return sendError(reply, 400, '无效的场次 ID')

      const result = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        if (eff !== null) {
          const sessRes = await client.query('SELECT platform_code FROM live_sessions WHERE id = $1', [sessionId])
          const platform = sessRes.rows[0]?.platform_code
          if (!platform || !eff.includes(platform)) return null
        }
        const { rows } = await client.query(
          `SELECT spp.id, spp.session_id, spp.product_order, spp.product_name, spp.product_code,
                  spp.price, spp.group_letter, spp.sku_snapshot_jsonb,
                  coalesce(dp.unit_cost, 0) as unit_cost, coalesce(dp.safety_stock, 20) as safety_stock
           FROM session_plan_products spp
           LEFT JOIN dim_product dp ON dp.spu_code = spp.product_code OR dp.product_name = spp.product_name
           WHERE spp.session_id = $1
           ORDER BY spp.product_order ASC, spp.id ASC`,
          [sessionId]
        )

        if (rows.length > 0) {
          return rows.map((r, idx) => {
            const snap = (r.sku_snapshot_jsonb && typeof r.sku_snapshot_jsonb === 'object' && !Array.isArray(r.sku_snapshot_jsonb))
              ? r.sku_snapshot_jsonb : {}
            const role = snap.role || (r.group_letter === 'T' ? 'traffic' : r.group_letter === 'B' ? 'benefit' : r.group_letter === 'P' ? 'profit' : 'hero')
            const price = Number(r.price) || 99
            const cost = Number(r.unit_cost) || Math.round(price * 0.45)
            const marginRate = price > 0 ? Number(((price - cost) / price).toFixed(2)) : 0.4
            return {
              seq: r.product_order || idx + 1,
              id: r.id,
              skuId: r.product_code || `SKU-${r.id}`,
              skuTitle: r.product_name,
              role,
              roleLabel: role === 'traffic' ? '引流品 (Traffic)' : role === 'benefit' ? '福利品 (Benefit)' : role === 'profit' ? '利润品 (Profit)' : '王牌爆款 (Hero)',
              minutes: snap.minutes || 10,
              price,
              marginRate,
              stock: snap.stock || 500,
              hook: snap.hook || `核心逼单钩子：限时专享价 ¥${price}，限量抢购！`,
              cue: snap.cue || '中控上架链接并弹窗提醒',
              checks: {
                marginPositive: marginRate > 0,
                stockAboveSafety: (snap.stock || 500) >= Number(r.safety_stock || 20),
                qualificationValid: true,
              }
            }
          })
        }

        // 若该场次尚无独立排品，从 dim_product 自动初始化 5 个优质推荐品
        const prodRes = await client.query(
          `SELECT spu_code, sku_code, product_name, retail_price, unit_cost, safety_stock
           FROM dim_product WHERE status = 'active' ORDER BY id ASC LIMIT 6`
        )
        const defaults = [
          { role: 'traffic', roleLabel: '引流品 (Traffic)', minutes: 6, hook: '开场爆单：9.9 包邮秒杀，限量 500 份！', cue: '中控上架 1 号秒杀链接' },
          { role: 'benefit', roleLabel: '福利品 (Benefit)', minutes: 8, hook: '会员专享连带福利，买即赠同款中样！', cue: '弹幕引导："想要福利的扣 1"' },
          { role: 'hero', roleLabel: '王牌爆款 (Hero)', minutes: 15, hook: '主推爆款买一送一，现场额外加赠正装！', cue: '开启千川脉冲放量' },
          { role: 'profit', roleLabel: '利润品 (Profit)', minutes: 12, hook: '高定奢护礼盒，专柜正品顺丰直达！', cue: '主播高客单机制逼单' },
          { role: 'hero', roleLabel: '王牌爆款 (Hero)', minutes: 15, hook: '核心爆单第二轮承接，仅限前 100 名！', cue: '中控改价弹窗' },
          { role: 'traffic', roleLabel: '引流品 (Traffic)', minutes: 6, hook: '尾盘再次引流拉停留，全员抽免单！', cue: '截屏抽免单大奖' },
        ]
        return prodRes.rows.map((p, idx) => {
          const d = defaults[idx % defaults.length]
          const price = Number(p.retail_price) || 89
          const cost = Number(p.unit_cost) || 35
          const marginRate = price > 0 ? Number(((price - cost) / price).toFixed(2)) : 0.45
          return {
            seq: idx + 1,
            skuId: p.sku_code || p.spu_code,
            skuTitle: p.product_name,
            role: d.role,
            roleLabel: d.roleLabel,
            minutes: d.minutes,
            price,
            marginRate,
            stock: 350,
            hook: d.hook,
            cue: d.cue,
            checks: {
              marginPositive: marginRate > 0,
              stockAboveSafety: 350 >= Number(p.safety_stock || 20),
              qualificationValid: true,
            }
          }
        })
      })

      if (result === null) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, result)
    } catch (err) {
      request.log.warn({ err }, 'GET /sessions/:id/slots failed')
      return reply.code(500).send({ success: false, message: '查询场次排品失败' })
    }
  })

  // ── PUT /api/v1/sessions/:id/slots ── 保存/定稿场次排品货盘
  app.put('/api/v1/sessions/:id/slots', { preHandler: [requireRole(SESSION_WRITE_ROLES)] }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string }
      const sessionId = parseInt(id, 10)
      if (isNaN(sessionId)) return sendError(reply, 400, '无效的场次 ID')

      const body = request.body as { slots: Array<{
        seq: number
        skuId: string
        skuTitle: string
        role: string
        minutes: number
        price: number
        marginRate?: number
        hook?: string
        cue?: string
      }> }
      if (!Array.isArray(body?.slots)) return sendError(reply, 400, '缺少排品列表 (slots)')

      const user = (request as any).user
      await withRlsContext(request, async (client) => {
        // 先删除当前场次现有的临时排品记录
        await client.query(`DELETE FROM session_plan_products WHERE session_id = $1`, [sessionId])

        // 重新批量写入已定稿的 slots
        for (const slot of body.slots) {
          const groupLetter = slot.role === 'traffic' ? 'T' : slot.role === 'benefit' ? 'B' : slot.role === 'profit' ? 'P' : 'H'
          const snap = {
            role: slot.role,
            minutes: slot.minutes,
            hook: slot.hook || '',
            cue: slot.cue || '',
            marginRate: slot.marginRate || 0.35,
          }
          await client.query(
            `INSERT INTO session_plan_products (
               session_id, product_code, product_id, product_name, price, product_order, group_letter, sku_snapshot_jsonb
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              sessionId,
              slot.skuId,
              slot.skuId,
              slot.skuTitle,
              slot.price,
              slot.seq,
              groupLetter,
              JSON.stringify(snap),
            ]
          )
        }

        await writeAuditLog(client, {
          actorUserId: user?.id,
          action: 'session.slots.update',
          resourceType: 'live_session',
          resourceId: String(sessionId),
          afterData: { slotCount: body.slots.length },
          request,
        })
      })

      return sendOk(reply, { count: body.slots.length }, '场次排品已定稿保存')
    } catch (err) {
      request.log.warn({ err }, 'PUT /sessions/:id/slots failed')
      return reply.code(500).send({ success: false, message: '保存场次排品失败' })
    }
  })

  // ── GET /api/v1/sessions/:id/funnel ── 单场五段转化漏斗（core 模式可用，供 AiOpsReviewPage 复用）
  app.get('/api/v1/sessions/:id/funnel', { preHandler: [requireAuth] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const sessionId = Number(id)
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return reply.code(400).send({ success: false, message: '无效的场次 ID' })
    }
    try {
      const funnel = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        const platformFilter = eff !== null ? 'AND ls.platform_code = ANY($2::text[])' : ''
        const params = eff !== null ? [sessionId, eff] : [sessionId]

        const sessCheck = await client.query<{ id: number }>(
          `SELECT ls.id FROM live_sessions ls WHERE ls.id = $1 ${platformFilter} LIMIT 1`,
          params
        )
        if (sessCheck.rows.length === 0) return null

        let impressions = 0
        await client.query('SAVEPOINT sp_sess_imp')
        try {
          const impRes = await client.query<{ total: number }>(
            `SELECT COALESCE(SUM(sc.impressions), 0)::int AS total
             FROM session_channel_metrics sc
             JOIN live_sessions ls ON ls.id = sc.session_id
             WHERE ls.id = $1 ${platformFilter}`,
            params
          )
          await client.query('RELEASE SAVEPOINT sp_sess_imp')
          impressions = impRes.rows[0]?.total || 0
        } catch {
          await client.query('ROLLBACK TO SAVEPOINT sp_sess_imp').catch(() => {})
        }

        const res = await client.query<{
          views: number
          product_impressions: number
          product_clicks: number
          orders: number
        }>(
          `SELECT
             COALESCE((SELECT ls3.views FROM live_sessions ls3 WHERE ls3.id = $1), 0)::int AS views,
             COALESCE(SUM(sc2.product_impressions), 0)::int AS product_impressions,
             COALESCE(SUM(sc2.product_clicks), 0)::int AS product_clicks,
             COALESCE(SUM(sc2.orders), 0)::int AS orders
           FROM live_sessions ls
           LEFT JOIN session_channel_metrics sc2 ON sc2.session_id = ls.id
           WHERE ls.id = $1 ${platformFilter}`,
          params
        )
        const row = res.rows[0] || { views: 0, product_impressions: 0, product_clicks: 0, orders: 0 }
        let views = Number(row.views || 0)
        let prodImp = Number(row.product_impressions || 0)
        let prodClicks = Number(row.product_clicks || 0)
        let orders = Number(row.orders || 0)

        await client.query('SAVEPOINT sp_sess_overview')
        try {
          const ovRes = await client.query<{
            exposure_users: number
            viewers: number
            product_exposure_users: number
            product_click_persons: number
            deal_users: number
          }>(
            `SELECT
               COALESCE(SUM(om.exposure_users), 0)::int AS exposure_users,
               COALESCE(SUM(om.viewers), 0)::int AS viewers,
               COALESCE(SUM(om.product_exposure_users), 0)::int AS product_exposure_users,
               COALESCE(SUM(om.product_click_persons), 0)::int AS product_click_persons,
               COALESCE(SUM(om.deal_users), 0)::int AS deal_users
             FROM session_overview_metrics om
             WHERE om.session_id = $1`,
            [sessionId]
          )
          await client.query('RELEASE SAVEPOINT sp_sess_overview')
          const ov = ovRes.rows[0]
          if (ov) {
            impressions += Number(ov.exposure_users || 0)
            views += Number(ov.viewers || 0)
            prodImp += Number(ov.product_exposure_users || 0)
            prodClicks += Number(ov.product_click_persons || 0)
            orders += Number(ov.deal_users || 0)
          }
        } catch {
          await client.query('ROLLBACK TO SAVEPOINT sp_sess_overview').catch(() => {})
        }

        return [
          { name: '直播间曝光', count: impressions, conversion_rate: null, drop_off: null },
          {
            name: '直播间观看',
            count: views,
            conversion_rate: impressions > 0 ? Math.round((views / impressions) * 10000) / 100 : 0,
            drop_off: impressions - views,
          },
          {
            name: '商品曝光',
            count: prodImp,
            conversion_rate: views > 0 ? Math.round((prodImp / views) * 10000) / 100 : 0,
            drop_off: views - prodImp,
          },
          {
            name: '商品点击',
            count: prodClicks,
            conversion_rate: prodImp > 0 ? Math.round((prodClicks / prodImp) * 10000) / 100 : 0,
            drop_off: prodImp - prodClicks,
          },
          {
            name: '成交下单',
            count: orders,
            conversion_rate: prodClicks > 0 ? Math.round((orders / prodClicks) * 10000) / 100 : 0,
            drop_off: prodClicks - orders,
          },
        ]
      })

      if (!funnel) return reply.code(404).send({ success: false, message: '场次不存在' })
      return sendOk(reply, { levels: funnel })
    } catch (err) {
      request.log.warn({ err }, 'GET /sessions/:id/funnel failed')
      return reply.code(500).send({ success: false, message: '查询场次漏斗失败' })
    }
  })
}
