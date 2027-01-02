import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import { env } from '../src/config/env.js'
import {
  BUILTIN_MCP_SLUG,
  parseJsonRpcPayload,
  validatePluginEndpoint,
} from '../src/services/mcp-plugin-manager.js'
import { executeTool } from '../src/ai/tool-registry.js'

describe('MCP 插件注册表与 AI 工具桥', () => {
  let app: FastifyInstance
  let adminUserId = 0
  let adminCookie = ''
  let mockMcpServer: http.Server
  let mockMcpUrl = ''
  const createdPluginIds: number[] = []

  before(async () => {
    app = await buildApp()
    await app.ready()

    const pool = getPool()
    const username = `__mcp_qa_${Date.now()}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO public.users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', 'MCP QA', 'super_admin', 'agency_staff', 1, 1)
       RETURNING id`,
      [username],
    )
    adminUserId = Number(rows[0].id)
    const sid = crypto.randomUUID()
    await pool.query(
      `INSERT INTO public.user_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)`,
      [sid, adminUserId, new Date(Date.now() + 3600_000)],
    )
    adminCookie = `${env.SESSION_COOKIE_NAME}=${sid}`

    // 启动轻量 Mock Streamable HTTP MCP 服务端
    mockMcpServer = http.createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405)
        res.end()
        return
      }
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c as Buffer)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))

      if (body.method === 'notifications/initialized') {
        res.writeHead(204)
        res.end()
        return
      }
      if (body.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'mock-sess-1' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: {} } }))
        return
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'readonly_ping', description: 'Read-only health ping', annotations: { readOnlyHint: true } },
                { name: 'mutate_state', description: 'Write mutation tool', annotations: { readOnlyHint: false } },
              ],
            },
          }),
        )
        return
      }
      if (body.method === 'tools/call') {
        assert.equal(req.headers.authorization, 'Bearer test-plugin-bearer-secret')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: `called:${body.params?.name}` }] },
          }),
        )
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => mockMcpServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (mockMcpServer.address() as { port: number }).port
    mockMcpUrl = `http://127.0.0.1:${port}/mcp`
  })

  after(async () => {
    await new Promise<void>((resolve) => mockMcpServer.close(() => resolve()))
    const pool = getPool()
    if (createdPluginIds.length > 0) {
      await withSystemRlsContext(1, async (client) => {
        await client.query(`DELETE FROM public.mcp_plugins WHERE id = ANY($1::bigint[])`, [createdPluginIds])
      }).catch(() => undefined)
    }
    if (adminUserId) {
      await pool.query('DELETE FROM public.user_sessions WHERE user_id = $1', [adminUserId]).catch(() => undefined)
      await pool.query('DELETE FROM public.users WHERE id = $1', [adminUserId]).catch(() => undefined)
    }
    await app.close()
  })

  test('SSRF 校验默认拒绝云元数据与未放开的内网地址', () => {
    assert.ok(validatePluginEndpoint('http://169.254.169.254/latest/meta-data'))
    const prev = process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS
    process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS = 'false'
    assert.ok(validatePluginEndpoint('http://127.0.0.1:9999/mcp'))
    process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS = 'true'
    assert.equal(validatePluginEndpoint('http://127.0.0.1:9999/mcp'), null)
    if (prev === undefined) delete process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS
    else process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS = prev
  })

  test('parseJsonRpcPayload 兼容 JSON 与 SSE event-stream 格式', () => {
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":"1","result":{"ok":true}}\n\n'
    const parsed = parseJsonRpcPayload(sse, 'text/event-stream')
    assert.equal(parsed.result.ok, true)
  })

  test('GET /api/v1/mcp-plugins 自动登记内置网关且不可停用或删除', async () => {
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/mcp-plugins',
      headers: { cookie: adminCookie },
    })
    assert.equal(listRes.statusCode, 200)
    const plugins = listRes.json().data as Array<{ id: number; slug: string; isBuiltin: boolean }>
    const builtin = plugins.find((p) => p.slug === BUILTIN_MCP_SLUG)
    assert.ok(builtin && builtin.isBuiltin)

    const toggleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/mcp-plugins/${builtin.id}/toggle`,
      headers: { cookie: adminCookie },
      payload: { enabled: false },
    })
    assert.equal(toggleRes.statusCode, 400)

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/mcp-plugins/${builtin.id}`,
      headers: { cookie: adminCookie },
    })
    assert.equal(delRes.statusCode, 400)
  })

  test('第三方 MCP 插件支持加密注册、探活拉取工具、AI 只读/写审批桥与删除', async () => {
    const prevAllow = process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS
    process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS = 'true'
    try {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/mcp-plugins',
        headers: { cookie: adminCookie },
        payload: {
          name: '测试第三方插件',
          transport: 'http',
          endpointUrl: mockMcpUrl,
          authType: 'bearer',
          authToken: 'test-plugin-bearer-secret',
        },
      })
      assert.equal(createRes.statusCode, 201)
      const created = createRes.json().data
      createdPluginIds.push(Number(created.id))
      assert.equal(created.authConfigured, true)
      assert.equal(JSON.stringify(created).includes('test-plugin-bearer-secret'), false)

      const testRes = await app.inject({
        method: 'POST',
        url: `/api/v1/mcp-plugins/${created.id}/test`,
        headers: { cookie: adminCookie },
        payload: {},
      })
      assert.equal(testRes.statusCode, 200)
      const testBody = testRes.json().data
      assert.equal(testBody.ok, true)
      assert.equal(testBody.plugin.toolCount, 2)

      // AI 只读工具调用放行 readOnlyHint=true，拦截写工具
      const toolCtx = {
        userId: adminUserId,
        role: 'super_admin',
        tenantId: 1,
        pool: getPool(),
        scope: {
          userId: adminUserId,
          username: '__test_mcp_admin',
          role: 'super_admin',
          scopeType: 'org' as const,
          scopeId: '1',
          roomScope: [],
        },
      }
      const roCall = await executeTool(
        'external_mcp_call',
        { pluginId: created.id, tool: 'readonly_ping', arguments: {} },
        toolCtx,
        { tenantId: 1 },
      )
      assert.equal(roCall.ok, true)
      assert.match(JSON.stringify(roCall.result), /called:readonly_ping/)

      const blockedWrite = await executeTool(
        'external_mcp_call',
        { pluginId: created.id, tool: 'mutate_state', arguments: {} },
        toolCtx,
        { tenantId: 1 },
      )
      assert.equal(blockedWrite.ok, true)
      assert.equal((blockedWrite.result as any)?.requiresApproval, true)

      // 停用插件后拒绝调用
      const offRes = await app.inject({
        method: 'POST',
        url: `/api/v1/mcp-plugins/${created.id}/toggle`,
        headers: { cookie: adminCookie },
        payload: { enabled: false },
      })
      assert.equal(offRes.statusCode, 200)
      assert.equal(offRes.json().data.enabled, false)

      const disabledCall = await executeTool(
        'external_mcp_call',
        { pluginId: created.id, tool: 'readonly_ping', arguments: {} },
        toolCtx,
        { tenantId: 1 },
      )
      assert.equal(disabledCall.ok, false)

      // 删除第三方插件成功
      const delRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/mcp-plugins/${created.id}`,
        headers: { cookie: adminCookie },
      })
      assert.equal(delRes.statusCode, 200)
    } finally {
      if (prevAllow === undefined) delete process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS
      else process.env.INTEGRATION_ALLOW_PRIVATE_HOSTS = prevAllow
    }
  })
})
