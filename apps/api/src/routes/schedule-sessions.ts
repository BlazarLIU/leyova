import type { FastifyInstance } from 'fastify'
import { withRlsContext } from '../lib/db.js'
import { sendOk, sendError } from '../lib/http.js'
import { requireAuth, requireRole } from '../lib/guard.js'
import { writeAuditLog } from '../lib/audit.js'
import { effectivePlatforms } from '../lib/platform-scope.js'
import {
  anchorControllerPairKey,
  buildControllerInsights,
  controllerOverallKey,
  controllerSlotKey,
  normalizeControllerName,
  selectControllerForSlot,
  type ControllerCandidate,
  type ControllerStats,
  type PairStats,
} from '../services/schedule-controller-insights.js'

// 与 schedule.ts 保持一致：中控（controller）对排班只读
const SCHEDULE_WRITE_ROLES = [
  'super_admin', 'ops_director', 'ops_staff',
  'hrbp', 'ad_buyer',
]

/** 将 HH:MM(:SS) 转为当日分钟数 [0..1439]；无效格式返回 null */
export function parseTimeToMinutes(t: string | null | undefined): number | null {
  if (!t || typeof t !== 'string') return null
  const m = t.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (!m) return null
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null
  return hh * 60 + mm
}

/** 计算开播时长（分钟），支持跨零点场次（如 23:30 ~ 02:00 = 150 分钟） */
export function calcDurationMinutes(
  startTime: string | null | undefined,
  endTime: string | null | undefined,
  fallback = 240,
): number {
  const s = parseTimeToMinutes(startTime)
  const e = parseTimeToMinutes(endTime)
  if (s === null || e === null) return fallback
  const diff = e > s ? e - s : (24 * 60 - s + e)
  return diff > 0 ? diff : fallback
}

/** 判断两段 [start, end) 时间区间是否重叠（支持跨零点：end <= start 视为延展至次日） */
export function timeRangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  const as = parseTimeToMinutes(aStart)
  const ae = parseTimeToMinutes(aEnd)
  const bs = parseTimeToMinutes(bStart)
  const be = parseTimeToMinutes(bEnd)
  if (as === null || ae === null || bs === null || be === null) return false
  const aEndNorm = ae > as ? ae : ae + 24 * 60
  const bEndNorm = be > bs ? be : be + 24 * 60
  return as < bEndNorm && aEndNorm > bs
}

/**
 * schedule 域拆分（P2-1）：排班场次 CRUD + 一键应用推荐
 * 原属 routes/schedule.ts，2026-11-17 拆出。
 */
export async function scheduleSessionsRoutes(app: FastifyInstance) {
  // ── GET /api/v1/schedule/sessions ── 获取排班场次列表（按周/按月/按筛选）
  app.get('/api/v1/schedule/sessions', { preHandler: [requireAuth] }, async (request, reply) => {
    const { startDate, endDate, anchorId, roomId, projectId, status } = request.query as any

    try {
      const conditions: string[] = ['1=1']
      const params: any[] = []
      let pIdx = 1

      if (startDate) {
        conditions.push(`s.date >= $${pIdx++}`)
        params.push(startDate)
      }
      if (endDate) {
        conditions.push(`s.date <= $${pIdx++}`)
        params.push(endDate)
      }
      if (anchorId) {
        conditions.push(`s.anchor_id = $${pIdx++}`)
        params.push(Number(anchorId))
      }
      if (roomId) {
        conditions.push(`s.room_id = $${pIdx++}`)
        params.push(Number(roomId))
      }
      if (projectId) {
        conditions.push(`s.project_id = $${pIdx++}`)
        params.push(Number(projectId))
      }
      if (status) {
        conditions.push(`s.status = $${pIdx++}`)
        params.push(status)
      }

      const { rows } = await withRlsContext(request, (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        if (eff !== null) {
          conditions.push(`s.platform_code = ANY($${pIdx++}::text[])`)
          params.push(eff)
        }
        const sql = `
        SELECT
          s.id,
          s.title,
          s.date::text AS "date",
          s.start_time::text AS "startTime",
          s.end_time::text AS "endTime",
          s.status,
          s.room_id AS "roomId",
          r.name AS "roomName",
          s.anchor_id AS "anchorId",
          a.name AS "anchorName",
          a.level AS "anchorLevel",
          s.operator_id AS "operatorId",
          u.real_name AS "operatorName",
          ctrl.staff_id AS "controllerId",
          ctrl.staff_name AS "controllerName",
          s.project_id AS "projectId",
          NULL::text AS "projectName",
          NULL::text AS "brandName",
          s.gmv::float AS "gmv",
          s.orders::int AS "orders",
          s.duration_min AS "durationMin",
          s.platform_code AS "platformCode",
          s.remark
        FROM public.live_sessions s
        LEFT JOIN public.live_rooms r ON s.room_id = r.id
        LEFT JOIN public.anchors a ON s.anchor_id = a.id
        LEFT JOIN public.users u ON s.operator_id = u.id
        LEFT JOIN LATERAL (
          SELECT staff_id, staff_name
          FROM public.session_staff_assignments
          WHERE session_id = s.id AND role_code = 'controller'
          LIMIT 1
        ) ctrl ON true
        WHERE ${conditions.join(' AND ')}
        ORDER BY s.date DESC, s.start_time ASC
      `

        return client.query(sql, params)
      })
      return sendOk(reply, rows)
    } catch (err: any) {
      request.log.error(err, 'Failed to fetch schedule sessions')
      return sendError(reply, 500, err.message)
    }
  })

  // ── POST /api/v1/schedule/sessions ── 新建排班场次（含冲突检测）
  app.post('/api/v1/schedule/sessions', { preHandler: [requireRole(SCHEDULE_WRITE_ROLES)] }, async (request, reply) => {
    const {
      title,
      date,
      startTime,
      endTime,
      roomId,
      anchorId,
      operatorId,
      controllerId,
      controllerName,
      projectId,
      platformCode = 'douyin',
      remark = '',
      status = 'scheduled',
    } = request.body as any

    if (!date || !startTime || !endTime || !anchorId || !roomId) {
      return sendError(reply, 400, '缺少必填字段: date, startTime, endTime, anchorId, roomId')
    }

    try {
      const outcome = await withRlsContext(request, async (client, scope) => {
        if (effectivePlatforms(platformCode, scope.allowedPlatforms)?.length === 0) {
          return { error: { code: 403, msg: '无权访问该平台数据' } }
        }
        const existingSessions = await client.query(
          `
          SELECT s.id, s.title, s.start_time::text AS start_time, s.end_time::text AS end_time, a.name AS anchor_name
          FROM public.live_sessions s
          JOIN public.anchors a ON s.anchor_id = a.id
          WHERE s.anchor_id = $1
            AND s.date = $2::date
            AND s.status != 'cancelled'
          `,
          [anchorId, date],
        )

        const conflict = existingSessions.rows.find((row: any) =>
          timeRangesOverlap(String(row.start_time), String(row.end_time), String(startTime), String(endTime)),
        )
        if (conflict) {
          return { conflict }
        }

        const durationMin = calcDurationMinutes(startTime, endTime, 240)
        const insertSql = `
          INSERT INTO public.live_sessions (
            title, date, start_time, end_time, room_id, anchor_id, operator_id,
            project_id, platform_code, remark, status, duration_min
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
          RETURNING *
        `
        const { rows } = await client.query(insertSql, [
          title || `排期直播 ${date}`,
          date,
          startTime,
          endTime,
          roomId,
          anchorId,
          operatorId || null,
          projectId || null,
          platformCode,
          remark,
          status,
          durationMin,
        ])
        const createdSession = rows[0]

        // 同步写入主播/中控人员分配到 session_staff_assignments，保证排班日历完整显示
        if (createdSession) {
          if (anchorId) {
            const aRes = await client.query('SELECT name FROM public.anchors WHERE id = $1', [anchorId])
            if (aRes.rows.length > 0) {
              await client.query(
                `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name)
                 VALUES ($1, 'anchor', $2, $3)
                 ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
                [createdSession.id, anchorId, aRes.rows[0].name],
              )
            }
          }
          if (controllerId || controllerName) {
            let cName = controllerName
            if (!cName && controllerId) {
              const uRes = await client.query('SELECT real_name FROM public.users WHERE id = $1', [controllerId])
              if (uRes.rows.length > 0) cName = uRes.rows[0].real_name
            }
            if (cName) {
              await client.query(
                `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name)
                 VALUES ($1, 'controller', $2, $3)
                 ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
                [createdSession.id, controllerId || null, cName],
              )
            }
          }
        }

        return { row: createdSession }
      })

      if ('error' in outcome && outcome.error) {
        return sendError(reply, outcome.error.code, outcome.error.msg)
      }
      if ('conflict' in outcome && outcome.conflict) {
        const c = outcome.conflict
        return sendError(
          reply,
          409,
          `排班冲突：主播【${c.anchor_name}】在该时段已有场次【${c.title}】(${c.start_time}~${c.end_time})，不可重叠排班！`,
        )
      }

      return sendOk(reply, outcome.row, '排班创建成功')
    } catch (err: any) {
      request.log.error(err, 'Failed to create schedule session')
      return sendError(reply, 500, err.message)
    }
  })

  // ── PUT /api/v1/schedule/sessions/:id ── 更新排班场次
  app.put('/api/v1/schedule/sessions/:id', { preHandler: [requireRole(SCHEDULE_WRITE_ROLES)] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const sessionId = Number(id)
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return sendError(reply, 400, '场次 ID 非法')
    }
    const { title, date, startTime, endTime, roomId, anchorId, operatorId, controllerId, controllerName, projectId, status, remark } = request.body as any

    try {
      const outcome = await withRlsContext(request, async (client, scope) => {
        const curRes = await client.query(
          `SELECT id, anchor_id, date::text AS date, start_time::text AS start_time,
                  end_time::text AS end_time, platform_code, status, duration_min
             FROM public.live_sessions WHERE id = $1`,
          [sessionId],
        )
        if (curRes.rows.length === 0) return { notFound: true as const }
        const cur = curRes.rows[0]
        if (effectivePlatforms(cur.platform_code, scope.allowedPlatforms)?.length === 0) {
          return { forbidden: true as const }
        }

        const effAnchorId = anchorId !== undefined ? Number(anchorId) : cur.anchor_id
        const effDate = date !== undefined ? date : cur.date
        const effStart = startTime !== undefined ? startTime : cur.start_time
        const effEnd = endTime !== undefined ? endTime : cur.end_time
        const effStatus = status !== undefined ? status : cur.status

        if (effStatus !== 'cancelled' && effAnchorId && effDate && effStart && effEnd) {
          const peers = await client.query(
            `SELECT s.id, s.title, s.start_time::text AS start_time, s.end_time::text AS end_time, a.name AS anchor_name
               FROM public.live_sessions s
               JOIN public.anchors a ON s.anchor_id = a.id
              WHERE s.anchor_id = $1 AND s.date = $2::date AND s.status != 'cancelled' AND s.id <> $3`,
            [effAnchorId, effDate, sessionId],
          )
          const conflict = peers.rows.find((row: any) =>
            timeRangesOverlap(String(row.start_time), String(row.end_time), String(effStart), String(effEnd)),
          )
          if (conflict) return { conflict }
        }

        const updates: string[] = ['updated_at = NOW()']
        const params: any[] = [sessionId]
        let pIdx = 2

        if (title !== undefined) { updates.push(`title = $${pIdx++}`); params.push(title) }
        if (date !== undefined) { updates.push(`date = $${pIdx++}`); params.push(date) }
        if (startTime !== undefined) { updates.push(`start_time = $${pIdx++}`); params.push(startTime) }
        if (endTime !== undefined) { updates.push(`end_time = $${pIdx++}`); params.push(endTime) }
        if (startTime !== undefined || endTime !== undefined) {
          updates.push(`duration_min = $${pIdx++}`)
          params.push(calcDurationMinutes(effStart, effEnd, cur.duration_min || 240))
        }
        if (roomId !== undefined) { updates.push(`room_id = $${pIdx++}`); params.push(roomId) }
        if (anchorId !== undefined) { updates.push(`anchor_id = $${pIdx++}`); params.push(anchorId) }
        if (operatorId !== undefined) { updates.push(`operator_id = $${pIdx++}`); params.push(operatorId) }
        if (projectId !== undefined) { updates.push(`project_id = $${pIdx++}`); params.push(projectId) }
        if (status !== undefined) { updates.push(`status = $${pIdx++}`); params.push(status) }
        if (remark !== undefined) { updates.push(`remark = $${pIdx++}`); params.push(remark) }

        const sql = `UPDATE public.live_sessions SET ${updates.join(', ')} WHERE id = $1 RETURNING *`
        const res = await client.query(sql, params)
        if (res.rows.length > 0) {
          if (anchorId !== undefined) {
            await client.query(`DELETE FROM public.session_staff_assignments WHERE session_id = $1 AND role_code = 'anchor'`, [sessionId])
            if (anchorId) {
              const aRes = await client.query('SELECT name FROM public.anchors WHERE id = $1', [anchorId])
              if (aRes.rows.length > 0) {
                await client.query(
                  `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name)
                   VALUES ($1, 'anchor', $2, $3)
                   ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
                  [sessionId, anchorId, aRes.rows[0].name],
                )
              }
            }
          }
          if (controllerId !== undefined || controllerName !== undefined) {
            await client.query(`DELETE FROM public.session_staff_assignments WHERE session_id = $1 AND role_code = 'controller'`, [sessionId])
            let cName = controllerName
            if (!cName && controllerId) {
              const uRes = await client.query('SELECT real_name FROM public.users WHERE id = $1', [controllerId])
              if (uRes.rows.length > 0) cName = uRes.rows[0].real_name
            }
            if (cName) {
              await client.query(
                `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name)
                 VALUES ($1, 'controller', $2, $3)
                 ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
                [sessionId, controllerId || null, cName],
              )
            }
          }

          await writeAuditLog(client, {
            actorUserId: (request as any).user?.id,
            action: 'schedule.update',
            resourceType: 'live_session',
            resourceId: id,
            afterData: res.rows[0],
            request,
          })
        }
        return { row: res.rows[0] }
      })

      if ('notFound' in outcome && outcome.notFound) return sendError(reply, 404, '场次不存在')
      if ('forbidden' in outcome && outcome.forbidden) return sendError(reply, 403, '无权访问该平台数据')
      if ('conflict' in outcome && outcome.conflict) {
        const c = outcome.conflict
        return sendError(
          reply,
          409,
          `排班冲突：主播【${c.anchor_name}】在该时段已有场次【${c.title}】(${c.start_time}~${c.end_time})，不可重叠排班！`,
        )
      }

      return sendOk(reply, outcome.row, '排班更新成功')
    } catch (err: any) {
      request.log.error(err, 'Failed to update schedule session')
      return sendError(reply, 500, err.message)
    }
  })

  // ── DELETE /api/v1/schedule/sessions/:id ── 取消/删除排班场次
  app.delete('/api/v1/schedule/sessions/:id', { preHandler: [requireRole(SCHEDULE_WRITE_ROLES)] }, async (request, reply) => {
    const { id } = request.params as { id: string }
    const sessionId = Number(id)
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return sendError(reply, 400, '场次 ID 非法')
    }

    try {
      const outcome = await withRlsContext(request, async (client, scope) => {
        const curRes = await client.query('SELECT id, status, platform_code FROM public.live_sessions WHERE id = $1', [sessionId])
        if (curRes.rows.length === 0) return { notFound: true as const }
        const cur = curRes.rows[0]
        if (effectivePlatforms(cur.platform_code, scope.allowedPlatforms)?.length === 0) {
          return { forbidden: true as const }
        }

        if (cur.status === 'scheduled') {
          await client.query("DELETE FROM public.live_sessions WHERE id = $1 AND status = 'scheduled'", [sessionId])
          await writeAuditLog(client, {
            actorUserId: (request as any).user?.id,
            action: 'schedule.delete',
            resourceType: 'live_session',
            resourceId: id,
            request,
          })
          return { cancelled: false as const }
        }

        await client.query("UPDATE public.live_sessions SET status = 'cancelled', updated_at = NOW() WHERE id = $1", [sessionId])
        await writeAuditLog(client, {
          actorUserId: (request as any).user?.id,
          action: 'schedule.cancel',
          resourceType: 'live_session',
          resourceId: id,
          request,
        })
        return { cancelled: true as const }
      })

      if ('notFound' in outcome && outcome.notFound) return sendError(reply, 404, '场次不存在')
      if ('forbidden' in outcome && outcome.forbidden) return sendError(reply, 403, '无权访问该平台数据')
      if (outcome.cancelled) return sendOk(reply, { cancelled: true }, '场次已标记为已取消')
      return sendOk(reply, { deleted: true }, '排班已删除')
    } catch (err: any) {
      request.log.error(err, 'Failed to delete schedule session')
      return sendError(reply, 500, err.message)
    }
  })

  // ── POST /api/v1/schedule/apply-recommendation ── 一键将 AI 排班建议应用为指定日期的排班
  app.post('/api/v1/schedule/apply-recommendation', { preHandler: [requireRole(SCHEDULE_WRITE_ROLES)] }, async (request, reply) => {
    const { targetDate, roomId = 1, projectId, scheduleItems } = request.body as any

    if (!targetDate || !Array.isArray(scheduleItems) || scheduleItems.length === 0) {
      return sendError(reply, 400, '缺少必填字段: targetDate 或 scheduleItems')
    }

    try {
      const timeSlotMap: Record<string, { start: string; end: string }> = {
        morning: { start: '07:00:00', end: '10:30:00' },
        noon: { start: '11:30:00', end: '14:30:00' },
        prime: { start: '19:00:00', end: '23:30:00' },
        late_night: { start: '23:30:00', end: '02:00:00' },
      }

      const createdSessions = await withRlsContext(request, async (client, scope) => {
        const roomRes = await client.query('SELECT name, platform_code FROM public.live_rooms WHERE id = $1', [roomId])
        const roomPlatform = roomRes.rows[0]?.platform_code || 'douyin'
        const roomName = roomRes.rows[0]?.name || `直播间#${roomId}`
        if (effectivePlatforms(roomPlatform, scope.allowedPlatforms)?.length === 0) {
          return { forbidden: true as const }
        }
        const list: any[] = []
        // M11：一键应用必须做冲突检测——同主播/中控同日时段已有排班（含本批次重复）时跳过并如实回报，
        // 避免重复点击/重复应用产生重叠排班
        const conflicts: Array<{
          slotKey?: string
          anchorId: number
          controllerName?: string
          date: string
          startTime: string
          endTime: string
          reason: string
        }> = []
        const seenInBatch = new Set<string>()
        const seenControllerKeys = new Set<string>()
        let controllerAssignedCount = 0

        const existingControllerRes = await client.query(`
          SELECT ls.id, ls.title, ls.start_time::text AS start_time, ls.end_time::text AS end_time,
                 trim(sa.staff_name) AS controller_name
            FROM public.live_sessions ls
            JOIN public.session_staff_assignments sa
              ON sa.session_id = ls.id AND sa.role_code = 'controller'
           WHERE ls.date = $1::date AND ls.status <> 'cancelled'
             AND trim(COALESCE(sa.staff_name, '')) <> ''
          UNION
          SELECT ls.id, ls.title, ls.start_time::text, ls.end_time::text,
                 trim(COALESCE(u.real_name, op.name, '')) AS controller_name
            FROM public.live_sessions ls
            LEFT JOIN public.users u ON u.id = ls.operator_id
            LEFT JOIN public.operators op ON op.id = ls.operator_id
           WHERE ls.date = $1::date AND ls.status <> 'cancelled'
             AND ls.operator_id IS NOT NULL
             AND trim(COALESCE(u.real_name, op.name, '')) <> ''
        `, [targetDate])
        const existingControllers = existingControllerRes.rows

        for (const item of scheduleItems) {
          const slotTimes = timeSlotMap[item.slotKey] || { start: '19:00:00', end: '23:30:00' }
          const leadAnchorId = item.leadAnchor?.id
          if (!leadAnchorId) continue

          const controllerObj = item.controller && typeof item.controller === 'object' ? item.controller : null
          const controllerName = normalizeControllerName(controllerObj?.name ?? item.controllerName ?? '')
          const rawControllerId = controllerObj?.id ?? item.controllerId
          const controllerId =
            rawControllerId != null && Number.isFinite(Number(rawControllerId)) ? Number(rawControllerId) : null

          const batchKey = `${leadAnchorId}@${slotTimes.start}-${slotTimes.end}`
          if (seenInBatch.has(batchKey)) {
            conflicts.push({
              slotKey: item.slotKey,
              anchorId: leadAnchorId,
              date: targetDate,
              startTime: slotTimes.start,
              endTime: slotTimes.end,
              reason: '同一批次内该主播时段重复，已跳过',
            })
            continue
          }

          const overlapRes = await client.query(
            `SELECT id, title, start_time::text AS start_time, end_time::text AS end_time
               FROM public.live_sessions
              WHERE anchor_id = $1 AND date = $2::date AND status <> 'cancelled'`,
            [leadAnchorId, targetDate],
          )
          const ex = overlapRes.rows.find((row: any) =>
            timeRangesOverlap(String(row.start_time), String(row.end_time), slotTimes.start, slotTimes.end),
          )
          if (ex) {
            conflicts.push({
              slotKey: item.slotKey,
              anchorId: leadAnchorId,
              controllerName: controllerName || undefined,
              date: targetDate,
              startTime: String(ex.start_time),
              endTime: String(ex.end_time),
              reason: `该主播当日已排《${ex.title}》（${ex.start_time}~${ex.end_time}），时段冲突已跳过`,
            })
            continue
          }

          if (controllerName) {
            const controllerBatchKey = `${controllerName}@${slotTimes.start}-${slotTimes.end}`
            if (seenControllerKeys.has(controllerBatchKey)) {
              conflicts.push({
                slotKey: item.slotKey,
                anchorId: leadAnchorId,
                controllerName,
                date: targetDate,
                startTime: slotTimes.start,
                endTime: slotTimes.end,
                reason: `同一批次内中控 ${controllerName} 时段重复，已跳过`,
              })
              continue
            }
            const exCtrl = existingControllers.find((row: any) =>
              normalizeControllerName(row.controller_name) === controllerName &&
              timeRangesOverlap(String(row.start_time), String(row.end_time), slotTimes.start, slotTimes.end),
            )
            if (exCtrl) {
              conflicts.push({
                slotKey: item.slotKey,
                anchorId: leadAnchorId,
                controllerName,
                date: targetDate,
                startTime: String(exCtrl.start_time),
                endTime: String(exCtrl.end_time),
                reason: `中控 ${controllerName} 当日已排《${exCtrl.title}》（${exCtrl.start_time}~${exCtrl.end_time}），时段冲突已跳过`,
              })
              continue
            }
            seenControllerKeys.add(controllerBatchKey)
          }
          seenInBatch.add(batchKey)

          const slotLabel = String(item.slotName || item.slotKey || '推荐时段').split(' ')[0]
          const title = `AI排班 · ${slotLabel}`
          const durationMin = calcDurationMinutes(slotTimes.start, slotTimes.end, 210)

          const res = await client.query(
            `
            INSERT INTO public.live_sessions (
              title, date, start_time, end_time, room_id, anchor_id, project_id,
              platform_code, remark, status, duration_min
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'scheduled', $10)
            RETURNING id, title, date, start_time, end_time, anchor_id
            `,
            [
              title,
              targetDate,
              slotTimes.start,
              slotTimes.end,
              roomId,
              leadAnchorId,
              projectId || null,
              roomPlatform,
              `AI智能推导排班：${item.aiReason || ''}`,
              durationMin,
            ],
          )
          const created = res.rows[0]

          // 将主讲主播与副播写入 session_staff_assignments，确保排班日历直观展示岗位与姓名
          let leadAnchorName: string | null = null
          const anchorIdsToLookup = [leadAnchorId, item.supportAnchor?.id].filter((v): v is number => Number.isFinite(Number(v)))
          const aRows = anchorIdsToLookup.length > 0
            ? (await client.query(`SELECT id, name FROM public.anchors WHERE id = ANY($1::int[])`, [anchorIdsToLookup])).rows
            : []
          const anchorNameById = new Map<number, string>(aRows.map((r: any) => [Number(r.id), String(r.name)]))
          leadAnchorName = anchorNameById.get(Number(leadAnchorId)) || item.leadAnchor?.name || null
          if (created && leadAnchorName) {
            await client.query(
              `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name, note)
               VALUES ($1, 'anchor', $2, $3, 'AI排班主讲')
               ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
              [created.id, leadAnchorId, leadAnchorName],
            )
          }
          const supportAnchorId = item.supportAnchor?.id ? Number(item.supportAnchor.id) : null
          const supportAnchorName = supportAnchorId ? (anchorNameById.get(supportAnchorId) || item.supportAnchor?.name) : null
          if (created && supportAnchorName && supportAnchorName !== leadAnchorName) {
            await client.query(
              `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name, note)
               VALUES ($1, 'anchor', $2, $3, 'AI排班副播')
               ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
              [created.id, supportAnchorId, supportAnchorName],
            )
          }

          if (created && controllerName) {
            await client.query(
              `INSERT INTO public.session_staff_assignments (session_id, role_code, staff_id, staff_name, note)
               VALUES ($1, 'controller', $2, $3, 'AI排班中控')
               ON CONFLICT (session_id, role_code, staff_name) DO NOTHING`,
              [created.id, controllerId, controllerName],
            )
            controllerAssignedCount += 1
          }

          list.push({
            ...created,
            anchorName: leadAnchorName,
            controllerName: controllerName || null,
            roomName,
            platformCode: roomPlatform,
          })
        }

        await writeAuditLog(client, {
          actorUserId: (request as any).user?.id,
          action: 'schedule.apply_recommendation',
          resourceType: 'live_session',
          afterData: {
            targetDate,
            createdCount: list.length,
            conflictCount: conflicts.length,
            controllerAssignedCount,
          },
          request,
        })
        return { list, conflicts, controllerAssignedCount }
      })

      if (!createdSessions || !('list' in createdSessions)) return sendError(reply, 403, '无权访问该平台数据')
      const { list, conflicts, controllerAssignedCount } = createdSessions as {
        list: any[]
        conflicts: any[]
        controllerAssignedCount: number
      }
      return sendOk(
        reply,
        { createdCount: list.length, controllerAssignedCount, sessions: list, conflicts },
        conflicts.length > 0
          ? `已应用 ${list.length} 条排班（含中控 ${controllerAssignedCount} 人）；${conflicts.length} 条因主播/中控时段冲突被跳过，请调整后重试`
          : 'AI排班建议已成功转化为正式排班计划！',
      )
    } catch (err: any) {
      request.log.error(err, 'Failed to apply recommendation')
      return sendError(reply, 500, err.message)
    }
  })

  // ── GET /api/v1/schedule/my ── 当前主播个人排班行程日历
  app.get('/api/v1/schedule/my', { preHandler: [requireAuth] }, async (request, reply) => {
    const user = (request as any).user

    try {
      const outcome = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(undefined, scope.allowedPlatforms)
        let anchorId = user?.anchorId
        if (!anchorId) {
          const findAnchor = await client.query(
            'SELECT id, name FROM public.anchors WHERE user_id = $1 OR name = $2 LIMIT 1',
            [user?.id, user?.realName || user?.username],
          )
          if (findAnchor.rows.length > 0) {
            anchorId = findAnchor.rows[0].id
          }
        }

        if (!anchorId) {
          return { anchorId: null, sessions: [], empty: true }
        }

        const params: any[] = [anchorId]
        if (eff !== null) params.push(eff)
        const sql = `
          SELECT
            s.id,
            s.title,
            s.date::text AS "date",
            s.start_time::text AS "startTime",
            s.end_time::text AS "endTime",
            s.status,
            s.room_id AS "roomId",
            r.name AS "roomName",
            s.project_id AS "projectId",
            NULL::text AS "projectName",
            NULL::text AS "brandName",
            s.gmv::float AS "gmv",
            s.orders::int AS "orders",
            s.duration_min AS "durationMin",
            s.remark
          FROM public.live_sessions s
          LEFT JOIN public.live_rooms r ON s.room_id = r.id
          WHERE s.anchor_id = $1
          ${eff !== null ? 'AND s.platform_code = ANY($2::text[])' : ''}
          ORDER BY s.date DESC, s.start_time ASC
          LIMIT 30
        `
        const { rows } = await client.query(sql, params)
        return { anchorId, sessions: rows, empty: false }
      })

      if (outcome.empty) {
        return sendOk(reply, {
          anchorId: null,
          sessions: [],
          message: '当前登录账号未绑定主播档案，无个人排班数据',
        })
      }

      return sendOk(reply, {
        anchorId: outcome.anchorId,
        sessions: outcome.sessions,
      })
    } catch (err: any) {
      return sendError(reply, 500, err.message)
    }
  })

  // ── GET /api/v1/schedule/recommendations ── AI 智能排班建议
  app.get('/api/v1/schedule/recommendations', { preHandler: [requireAuth] }, async (request, reply) => {
    const { platform, date } = (request.query || {}) as { platform?: string; date?: string }
    const targetDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
    try {
      const anchorQuery = `
        SELECT
          a.id,
          a.name,
          a.level,
          COALESCE(c.overall, 80) AS "capabilityScore",
          COALESCE(SUM(s.gmv), 0)::float AS "historicalGmv",
          COALESCE(AVG(s.gmv), 0)::float AS "avgSessionGmv",
          COUNT(s.id)::int AS "sessionCount"
        FROM public.anchors a
        LEFT JOIN LATERAL (
          SELECT overall FROM public.anchor_capabilities
          WHERE anchor_id = a.id
          ORDER BY evaluated_at DESC, id DESC LIMIT 1
        ) c ON true
        LEFT JOIN public.live_sessions s ON a.id = s.anchor_id
        WHERE a.status = 1
        GROUP BY a.id, a.name, a.level, c.overall
        ORDER BY "historicalGmv" DESC
      `

      // 中控维度：统一 live_sessions 与 live_registrations，按日期+直播间+主播+开始时间去重（优先 live_sessions）
      const controllerFactsCte = `
        WITH unified_sessions AS (
          SELECT ls.id AS session_id, 'ls'::text AS session_source,
                 ls.date::date AS session_date, ls.start_time, ls.room_id, ls.anchor_id,
                 COALESCE(ls.platform_code, lr.platform_code) AS platform_code,
                 ls.gmv, ls.orders, ls.duration_min, 1 AS src_rank
          FROM public.live_sessions ls
          LEFT JOIN public.live_rooms lr ON lr.id = ls.room_id
          WHERE ls.status <> 'cancelled' AND ls.gmv > 0 AND ls.anchor_id IS NOT NULL
          UNION ALL
          SELECT lreg.id, 'lr'::text, lreg.biz_date, lreg.start_time, lreg.room_id, lreg.anchor_id,
                 lroom.platform_code, lreg.gmv, COALESCE(lreg.orders, 0), COALESCE(lreg.duration_min, 0), 2 AS src_rank
          FROM public.live_registrations lreg
          LEFT JOIN public.live_rooms lroom ON lroom.id = lreg.room_id
          WHERE lreg.status <> 'cancelled' AND COALESCE(lreg.gmv, 0) > 0 AND lreg.anchor_id IS NOT NULL
        ),
        dedup_sessions AS (
          SELECT * FROM (
            SELECT us.*, ROW_NUMBER() OVER (
              PARTITION BY us.session_date, COALESCE(us.room_id, 0), us.anchor_id, COALESCE(us.start_time, '00:00'::time)
              ORDER BY us.src_rank ASC, us.session_id ASC
            ) AS rn
            FROM unified_sessions us
          ) t WHERE rn = 1
        ),
        controller_links AS (
          SELECT 'ls'::text AS session_source, sa.session_id, trim(sa.staff_name) AS controller_name
          FROM public.session_staff_assignments sa
          JOIN public.live_sessions ls ON ls.id = sa.session_id
          WHERE sa.role_code = 'controller' AND trim(COALESCE(sa.staff_name, '')) <> ''
          UNION
          SELECT 'ls'::text, ls.id, trim(COALESCE(u.real_name, op.name, '')) AS controller_name
          FROM public.live_sessions ls
          LEFT JOIN public.users u ON u.id = ls.operator_id
          LEFT JOIN public.operators op ON op.id = ls.operator_id
          WHERE ls.operator_id IS NOT NULL AND trim(COALESCE(u.real_name, op.name, '')) <> ''
          UNION
          SELECT 'lr'::text, lreg.id, trim(op.name) AS controller_name
          FROM public.live_registrations lreg
          JOIN public.operators op ON op.id = lreg.operator_id
          WHERE lreg.operator_id IS NOT NULL AND trim(COALESCE(op.name, '')) <> ''
        ),
        controller_facts AS (
          SELECT ds.session_id, ds.session_source, ds.session_date, ds.start_time, ds.anchor_id,
                 ds.platform_code, ds.gmv, ds.orders, ds.duration_min,
                 cl.controller_name,
                 CASE
                   WHEN ds.start_time >= '06:00:00' AND ds.start_time < '11:00:00' THEN 'morning'
                   WHEN ds.start_time >= '11:00:00' AND ds.start_time < '15:00:00' THEN 'noon'
                   WHEN ds.start_time >= '18:00:00' AND ds.start_time < '23:30:00' THEN 'prime'
                   ELSE 'late_night'
                 END AS slot_key
          FROM dedup_sessions ds
          JOIN controller_links cl
            ON cl.session_source = ds.session_source AND cl.session_id = ds.session_id
        )
      `

      const outcome = await withRlsContext(request, async (client, scope) => {
        const eff = effectivePlatforms(platform, scope.allowedPlatforms)
        const anchorSql = anchorQuery.replace(
          'WHERE a.status = 1',
          `WHERE a.status = 1${eff !== null ? ' AND a.platform_code = ANY($1::text[])' : ''}`,
        )
        // pg 同一 client 并发 query 已弃用，改为顺序执行
        const anchorRes = await client.query(anchorSql, eff !== null ? [eff] : [])
        const slotRes = await client.query(`
          SELECT
            s.anchor_id,
            CASE
              WHEN s.start_time >= '06:00:00' AND s.start_time < '11:00:00' THEN 'morning'
              WHEN s.start_time >= '11:00:00' AND s.start_time < '15:00:00' THEN 'noon'
              WHEN s.start_time >= '18:00:00' AND s.start_time < '23:30:00' THEN 'prime'
              ELSE 'late_night'
            END AS slot_key,
            COUNT(s.id)::int AS slot_sessions,
            COALESCE(AVG(s.gmv), 0)::float AS slot_avg_gmv,
            COALESCE(MAX(s.gmv), 0)::float AS slot_max_gmv,
            COALESCE(AVG(s.online_peak), 0)::int AS slot_avg_peak
          FROM public.live_sessions s
          WHERE s.anchor_id IS NOT NULL AND s.gmv > 0
            ${eff !== null ? 'AND s.platform_code = ANY($1::text[])' : ''}
          GROUP BY s.anchor_id, slot_key
        `, eff !== null ? [eff] : [])

        // 中控候选池：users(controller) > operators(在职) > 历史排班姓名
        const ctrlUsersRes = await client.query(
          `SELECT id, COALESCE(NULLIF(trim(real_name), ''), username) AS name
             FROM public.users WHERE role = 'controller' ORDER BY id`,
        )
        const ctrlOperatorsRes = await client.query(
          `SELECT id, name FROM public.operators WHERE status = 1 ORDER BY id`,
        )
        const ctrlHistoryRes = await client.query(
          `SELECT DISTINCT trim(staff_name) AS name
             FROM public.session_staff_assignments
            WHERE role_code = 'controller' AND trim(COALESCE(staff_name, '')) <> ''
            ORDER BY 1`,
        )

        const platformFilter = eff !== null ? 'AND cf.platform_code = ANY($1::text[])' : ''
        const ctrlParams = eff !== null ? [eff] : []
        const ctrlSlotRes = await client.query(`
          ${controllerFactsCte}
          SELECT cf.controller_name,
                 cf.slot_key,
                 COUNT(DISTINCT cf.session_source || ':' || cf.session_id)::int AS slot_sessions,
                 COALESCE(AVG(cf.gmv), 0)::float AS slot_avg_gmv,
                 COALESCE(AVG(cf.orders), 0)::float AS slot_avg_orders,
                 COALESCE(SUM(cf.gmv) / NULLIF(SUM(cf.duration_min), 0) * 60, 0)::float AS slot_gmv_per_hour
            FROM controller_facts cf
           WHERE 1 = 1 ${platformFilter}
           GROUP BY cf.controller_name, cf.slot_key
        `, ctrlParams)
        const ctrlOverallRes = await client.query(`
          ${controllerFactsCte}
          SELECT cf.controller_name,
                 COUNT(DISTINCT cf.session_source || ':' || cf.session_id)::int AS sessions,
                 COALESCE(AVG(cf.gmv), 0)::float AS avg_gmv,
                 COALESCE(AVG(cf.orders), 0)::float AS avg_orders,
                 COALESCE(SUM(cf.gmv) / NULLIF(SUM(cf.duration_min), 0) * 60, 0)::float AS gmv_per_hour
            FROM controller_facts cf
           WHERE 1 = 1 ${platformFilter}
           GROUP BY cf.controller_name
        `, ctrlParams)
        const ctrlPairRes = await client.query(`
          ${controllerFactsCte}
          SELECT cf.anchor_id,
                 COALESCE(a.name, '未知主播') AS anchor_name,
                 cf.controller_name,
                 COUNT(DISTINCT cf.session_source || ':' || cf.session_id)::int AS sessions,
                 COALESCE(AVG(cf.gmv), 0)::float AS avg_gmv,
                 COALESCE(AVG(cf.orders), 0)::float AS avg_orders,
                 COALESCE(SUM(cf.gmv) / NULLIF(SUM(cf.duration_min), 0) * 60, 0)::float AS gmv_per_hour
            FROM controller_facts cf
            LEFT JOIN public.anchors a ON a.id = cf.anchor_id
           WHERE 1 = 1 ${platformFilter}
           GROUP BY cf.anchor_id, a.name, cf.controller_name
        `, ctrlParams)
        const ctrlSessionCountRes = await client.query(`
          ${controllerFactsCte}
          SELECT COUNT(*)::int AS cnt
            FROM (
              SELECT DISTINCT cf.session_source, cf.session_id
                FROM controller_facts cf
               WHERE 1 = 1 ${platformFilter}
            ) t
        `, ctrlParams)

        // 目标日期已有中控排班（用于推荐时优先避开冲突）
        const existingCtrlRes = targetDate
          ? await client.query(`
              SELECT ls.id, ls.title, ls.start_time::text AS start_time, ls.end_time::text AS end_time,
                     trim(sa.staff_name) AS controller_name
                FROM public.live_sessions ls
                JOIN public.session_staff_assignments sa
                  ON sa.session_id = ls.id AND sa.role_code = 'controller'
               WHERE ls.date = $1::date AND ls.status <> 'cancelled'
                 AND trim(COALESCE(sa.staff_name, '')) <> ''
              UNION
              SELECT ls.id, ls.title, ls.start_time::text, ls.end_time::text,
                     trim(COALESCE(u.real_name, op.name, '')) AS controller_name
                FROM public.live_sessions ls
                LEFT JOIN public.users u ON u.id = ls.operator_id
                LEFT JOIN public.operators op ON op.id = ls.operator_id
               WHERE ls.date = $1::date AND ls.status <> 'cancelled'
                 AND ls.operator_id IS NOT NULL
                 AND trim(COALESCE(u.real_name, op.name, '')) <> ''
            `, [targetDate])
          : { rows: [] as any[] }

        return {
          anchorRes,
          slotRes,
          eff,
          ctrlUsersRes,
          ctrlOperatorsRes,
          ctrlHistoryRes,
          ctrlSlotRes,
          ctrlOverallRes,
          ctrlPairRes,
          ctrlSessionCountRes,
          existingCtrlRes,
        }
      })

      const anchors = outcome.anchorRes.rows
      const candidates: ControllerCandidate[] = []
      const seenNames = new Set<string>()
      const pushCandidate = (id: number | null, rawName: any, source: ControllerCandidate['source']) => {
        const name = normalizeControllerName(String(rawName || ''))
        if (!name || seenNames.has(name)) return
        seenNames.add(name)
        candidates.push({ id, name, source })
      }
      for (const row of outcome.ctrlUsersRes.rows) pushCandidate(Number(row.id), row.name, 'users')
      for (const row of outcome.ctrlOperatorsRes.rows) pushCandidate(Number(row.id), row.name, 'operators')
      for (const row of outcome.ctrlHistoryRes.rows) pushCandidate(null, row.name, 'history')

      const controllerSlotStats = new Map<string, ControllerStats>()
      for (const row of outcome.ctrlSlotRes.rows) {
        const name = normalizeControllerName(row.controller_name)
        if (!name) continue
        controllerSlotStats.set(controllerSlotKey(name, row.slot_key), {
          controllerName: name,
          sessions: Number(row.slot_sessions) || 0,
          avgGmv: Number(row.slot_avg_gmv) || 0,
          avgOrders: Number(row.slot_avg_orders) || 0,
          gmvPerHour: Number(row.slot_gmv_per_hour) || 0,
        })
      }
      const controllerOverallStats = new Map<string, ControllerStats>()
      for (const row of outcome.ctrlOverallRes.rows) {
        const name = normalizeControllerName(row.controller_name)
        if (!name) continue
        controllerOverallStats.set(controllerOverallKey(name), {
          controllerName: name,
          sessions: Number(row.sessions) || 0,
          avgGmv: Number(row.avg_gmv) || 0,
          avgOrders: Number(row.avg_orders) || 0,
          gmvPerHour: Number(row.gmv_per_hour) || 0,
        })
      }
      const pairStats = new Map<string, PairStats>()
      const pairList: PairStats[] = []
      for (const row of outcome.ctrlPairRes.rows) {
        const controllerName = normalizeControllerName(row.controller_name)
        if (!controllerName) continue
        const pair: PairStats = {
          anchorId: Number(row.anchor_id),
          anchorName: String(row.anchor_name || '未知主播'),
          controllerName,
          sessions: Number(row.sessions) || 0,
          avgGmv: Number(row.avg_gmv) || 0,
          avgOrders: Number(row.avg_orders) || 0,
          gmvPerHour: Number(row.gmv_per_hour) || 0,
        }
        pairStats.set(anchorControllerPairKey(pair.anchorId, controllerName), pair)
        pairList.push(pair)
      }
      const anchorBaselineMap = new Map<number, number>()
      for (const a of anchors) {
        anchorBaselineMap.set(Number(a.id), Number(a.avgSessionGmv) || 0)
      }
      const controllerInsights = buildControllerInsights({
        candidates,
        controllerOverallStats,
        pairStats: pairList,
        anchorBaselineMap,
        controllerSessionCount: Number(outcome.ctrlSessionCountRes.rows[0]?.cnt || 0),
        hasSlotData: outcome.ctrlSlotRes.rows.length > 0,
      })

      if (anchors.length === 0) {
        return sendOk(reply, {
          schedule: [],
          strategy: '暂无活跃主播数据，请先录入主播档案',
          controllerInsights,
        })
      }

      const slotStatsMap = new Map<string, { sessions: number; avgGmv: number; maxGmv: number; avgPeak: number }>()
      for (const row of outcome.slotRes.rows) {
        slotStatsMap.set(`${row.anchor_id}:${row.slot_key}`, {
          sessions: row.slot_sessions,
          avgGmv: Number(row.slot_avg_gmv),
          maxGmv: Number(row.slot_max_gmv),
          avgPeak: Number(row.slot_avg_peak),
        })
      }

      const slotTimes: Record<string, { start: string; end: string }> = {
        morning: { start: '07:00:00', end: '10:30:00' },
        noon: { start: '11:30:00', end: '14:30:00' },
        prime: { start: '19:00:00', end: '23:30:00' },
        late_night: { start: '23:30:00', end: '02:00:00' },
      }
      const conflictBySlot = new Map<string, Set<string>>()
      for (const slotKey of Object.keys(slotTimes)) {
        const set = new Set<string>()
        const times = slotTimes[slotKey]
        for (const row of outcome.existingCtrlRes.rows) {
          const name = normalizeControllerName(row.controller_name)
          if (!name) continue
          if (timeRangesOverlap(String(row.start_time || ''), String(row.end_time || ''), times.start, times.end)) {
            set.add(name)
          }
        }
        conflictBySlot.set(slotKey, set)
      }

      const slots = [
        {
          slotKey: 'morning',
          slotName: '早间清醒场 (07:00 - 10:30)',
          trafficWeight: 0.65,
          requiredTrait: '亲和力强、语速沉稳、适合高客单日用/保暖',
        },
        {
          slotKey: 'noon',
          slotName: '午间白领冲锋场 (11:30 - 14:30)',
          trafficWeight: 0.85,
          requiredTrait: '节奏紧凑、快打快切、适合短平快服饰',
        },
        {
          slotKey: 'prime',
          slotName: '晚间巅峰大促场 (19:00 - 23:30)',
          trafficWeight: 1.0,
          requiredTrait: '全盘气场、压单爆发力、高转化带货一号位',
        },
        {
          slotKey: 'late_night',
          slotName: '深夜长尾捡漏场 (23:30 - 02:00)',
          trafficWeight: 0.55,
          requiredTrait: '陪伴互动、低压力聊天促单、尾货福利',
        },
      ]

      const assignedLeadIds = new Set<number>()
      const assignedControllerNames = new Set<string>()

      const schedule = slots.map((slot) => {
        // 计算全员在此 slot 下的实测聚合产出与综合评分
        const ranked = anchors.map((a) => {
          const key = `${a.id}:${slot.slotKey}`
          const stat = slotStatsMap.get(key)
          const hasHistory = Boolean(stat && stat.sessions > 0)
          const slotGmv = hasHistory ? stat!.avgGmv : (a.avgSessionGmv * slot.trafficWeight)
          // 综合分：历史该时段产出 (70%) + 综合能力模型 (30%)
          const score = (slotGmv * 0.7) + (Number(a.capabilityScore) * 100 * 0.3)
          return {
            anchor: a,
            score,
            hasHistory,
            stat: stat || { sessions: 0, avgGmv: Math.round(slotGmv), maxGmv: Math.round(slotGmv), avgPeak: 0 },
          }
        }).sort((x, y) => y.score - x.score)

        // 优先挑选本时段综合排名最高且未在前序时段担任主打的主播
        let leadChoice = ranked.find((r) => !assignedLeadIds.has(r.anchor.id))
        if (!leadChoice) leadChoice = ranked[0]
        assignedLeadIds.add(leadChoice.anchor.id)

        // 副播挑选互补主播（非同一人）
        const supportChoice = ranked.find((r) => r.anchor.id !== leadChoice!.anchor.id) || ranked[0]

        const lead = leadChoice.anchor
        const support = supportChoice.anchor
        const stat = leadChoice.stat

        // 真实预测 GMV：基于该主播在该时段真实历史均值（无硬编码假数据兜底）
        const expectedGmv = Math.round(stat.avgGmv > 0 ? stat.avgGmv : (lead.avgSessionGmv * slot.trafficWeight))
        const rankInSlot = ranked.findIndex((r) => r.anchor.id === lead.id) + 1

        const evidence = {
          slotSessions: stat.sessions,
          slotAvgGmv: Math.round(stat.avgGmv),
          slotMaxGmv: Math.round(stat.maxGmv),
          overallAvgGmv: Math.round(lead.avgSessionGmv),
          capabilityScore: lead.capabilityScore,
          rankInSlot,
          timeSlotRange: slot.slotName,
          dataSource: leadChoice.hasHistory ? 'historical_session_aggregate' : 'overall_capability_weighted',
        }

        const anchorReason = leadChoice.hasHistory
          ? `基于历史 ${stat.sessions} 场「${slot.slotName}」真实开播数据，${lead.name}在同时段平均 GMV 达 ¥${Math.round(stat.avgGmv).toLocaleString()}（排名第 ${rankInSlot}），综合能力分 ${lead.capabilityScore}，为该时段最优首发主播`
          : `根据综合能力模型（${lead.capabilityScore}分）与历史场均 GMV ¥${Math.round(lead.avgSessionGmv).toLocaleString()}，${lead.name}与「${slot.slotName}」风格画像（${slot.requiredTrait}）契合度最高`

        const controllerSelection = selectControllerForSlot({
          candidates,
          anchorId: Number(lead.id),
          anchorBaselineGmv: expectedGmv,
          expectedGmv,
          slotKey: slot.slotKey,
          controllerSlotStats,
          controllerOverallStats,
          pairStats,
          assignedControllerNames,
          conflictControllerNames: conflictBySlot.get(slot.slotKey) || new Set<string>(),
        })
        if (controllerSelection.controller) {
          assignedControllerNames.add(controllerSelection.controller.name)
        }
        const controllerReason = controllerSelection.controller
          ? `中控推荐：${controllerSelection.controller.name}（协同匹配度 ${controllerSelection.controller.score}，${controllerSelection.controller.reason}）`
          : '当前无可用中控档案，未生成中控建议'

        return {
          slotKey: slot.slotKey,
          slotName: slot.slotName,
          trait: slot.requiredTrait,
          leadAnchor: {
            id: lead.id,
            name: lead.name,
            score: lead.capabilityScore,
            historicalGmv: lead.historicalGmv,
          },
          supportAnchor: {
            id: support.id,
            name: support.name,
            score: support.capabilityScore,
          },
          controller: controllerSelection.controller,
          controllerAlternatives: controllerSelection.alternatives,
          controllerImpactPct: controllerSelection.controllerImpactPct,
          expectedGmvAdjusted: controllerSelection.expectedGmvAdjusted,
          expectedGmv,
          evidence,
          aiReason: `${anchorReason}；${controllerReason}`,
        }
      })

      return sendOk(reply, {
        platform: platform || outcome.eff?.[0] || 'douyin',
        shopId: 1,
        generatedAt: new Date().toISOString(),
        strategy: 'AI 根据主播历史时段带货峰值、真实场均 GMV、综合能力评级，并结合中控人效与主播×中控历史协同表现，推导出时段×货盘×主播×中控四维排班矩阵',
        schedule,
        controllerInsights,
      })
    } catch (err: any) {
      request.log.error(err, 'Failed to generate schedule recommendations')
      return sendError(reply, 500, err.message)
    }
  })
}
