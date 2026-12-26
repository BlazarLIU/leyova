/**
 * test/p1-p2-e2e-routes.test.ts
 *
 * P1 / P2 真实 Fastify + leyova_test 数据库端到端 HTTP 集成验收：
 *   1. GET    /api/v1/assistant/capability-gates
 *   2. GET    /api/v1/assistant/workflows
 *   3. POST   /api/v1/assistant/workflows（白名单拦截 400 + 合法落库 200 + RLS 持久化）
 *   4. POST   /api/v1/assistant/workflows/:workflowKey/run（内置与自定义闭环工作流执行）
 *   5. DELETE /api/v1/assistant/workflows/:workflowKey
 *   6. POST   /api/v1/assistant/eval/run（离线黄金集与单条 Judge）
 *   7. POST   /api/v1/assistant/runs -> POST /api/v1/assistant/runs/:runId/replay
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { getPool } from '../src/lib/db.js'
import { buildApp } from '../src/app.js'
import { env } from '../src/config/env.js'

describe('P1/P2 Fastify HTTP 端到端集成测试（leyova_test）', () => {
  let app: FastifyInstance
  let sessionId: string
  let adminCookie: string
  const createdRunIds: string[] = []
  let createdConvId: string | null = null

  before(async () => {
    app = await buildApp({ logger: false })
    await app.ready()

    const pool = getPool()
    sessionId = crypto.randomUUID()
    const expiresAt = new Date(Date.now() + 3600_000)
    await pool.query(
      `INSERT INTO user_sessions (id, user_id, expires_at) VALUES ($1, 1, $2)`,
      [sessionId, expiresAt]
    )
    adminCookie = `${env.SESSION_COOKIE_NAME}=${sessionId}`
  })

  after(async () => {
    const pool = getPool()
    if (sessionId) {
      await pool.query(`DELETE FROM user_sessions WHERE id = $1`, [sessionId]).catch(() => undefined)
    }
    if (createdRunIds.length > 0) {
      await pool.query(`DELETE FROM public.ai_v2_run WHERE id = ANY($1::text[])`, [createdRunIds]).catch(() => undefined)
    }
    if (createdConvId) {
      await pool.query(`DELETE FROM ai_conversations WHERE id = $1`, [createdConvId]).catch(() => undefined)
    }
    await pool.query(`DELETE FROM public.ai_workflows WHERE workflow_key = 'e2e_custom_wf'`).catch(() => undefined)
    await app.close()
  })

  test('GET /api/v1/assistant/capability-gates 返回 6 项能力快照与门禁判定', async () => {
    const unauth = await app.inject({ method: 'GET', url: '/api/v1/assistant/capability-gates' })
    assert.equal(unauth.statusCode, 401)

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/assistant/capability-gates?hasImages=true',
      headers: { cookie: adminCookie },
    })
    assert.equal(res.statusCode, 200)
    const body = res.json()
    assert.equal(body.success, true)
    assert.ok(body.data?.snapshot?.entries)
    for (const k of ['memory.openviking', 'kb.weknora', 'kb.local', 'llm.chat', 'llm.multimodal', 'mcp.server']) {
      assert.ok(body.data.snapshot.entries[k], `缺少能力键 ${k}`)
    }
  })

  test('Workflow DSL 全生命周期：列表、白名单拒绝、自定义创建、执行、删除', async () => {
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/assistant/workflows',
      headers: { cookie: adminCookie },
    })
    assert.equal(listRes.statusCode, 200)
    const items = listRes.json().data.items as Array<{ key: string }>
    assert.ok(items.some((w) => w.key === 'pre_live_inspection'))

    // 非白名单字段必须被 400 拒绝
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/workflows',
      headers: { cookie: adminCookie },
      payload: {
        key: 'e2e_custom_wf',
        name: 'Bad',
        steps: [{ type: 'tool', id: 's1', tool: 'get_compliance_rules', injectedEvil: true }],
      },
    })
    assert.equal(badRes.statusCode, 400)

    // 创建合法自定义工作流
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/workflows',
      headers: { cookie: adminCookie },
      payload: {
        key: 'e2e_custom_wf',
        name: 'E2E 自定义巡检工作流',
        description: '验证 DB 持久化与执行',
        version: '1.0.0',
        defaultAgentDomain: 'compliance_advisor',
        steps: [
          {
            type: 'tool',
            id: 'rules_check',
            tool: 'get_compliance_rules',
            purpose: '查合规规则',
            args: { limit: 5 },
          },
          {
            type: 'hitl_gate',
            id: 'e2e_gate',
            riskTier: 'R2',
            reason: '需运营确认',
          },
        ],
      },
    })
    assert.equal(createRes.statusCode, 200)
    assert.equal(createRes.json().data.workflow.source, 'custom')

    // 运行自定义工作流
    const runCustom = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/workflows/e2e_custom_wf/run',
      headers: { cookie: adminCookie },
    })
    assert.equal(runCustom.statusCode, 200)
    const runData = runCustom.json().data
    assert.equal(runData.status, 'pending_approval')
    assert.equal(runData.stepCount, 1)
    assert.equal(runData.hitl.length, 1)
    assert.equal(runData.verification.passed, true)

    // 运行内置配方 pre_live_inspection
    const runBuiltin = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/workflows/pre_live_inspection/run',
      headers: { cookie: adminCookie },
    })
    assert.equal(runBuiltin.statusCode, 200)
    assert.ok(runBuiltin.json().data.stepCount >= 3)
    assert.equal(runBuiltin.json().data.verification.passed, true)

    // 删除自定义工作流
    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/v1/assistant/workflows/e2e_custom_wf',
      headers: { cookie: adminCookie },
    })
    assert.equal(delRes.statusCode, 200)
    assert.equal(delRes.json().data.deleted, true)
  })

  test('POST /api/v1/assistant/eval/run 支持黄金集套件与单条即时评测', async () => {
    const suiteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/eval/run',
      headers: { cookie: adminCookie },
      payload: { mode: 'suite', useLlm: false },
    })
    assert.equal(suiteRes.statusCode, 200)
    assert.equal(suiteRes.json().data.total, 4)
    assert.equal(suiteRes.json().data.matchedExpectation, 4)

    const singleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/eval/run',
      headers: { cookie: adminCookie },
      payload: {
        mode: 'single',
        question: '如何合规话术逼单？',
        answer: '1. 限时限量真实库存提示；2. 严禁绝对化承诺；3. 建议提交 @compliance_advisor 复核。',
        agentKey: 'live_ops',
        useLlm: false,
      },
    })
    assert.equal(singleRes.statusCode, 200)
    assert.equal(singleRes.json().data.judge.passed, true)
  })

  test('POST /api/v1/assistant/runs/:runId/replay 从真实 Run 触发断点重放并校验归属', async () => {
    const startRes = await app.inject({
      method: 'POST',
      url: '/api/v1/assistant/runs',
      headers: { cookie: adminCookie },
      payload: { message: '查一下今天的 GMV' },
    })
    assert.equal(startRes.statusCode, 200)
    const { runId, conversationId } = startRes.json().data as { runId: string; conversationId: string }
    createdRunIds.push(runId)
    createdConvId = conversationId

    // 稍候异步 run 启动完成一轮
    await new Promise((r) => setTimeout(r, 400))

    const replayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/assistant/runs/${runId}/replay`,
      headers: { cookie: adminCookie },
      payload: { mode: 'synthesize_only' },
    })
    assert.equal(replayRes.statusCode, 200)
    const replayData = replayRes.json().data
    createdRunIds.push(replayData.runId)
    assert.equal(replayData.replayedFrom, runId)
    assert.equal(replayData.mode, 'synthesize_only')

    // 让异步 replay 完成写入再清理，避免 after hook 删库后残留后台查询
    await new Promise((r) => setTimeout(r, 400))
  })
})
