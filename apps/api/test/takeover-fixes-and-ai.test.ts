/**
 * test/takeover-fixes-and-ai.test.ts
 *
 * 接手修复与补齐项回归测试：
 *   1. Hands Webhook SSRF 防护拒绝本机 / 内网 / 元数据 / 凭据 URL；
 *   2. Chat 表格与图片附件解析与受控路径落盘；
 *   3. 通用直播电商问答 / 带附件问题路由至 Specialist LLM，纯指标走规则快通道；
 *   4. 合规过期/废止规则过滤、类目订阅解析与 inbox/media-files 路径放行；
 *   5. Wiki 路由使用 withRlsContext 与真实会话上下文。
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool } from '../src/lib/db.js'
import { env } from '../src/config/env.js'
import { mediaDir } from '../src/media/ffmpeg.js'
import { validateSafeWebhookUrl } from '../src/ai/hands.js'
import { parseSpreadsheetBuffer, prepareChatAttachments } from '../src/ai/run/attachments.js'
import { buildSpecialistMessages, shouldUseSpecialistLlm } from '../src/ai/run/specialist.js'
import { createEvidencePacket } from '../src/ai/contract/evidence.js'
import { isExpiredRulePage } from '../src/modules/compliance/compliance-scanner.js'
import { resolveEffectiveRuleCategories } from '../src/modules/compliance/category-scope.js'
import { deleteSubscription, upsertSubscription } from '../src/services/compliance-ops.js'
import { withRlsContext } from '../src/lib/db.js'
import { executeToolCall } from '../src/ai/engine/executor.js'
import { verifyClaimPacket } from '../src/ai/engine/critic.js'
import { planByRules } from '../src/ai/engine/planner/rule-planner.js'

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('接手修复与方案闭环回归', () => {
  let app: FastifyInstance
  const pool = getPool()
  let userId = 0
  let sessionId = ''
  let cookie = ''
  const cleanupFiles: string[] = []
  let subId = 0
  let ingestId = 0

  before(async () => {
    app = await buildApp()
    await app.ready()

    const suffix = `${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', '接手回归测试', 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [`__takeover_${suffix}`],
    )
    userId = Number(rows[0].id)
    sessionId = crypto.randomUUID()
    await pool.query(`INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`, [
      sessionId,
      userId,
      new Date(Date.now() + 3600_000),
    ])
    cookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`
  })

  after(async () => {
    for (const f of cleanupFiles) await unlink(f).catch(() => undefined)
    if (subId) await deleteSubscription(pool, 1, subId).catch(() => undefined)
    if (ingestId) await pool.query(`DELETE FROM public.compliance_ingest_item WHERE id = $1`, [ingestId]).catch(() => undefined)
    if (sessionId) await pool.query(`DELETE FROM user_sessions WHERE id = $1`, [sessionId]).catch(() => undefined)
    if (userId) await pool.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined)
    await app.close()
  })

  test('Hands Webhook SSRF 校验拒绝本机/私网/云元数据与凭据 URL', async () => {
    const badUrls = [
      'http://127.0.0.1:8788/internal',
      'http://localhost:3000/hook',
      'http://169.254.169.254/latest/meta-data/',
      'https://10.0.0.8/webhook',
      'https://user:pass@open.feishu.cn/open-apis/bot/v2/hook/abc',
      'ftp://open.feishu.cn/file',
    ]
    for (const url of badUrls) {
      const check = await validateSafeWebhookUrl(url, { skipDns: true })
      assert.equal(check.ok, false, `应拦截危险地址: ${url}`)
    }
    const ok = await validateSafeWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abc', { skipDns: true })
    assert.equal(ok.ok, true)
  })

  test('Chat 图片直存草案目录且 CSV 表格解析为 Markdown', async () => {
    const csv = '商品,GMV,退货率\n精华露,128000,4.2%\n洁面乳,64000,2.1%'
    const csvSummary = parseSpreadsheetBuffer(Buffer.from(csv, 'utf8'), 'sales.csv')
    assert.match(csvSummary, /商品 \| GMV \| 退货率/)
    assert.match(csvSummary, /128000/)

    const prepared = await prepareChatAttachments(
      [
        { name: 'panel.png', mimeType: 'image/png', sizeBytes: 120, dataUrl: PNG_1PX },
        {
          name: 'sales.csv',
          mimeType: 'text/csv',
          sizeBytes: csv.length,
          dataUrl: `data:text/csv;base64,${Buffer.from(csv, 'utf8').toString('base64')}`,
        },
      ],
      1,
    )
    assert.equal(prepared.length, 2)
    assert.match(String(prepared[0].url || ''), /^\/api\/v1\/media\/files\/drafts\/1\/chat-/)
    assert.ok(prepared[0].imageDataUrl?.startsWith('data:image/png;base64,'))
    assert.match(String(prepared[1].tableSummary || ''), /精华露/)

    if (prepared[0].url) {
      const fileName = decodeURIComponent(prepared[0].url.split('/').pop() || '')
      cleanupFiles.push(resolve(mediaDir('drafts', 1), fileName))
    }
  })

  test('通用直播电商问题与附件问题进入 Specialist LLM，纯指标保持规则快通道', async () => {
    const open = await shouldUseSpecialistLlm({
      question: '美妆直播间开播前15分钟怎么设计留人承接话术？',
      intent: 'analysis',
      isLeadMode: false,
    })
    assert.equal(open.useSpecialist, true)

    const withAttachment = await shouldUseSpecialistLlm({
      question: '帮我分析这张图',
      intent: 'analysis',
      isLeadMode: false,
      attachments: [{ name: 'a.png', mimeType: 'image/png', sizeBytes: 100 }],
    })
    assert.equal(withAttachment.useSpecialist, true)

    const pureMetric = await shouldUseSpecialistLlm({
      question: '今天GMV',
      intent: 'analysis',
      isLeadMode: false,
    })
    assert.equal(pureMetric.useSpecialist, false)
  })

  test('合规扫描拦截已过期或已废止规则，不写入暂存箱', () => {
    assert.equal(
      isExpiredRulePage({
        title: '旧版保证金规则（已废止）',
        contentText: '正文',
      }),
      true,
    )
    assert.equal(
      isExpiredRulePage({
        title: '限时补贴管理规范',
        contentText: '本规则有效期至 2024年05月01日，逾期自动失效。',
      }),
      true,
    )
    assert.equal(
      isExpiredRulePage({
        title: '2027年新版直播准入规范',
        contentText: '本规则自 2026年12月01日 起生效，有效期至 2028年12月31日。',
      }),
      false,
    )
  })

  test('类目订阅优先于默认角色视角，且 /media/files 原件 URL 可暂存入库不被丢弃', async () => {
    const savedSub = await upsertSubscription(pool, 1, {
      scopeType: 'user',
      scopeKey: String(userId),
      categoryCode: '美妆护肤',
      isEnabled: true,
    })
    subId = savedSub.id
    const cats = await resolveEffectiveRuleCategories(pool, 1, userId, 'anchor')
    assert.deepEqual(cats, ['美妆护肤'])

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/inbox',
      headers: { cookie },
      payload: {
        platformCode: 'douyin',
        title: '回归测试原件路径保留',
        rawContent: '直播间不得使用绝对化用语。',
        mediaAssets: [
          {
            url: '/api/v1/media/files/source/1/sample-hash.png',
            mimeType: 'image/png',
            sizeBytes: 2048,
          },
          {
            url: '/api/v1/media/files/source/1/../secret.png',
            mimeType: 'image/png',
          },
        ],
      },
    })
    assert.equal(createRes.statusCode, 200)
    const createdItem = createRes.json().data
    ingestId = Number(createdItem.id)
    assert.equal(createdItem.media_assets.length, 1)
    assert.equal(createdItem.media_assets[0].url, '/api/v1/media/files/source/1/sample-hash.png')
    assert.equal(createdItem.media_assets[0].width, undefined)

    const extractRes = await app.inject({
      method: 'POST',
      url: `/api/v1/compliance/inbox/${ingestId}/extract`,
      headers: { cookie },
      payload: {},
    })
    assert.equal(extractRes.statusCode, 200)
  })

  test('多模态能力槽位保存接口支持私网拦截与合规类目关键词校验', async () => {
    const blocked = await app.inject({
      method: 'PUT',
      url: '/api/v1/assistant/llm-profiles/multimodal',
      headers: { cookie },
      payload: {
        protocol: 'openai',
        apiBase: 'http://127.0.0.1:8000/v1',
        model: 'test-vl',
      },
    })
    assert.equal(blocked.statusCode, 400)

    const reminders = await app.inject({
      method: 'GET',
      url: '/api/v1/ai-ops/compliance-reminders',
      headers: { cookie },
    })
    assert.equal(reminders.statusCode, 200)
    assert.ok(Array.isArray(reminders.json().data.latest))
  })

  test('支持人工上传原图直存待审、类目关键词更新、变更过期过滤与总览漏斗接口', async () => {
    // 1. 类目关键词读取与更新
    const listKw = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/category-keywords',
      headers: { cookie },
    })
    assert.equal(listKw.statusCode, 200)
    const cats = listKw.json().data.items as Array<{ code: string; keywords: string[] }>
    assert.ok(Array.isArray(cats))
    if (cats.length > 0) {
      const first = cats[0]
      const putKw = await app.inject({
        method: 'PUT',
        url: `/api/v1/compliance/category-keywords/${encodeURIComponent(first.code)}`,
        headers: { cookie },
        payload: { keywords: [...(first.keywords || []), '测试红线词'] },
      })
      assert.equal(putKw.statusCode, 200)
      assert.ok(putKw.json().data.keywords.includes('测试红线词'))
      await app.inject({
        method: 'PUT',
        url: `/api/v1/compliance/category-keywords/${encodeURIComponent(first.code)}`,
        headers: { cookie },
        payload: { keywords: first.keywords || [] },
      })
    }

    // 2. multipart 原图直接上传至 /compliance/inbox/media（不转文字）
    const boundary = '----LeyovaBoundaryTest123'
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="rule.png"\r\nContent-Type: image/png\r\n\r\n`),
      pngHeader,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ])
    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/compliance/inbox/media',
      headers: {
        cookie,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: body,
    })
    assert.equal(uploadRes.statusCode, 200)
    const assets = uploadRes.json().data.mediaAssets
    assert.equal(assets.length, 1)
    assert.match(assets[0].url, /^\/api\/v1\/media\/files\/source\//)
    assert.equal(assets[0].mimeType, 'image/png')

    // 3. /compliance/changes 支持 mineOnly 与归档/过期排除参数
    const chRes = await app.inject({
      method: 'GET',
      url: '/api/v1/compliance/changes?mineOnly=true&pageSize=10',
      headers: { cookie },
    })
    assert.equal(chRes.statusCode, 200)
    assert.ok(Array.isArray(chRes.json().data.items))

    // 4. /overview/cockpit 返回 funnel 与 top_products 数组
    const ovRes = await app.inject({
      method: 'GET',
      url: '/api/v1/overview/cockpit',
      headers: { cookie },
    })
    assert.equal(ovRes.statusCode, 200)
    const ov = ovRes.json().data
    assert.ok(Array.isArray(ov.funnel))
    assert.equal(ov.funnel.length, 5)
    assert.ok(Array.isArray(ov.top_products))
  })

  test('跨页只读工具与 /assistant/runs 静默 pageContext 契约', async () => {
    const rlsRes = await withRlsContext(
      { id: userId, username: '__takeover_rls', realName: '接手回归测试', role: 'super_admin', tenantId: 1 },
      async (tx) => {
        const rules = await executeToolCall(
          { tool: 'get_compliance_rules', args: { limit: 3 }, purpose: '查合规规则' },
          null,
          tx,
        )
        const cases = await executeToolCall(
          { tool: 'get_decision_cases', args: { limit: 3 }, purpose: '查决策案' },
          null,
          tx,
        )
        const roi = await executeToolCall(
          { tool: 'get_net_roi_summary', args: { days: 7 }, purpose: '查净ROI' },
          null,
          tx,
        )
        return { rules, cases, roi }
      },
    )

    assert.ok(Array.isArray(rlsRes.rules.output.rows))
    assert.ok(Array.isArray(rlsRes.cases.output.rows))
    assert.ok(Array.isArray(rlsRes.roi.output.rows))

    const runRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/runs',
      headers: { cookie },
      payload: {
        message: '今天有哪些高危规则？',
        pageContext: {
          domain: 'compliance',
          route: '/compliance/rules',
          label: '平台规则与风控雷达',
          platformCode: 'douyin',
          summary: '未读 2 条',
        },
      },
    })
    assert.equal(runRes.statusCode, 200)
    const body = runRes.json().data
    assert.ok(body.runId)
    assert.ok(body.conversationId)

    const msgRows = await pool.query<{ content: string }>(
      `SELECT content FROM ai_messages WHERE conversation_id = $1 AND role = 'user' ORDER BY id DESC LIMIT 1`,
      [body.conversationId],
    )
    assert.equal(msgRows.rows[0]?.content, '今天有哪些高危规则？', 'ai_messages 应保持用户原问题不被页内上下文前缀污染')

    const runRow = await pool.query<{ question: string; agent_key: string }>(
      `SELECT question, agent_key FROM public.ai_v2_run WHERE id = $1`,
      [body.runId],
    )
    assert.match(runRow.rows[0]?.question || '', /\[页面参考：/)
    assert.equal(runRow.rows[0]?.agent_key, 'compliance')

    await new Promise((r) => setTimeout(r, 150))
    await pool.query(`DELETE FROM public.ai_v2_run_event WHERE run_id = $1`, [body.runId]).catch(() => undefined)
    await pool.query(`DELETE FROM public.ai_v2_run WHERE id = $1`, [body.runId]).catch(() => undefined)
    await pool.query(`DELETE FROM ai_messages WHERE conversation_id = $1`, [body.conversationId]).catch(() => undefined)
    await pool.query(`DELETE FROM ai_conversations WHERE id = $1`, [body.conversationId]).catch(() => undefined)
  })

  test('闲聊零断言放行、新增全模块跨页工具与非 Docker 外部 AI 服务状态检测', async () => {
    // 1. Critic 放行 allowEmptyClaims（smalltalk“你是谁？”场景），普通取数仍拦截空断言
    const packet = {
      headline: '我是 Leyova 直播电商 AI 助手',
      claims: [],
      risks: [],
      actions: [],
      caveats: [],
      engine: 'llm' as const,
      verdict: 'verified' as const,
    }
    const smalltalkVerdict = verifyClaimPacket(packet, createEvidencePacket(), { allowEmptyClaims: true })
    assert.equal(smalltalkVerdict.passed, true)
    assert.equal(smalltalkVerdict.verdict, 'verified')

    const strictVerdict = verifyClaimPacket(packet, createEvidencePacket())
    assert.equal(strictVerdict.passed, false)
    assert.equal(strictVerdict.verdict, 'rejected')

    // 2. 新增 5 类跨页领域工具在 RLS 下可安全执行，且 rule-planner 可按页面域附带调用
    const invPlan = await planByRules({
      question: '[页面参考：页面:商品与库存中心 域:inventory] 哪些库存不足？',
      role: 'super_admin',
    })
    assert.ok(invPlan.calls.some((c) => c.tool === 'get_inventory_context'))

    const toolRes = await withRlsContext(
      { id: userId, username: '__takeover_rls2', realName: '跨页全模块测试', role: 'super_admin', tenantId: 1 },
      async (tx) => {
        const inv = await executeToolCall({ tool: 'get_inventory_context', args: { limit: 3 }, purpose: '查库存' }, null, tx)
        const as = await executeToolCall({ tool: 'get_after_sales_context', args: { limit: 3 }, purpose: '查售后' }, null, tx)
        const anc = await executeToolCall({ tool: 'get_anchor_schedule_context', args: { limit: 3 }, purpose: '查排期' }, null, tx)
        const alt = await executeToolCall({ tool: 'get_alerts_and_tasks_context', args: { limit: 3 }, purpose: '查告警' }, null, tx)
        const dq = await executeToolCall({ tool: 'get_data_quality_context', args: { limit: 3 }, purpose: '查数据质量' }, null, tx)
        return { inv, as, anc, alt, dq }
      },
    )
    assert.ok(Array.isArray(toolRes.inv.output.rows))
    assert.ok(Array.isArray(toolRes.as.output.rmaRows))
    assert.ok(Array.isArray(toolRes.anc.output.anchors))
    assert.ok(Array.isArray(toolRes.alt.output.alerts))
    assert.ok(Array.isArray(toolRes.dq.output.uploads))

    // 3. 外部 AI 服务状态接口（OpenViking / WeKnora）返回结构且不泄露敏感 key
    const svcRes = await app.inject({
      method: 'GET',
      url: '/api/v1/system/ai-services/status',
      headers: { cookie },
    })
    assert.equal(svcRes.statusCode, 200)
    const svc = svcRes.json().data
    assert.equal(typeof svc.hostCapabilities.hasNode, 'boolean')
    assert.equal(typeof svc.openviking.baseUrl, 'string')
    assert.equal(typeof svc.weknora.recommendedUrl, 'string')
    assert.equal('apiKey' in svc.weknora, false)
    assert.equal('apiKey' in svc.openviking, false)

    // 4. Agent SOUL 设定 CRUD 与注入 Specialist 系统提示词
    const listRes = await app.inject({ method: 'GET', url: '/api/v1/assistant/agents', headers: { cookie } })
    assert.equal(listRes.statusCode, 200)
    const agentsList = listRes.json().data.items as Array<{ agentKey: string; soul?: Record<string, string> }>
    assert.ok(agentsList.length > 0)
    assert.ok(agentsList[0]?.soul?.identity)

    const testKey = 'soul_test_agent'
    const putRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/assistant/agents/${testKey}`,
      headers: { cookie },
      payload: {
        name: '测试灵魂 Agent',
        description: '验证 SOUL 持久化',
        systemPrompt: '保持结构化作答。',
        riskCeiling: 'R0',
        toolAllowlist: ['query_metric'],
        isEnabled: true,
        soul: {
          identity: '测试专属选品灵魂身份',
          personality: '犀利直接',
          principles: '绝不虚构库存',
          workflow: '1. 查库存 -> 2. 查退货 -> 3. 给推荐',
          collaboration: '联动 @compliance_advisor 审查卖点',
          boundaries: '禁止擅自调价',
          outputStyle: '结论 -> 清单 -> 风险提示',
          greeting: '我是测试灵魂助手',
          customMarkdown: '- 仅保留本周现货',
        },
      },
    })
    assert.equal(putRes.statusCode, 200)
    const savedAgent = putRes.json().data
    assert.equal(savedAgent.soul.identity, '测试专属选品灵魂身份')
    assert.equal(savedAgent.soul.workflow, '1. 查库存 -> 2. 查退货 -> 3. 给推荐')

    const built = buildSpecialistMessages({
      question: '你好',
      intent: 'smalltalk',
      role: 'super_admin',
      agent: savedAgent,
      evidence: createEvidencePacket(),
      steps: [],
      citations: [],
      memories: [],
    })
    assert.match(String(built.messages[0].content || ''), /测试专属选品灵魂身份/)
    assert.match(String(built.messages[0].content || ''), /1\. 查库存 -> 2\. 查退货 -> 3\. 给推荐/)
    assert.match(String(built.messages[0].content || ''), /禁止擅自调价/)

    await app.inject({ method: 'DELETE', url: `/api/v1/assistant/agents/${testKey}`, headers: { cookie } })
  })
})
