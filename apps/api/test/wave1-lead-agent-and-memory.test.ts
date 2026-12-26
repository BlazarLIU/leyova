/**
 * test/wave1-lead-agent-and-memory.test.ts
 *
 * Wave 1 契约（纯函数层，不依赖外部模型/数据库）：
 *   1. Lead Agent 只对跨域/复杂问题拆解，单指标问数继续走规则快通道；
 *   2. Subagent 支持 isolated / snapshot 两种上下文传递模式；
 *   3. 长对话自动压缩，保留最近轮次；
 *   4. 子任务证据合并后 ID 与血缘完整重映射；
 *   5. Memory ACL 网关先过滤后脱敏，deny-overrides 生效；
 *   6. 记忆衰减排序：会话衰减快于组织术语；
 *   7. 写操作意图必须可识别并转 HITL。
 */

import { test, describe, after, before } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { env } from '../src/config/env.js'
import { getPool } from '../src/lib/db.js'
import { runHand } from '../src/ai/hands.js'
import {
  compressConversationHistory,
  decideLeadExecution,
  detectWriteIntent,
  mergeEvidenceInto,
} from '../src/ai/run/lead-agent.js'
import { buildSubagentTasks, routeQuestionDomains } from '../src/ai/run/subagents.js'
import { createEvidencePacket } from '../src/ai/contract/evidence.js'
import {
  buildMemoryAcl,
  filterMemoriesByAcl,
  maskMemoryContent,
  memoryDecayFactor,
  parseOpenVikingRendered,
  rankMemories,
} from '../src/ai/run/memory-store.js'
import { encodeOpenVikingAclHeader } from '../src/lib/openviking-client.js'

describe('Wave 1：Lead Agent 编排契约', () => {
  test('跨域问题（直播 + 投放 + 利润）进入 Lead 拆解', () => {
    const decision = decideLeadExecution({
      question: '为什么昨天直播 GMV 下降，同时投放消耗和净利润也变差了？',
      intent: 'analysis',
      role: 'ops_staff',
    })
    assert.equal(decision.mode, 'lead')
    assert.ok(decision.domains.includes('live_ops'))
    assert.ok(decision.domains.includes('ads_ops'))
    assert.ok(decision.domains.includes('finance'))
    assert.ok(decision.tasks.length >= 2)
  })

  test('单一指标问数继续走规则快通道，零 Token 浪费', () => {
    const decision = decideLeadExecution({
      question: '查一下今天的 GMV',
      intent: 'analysis',
      role: 'ops_staff',
    })
    assert.equal(decision.mode, 'rule')
    assert.equal(decision.tasks.length, 0)
  })

  test('Subagent 默认首任务 snapshot、其余 isolated；沿用上下文时全部 snapshot', () => {
    const defaultTasks = buildSubagentTasks({
      question: '同时分析直播和投放',
      domains: ['live_ops', 'ads_ops', 'finance'],
      snapshotSummary: '主线程摘要',
    })
    assert.equal(defaultTasks[0].contextMode, 'snapshot')
    assert.equal(defaultTasks[1].contextMode, 'isolated')
    assert.equal(defaultTasks[2].contextMode, 'isolated')

    const contextual = buildSubagentTasks({
      question: '基于刚才的结论继续分析投放和利润',
      domains: ['ads_ops', 'finance'],
      snapshotSummary: '主线程摘要',
      requiresContext: true,
    })
    assert.ok(contextual.every((task) => task.contextMode === 'snapshot'))
  })

  test('域识别覆盖 6 个域（含合规）', () => {
    const hits = routeQuestionDomains('检查直播话术是否违反平台规则与违禁词红线')
    const keys = hits.map((hit) => hit.key)
    assert.ok(keys.includes('live_ops'))
    assert.ok(keys.includes('compliance_advisor'))
  })

  test('写操作意图可被提前识别', () => {
    assert.equal(detectWriteIntent('把千川预算调到 5000').write, true)
    assert.equal(detectWriteIntent('暂停这个投放计划').write, true)
    assert.equal(detectWriteIntent('今天 GMV 是多少').write, false)
  })

  test('真实口语化改值指令也能命中写操作（回归：曾被判为分析意图而漏拦截）', () => {
    // 浏览器实测原句，此前因缺少「改成/改为」模式而未触发 HITL
    const cases = [
      '把当前直播场次第一个商品链接的售价改成 99 元',
      '生成把场次 #9007 第一个商品链接售价改为 99 元的写操作草案并送审',
      '把这个商品价格设置为 199',
      '将投放预算调为 8000',
    ]
    for (const question of cases) {
      const result = detectWriteIntent(question)
      assert.equal(result.write, true, `应识别为写操作：${question}`)
      assert.ok(result.hits.length > 0)
    }
  })

  test('只读语境不被关键词误判为写操作', () => {
    const cases = [
      '看一下今天的执行情况',
      '待审批的决策案有哪些',
      '查询最近的审批记录',
      '投放效果复盘',
      '改价记录里最近的调价历史',
      '当前设置项有哪些',
    ]
    for (const question of cases) {
      assert.equal(detectWriteIntent(question).write, false, `不应误判为写操作：${question}`)
    }
  })
})

describe('Wave 1：长对话压缩与证据合并', () => {
  test('超过保留轮次时压缩旧轮次，且保留最近 4 轮', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `第${i}轮：这是一段用于测试压缩的长对话内容，包含一些分析结论。`,
    }))
    const result = compressConversationHistory(history)
    assert.equal(result.compressed, true)
    assert.equal(result.keptTurns, 4)
    assert.equal(result.summarizedTurns, 6)
    assert.ok(result.summary.includes('历史对话摘要'))
    assert.ok(result.summary.includes('最近对话'))
  })

  test('证据合并后 ID 重映射且派生血缘仍指向新 ID', () => {
    const local = createEvidencePacket()
    const fact = local.add({ kind: 'fact', metric: 'gmv', label: 'GMV', value: 100 })
    local.add({
      kind: 'derived',
      metric: 'gmv_diff',
      label: 'GMV 差',
      value: 20,
      parents: [fact.id],
    })

    const global = createEvidencePacket()
    global.add({ kind: 'fact', metric: 'warmup', label: '占位', value: 1 })
    const map = mergeEvidenceInto(global, local)

    assert.equal(map.size, 2)
    const mergedDiff = global.items.find((item) => item.metric === 'gmv_diff')
    assert.ok(mergedDiff)
    assert.ok(mergedDiff.parents.length === 1)
    assert.equal(mergedDiff.parents[0], map.get(fact.id))
  })
})

describe('Wave 1：Memory ACL、脱敏与衰减', () => {
  test('缺少用户上下文时禁止读取个人/会话记忆', () => {
    const acl = buildMemoryAcl({ tenantId: 1, role: 'ops_staff' })
    assert.ok(!acl.allowedScopes.includes('personal'))
    assert.ok(!acl.allowedScopes.includes('session'))
    assert.ok(acl.allowedScopes.includes('org'))
  })

  test('deny-overrides 优先于默认授权', () => {
    const acl = buildMemoryAcl({ tenantId: 1, userId: 7, role: 'ops_staff', denyScopes: ['org'] })
    assert.ok(!acl.allowedScopes.includes('org'))
  })

  test('ACL 过滤跨租户 / 越权个人记忆 / 敏感级别', () => {
    const acl = buildMemoryAcl({ tenantId: 1, userId: 7, role: 'ops_staff' })
    const items = [
      { id: '1', scope: 'personal' as const, memoryKey: 'a', content: '我的偏好', confidence: 0.9, sensitivity: 'normal', tenantId: 1, ownerUserId: 7 },
      { id: '2', scope: 'personal' as const, memoryKey: 'b', content: '别人的偏好', confidence: 0.9, sensitivity: 'normal', tenantId: 1, ownerUserId: 8 },
      { id: '3', scope: 'org' as const, memoryKey: 'c', content: '跨租户术语', confidence: 0.9, sensitivity: 'normal', tenantId: 2 },
      { id: '4', scope: 'org' as const, memoryKey: 'd', content: '敏感术语', confidence: 0.9, sensitivity: 'secret', tenantId: 1 },
    ]
    const visible = filterMemoriesByAcl(items, acl, { tenantId: 1, userId: 7, role: 'ops_staff' })
    assert.deepEqual(visible.map((item) => item.id), ['1'])
  })

  test('检索后二次脱敏：手机号 / 身份证 / 银行卡不落上下文', () => {
    const masked = maskMemoryContent('联系电话 13800138000，身份证 110101199001011234，银行卡 6222021234567890')
    assert.ok(!masked.includes('13800138000'))
    assert.ok(!masked.includes('110101199001011234'))
    assert.ok(!masked.includes('6222021234567890'))
  })

  test('会话记忆衰减快于组织术语，排序分随年龄下降', () => {
    const now = Date.parse('2026-11-28T00:00:00Z')
    const old = new Date(now - 30 * 86_400_000).toISOString()
    const sessionDecay = memoryDecayFactor(old, 'session', now)
    const orgDecay = memoryDecayFactor(old, 'org', now)
    assert.ok(sessionDecay < orgDecay)
    assert.ok(sessionDecay < 1)

    const ranked = rankMemories(
      [
        { id: 's', scope: 'session', memoryKey: 's', content: 'GMV 分析', confidence: 0.8, sensitivity: 'normal', createdAt: old },
        { id: 'o', scope: 'org', memoryKey: 'o', content: 'GMV 分析', confidence: 0.8, sensitivity: 'normal', createdAt: old },
      ],
      'GMV 分析',
      now
    )
    assert.equal(ranked[0].id, 'o')
  })

  test('OpenViking 无归属头的历史条目直接丢弃（fail-closed）', () => {
    const parsed = parseOpenVikingRendered(
      '[personal] 用户偏好：每天上午看日报\n\n[org] 组织术语：GMV 指成交总额',
      1
    )
    assert.equal(parsed.length, 2)
    const acl = buildMemoryAcl({ tenantId: 1, userId: 7, role: 'ops_staff' })
    const visible = filterMemoriesByAcl(parsed, acl, { tenantId: 1, userId: 7, role: 'ops_staff' })
    assert.equal(visible.length, 0)
  })

  test('OpenViking 归属头必须同时匹配租户/用户/角色', () => {
    const own = `${encodeOpenVikingAclHeader({ tenantId: 1, scope: 'personal', ownerUserId: 7 })}\n我的偏好`
    const otherUser = `${encodeOpenVikingAclHeader({ tenantId: 1, scope: 'personal', ownerUserId: 8 })}\n用户B的偏好`
    const org = `${encodeOpenVikingAclHeader({ tenantId: 1, scope: 'org' })}\n组织术语`
    const roleOk = `${encodeOpenVikingAclHeader({ tenantId: 1, scope: 'role', roleKey: 'ops_staff' })}\n运营角色规则`
    const roleBad = `${encodeOpenVikingAclHeader({ tenantId: 1, scope: 'role', roleKey: 'finance' })}\n财务角色规则`
    const otherTenant = `${encodeOpenVikingAclHeader({ tenantId: 2, scope: 'org' })}\n跨租户术语`

    const parsed = parseOpenVikingRendered(
      [own, otherUser, org, roleOk, roleBad, otherTenant].join('\n\n')
    )
    const acl = buildMemoryAcl({ tenantId: 1, userId: 7, role: 'ops_staff' })
    const visible = filterMemoriesByAcl(parsed, acl, { tenantId: 1, userId: 7, role: 'ops_staff' })
    assert.deepEqual(
      visible.map((item) => item.content),
      ['我的偏好', '组织术语', '运营角色规则']
    )
  })
})

describe('Wave 1：Hands 定时自驱 Agent', () => {
  const pool = getPool()

  after(async () => {
    await pool
      .query(`DELETE FROM public.ai_hand_run WHERE hand_key IN ('pre_live_brief', 'compliance_digest')`)
      .catch(() => undefined)
  })

  test('开播前简报可生成并写入运行审计（无场次时标记 skipped）', async () => {
    const result = await runHand('pre_live_brief', { tenantId: 1, db: pool, push: false })
    assert.equal(result.kind, 'pre_live_brief')
    assert.ok(result.summary.length > 0)
    assert.ok(result.markdown.includes('开播前作战简报'))

    const { rows } = await pool.query<{ status: string; hand_key: string }>(
      `SELECT status, hand_key FROM public.ai_hand_run
        WHERE hand_key = 'pre_live_brief'
        ORDER BY id DESC LIMIT 1`
    )
    assert.equal(rows[0]?.hand_key, 'pre_live_brief')
    assert.ok(['success', 'skipped'].includes(String(rows[0]?.status)))
  })

  test('合规提炼草案只提示待人工入库，不自动写正式库', async () => {
    const result = await runHand('compliance_digest', { tenantId: 1, db: pool, push: false })
    assert.equal(result.kind, 'compliance_digest')
    assert.ok(result.markdown.includes('compliance/inbox') || result.summary.includes('无新增'))
    assert.equal(result.pushed, false)
  })

  test('Hands 推送配置表与第 6 个域 Agent 已就绪', async () => {
    const config = await pool.query(`SELECT 1 FROM public.ai_hand_config LIMIT 1`)
    assert.ok(Array.isArray(config.rows))
    const agent = await pool.query<{ agent_key: string }>(
      `SELECT agent_key FROM public.agent_configs WHERE tenant_id = 1 AND agent_key = 'compliance_advisor'`
    )
    assert.equal(agent.rows[0]?.agent_key, 'compliance_advisor')
  })
})

describe('Wave 1：合规暂存 → 人工点击入库', () => {
  let app: FastifyInstance
  let cookie = ''
  let userId = 0
  const pool = getPool()
  const externalId = `W1-COMP-${Date.now()}`
  let itemId = 0
  let ruleId = 0

  before(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    const suffix = `comp_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const userRes = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', 'Compliance Tester', 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [`__t_${suffix}`]
    )
    userId = Number(userRes.rows[0].id)
    const sessionId = crypto.randomUUID()
    await pool.query(
      `INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`,
      [sessionId, userId]
    )
    cookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`
  })

  after(async () => {
    if (ruleId) {
      await pool.query(`DELETE FROM public.compliance_risk_assessment WHERE change_id IN (SELECT id FROM public.compliance_rule_change WHERE snapshot_id = $1)`, [ruleId]).catch(() => undefined)
      await pool.query(`DELETE FROM public.compliance_rule_change WHERE snapshot_id = $1`, [ruleId]).catch(() => undefined)
      await pool.query(`DELETE FROM public.compliance_rule_category_rel WHERE rule_id = $1`, [ruleId]).catch(() => undefined)
      await pool.query(`DELETE FROM public.compliance_rule_snapshot WHERE id = $1`, [ruleId]).catch(() => undefined)
    }
    if (itemId) {
      await pool.query(`DELETE FROM public.compliance_review_log WHERE ingest_item_id = $1`, [itemId]).catch(() => undefined)
      await pool.query(`DELETE FROM public.compliance_ingest_item WHERE id = $1`, [itemId]).catch(() => undefined)
    }
    if (userId) {
      await pool.query(`DELETE FROM user_sessions WHERE user_id = $1`, [userId]).catch(() => undefined)
      await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined)
    }
    await app.close()
  })

  test('原件 URL 入库，data URL 被拒绝，AI 草案不自动写正式库', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/inbox',
      headers: { cookie },
      payload: {
        platformCode: 'douyin',
        externalId,
        title: '测试：直播话术违禁词新规',
        sourceUrl: 'https://example.com/rule/1',
        rawContent: '规则正文：直播中不得使用绝对化用语。',
        mediaAssets: [
          { url: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
          { url: 'https://example.com/media/1.png', mimeType: 'image/png', width: 800, height: 600 },
        ],
        aiSummary: '禁止绝对化用语',
        aiCategories: ['直播话术'],
        aiRiskLevel: 'high',
      },
    })
    assert.equal(response.statusCode, 200)
    const body = response.json() as { data: { id: number; status: string; media_assets: Array<{ url: string }> } }
    itemId = Number(body.data.id)
    assert.equal(body.data.status, 'pending_review')
    assert.equal(body.data.media_assets.length, 1)
    assert.equal(body.data.media_assets[0].url, 'https://example.com/media/1.png')

    const snapshotBefore = await pool.query(
      `SELECT 1 FROM public.compliance_rule_snapshot WHERE tenant_id = 1 AND external_id = $1`,
      [externalId]
    )
    assert.equal(snapshotBefore.rows.length, 0, '未人工确认前不得写入正式规则库')

    const ocrColumns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'compliance_rule_snapshot'
          AND column_name IN ('image_descriptions', 'video_transcripts')`
    )
    assert.equal(ocrColumns.rows.length, 0, '不得存在 OCR/ASR 转写字段')
  })

  test('人工确认入库后才写入正式规则并保留审核日志', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/compliance/inbox/${itemId}/approve`,
      headers: { cookie },
      payload: {
        riskLevel: 'high',
        categories: ['直播话术', '违禁词'],
        summary: '直播话术禁止绝对化用语',
        actions: ['更新主播提词卡', '替换违禁词'],
        note: '已核对平台原文',
      },
    })
    assert.equal(response.statusCode, 200)
    const body = response.json() as { data: { ruleId: number; itemId: number } }
    ruleId = Number(body.data.ruleId)
    assert.ok(ruleId > 0)

    const snapshot = await pool.query<{
      tenant_id: number
      risk_level: string
      ai_summary: string
      media_assets: Array<{ url: string }>
      ingest_item_id: string
    }>(
      `SELECT tenant_id, risk_level, ai_summary, media_assets, ingest_item_id
         FROM public.compliance_rule_snapshot WHERE id = $1`,
      [ruleId]
    )
    assert.equal(Number(snapshot.rows[0]?.tenant_id), 1)
    assert.equal(snapshot.rows[0]?.risk_level, 'high')
    assert.equal(snapshot.rows[0]?.media_assets.length, 1)
    assert.equal(Number(snapshot.rows[0]?.ingest_item_id), itemId)

    const logs = await pool.query(
      `SELECT action FROM public.compliance_review_log WHERE ingest_item_id = $1`,
      [itemId]
    )
    assert.equal(logs.rows.length, 1)
    assert.equal((logs.rows[0] as { action: string }).action, 'approve')

    const change = await pool.query<{ id: number; change_type: string; severity: string }>(
      `SELECT id, change_type, severity FROM public.compliance_rule_change WHERE snapshot_id = $1`,
      [ruleId]
    )
    assert.equal(change.rows.length, 1, '人工确认入库后才生成变更流')
    assert.equal(change.rows[0].change_type, 'new')
    assert.equal(change.rows[0].severity, 'high')

    const assessment = await pool.query(
      `SELECT 1 FROM public.compliance_risk_assessment WHERE change_id = $1`,
      [change.rows[0].id]
    )
    assert.equal(assessment.rows.length, 1, '变更流必须带风险评级')
  })
})
