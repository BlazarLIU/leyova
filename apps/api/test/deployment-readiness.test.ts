import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { buildApp } from '../src/app.js'
import { getPool, withSystemRlsContext } from '../src/lib/db.js'
import { env } from '../src/config/env.js'
import {
  ensureManualFallbackShops,
  inspectDeploymentReadiness,
} from '../src/services/deployment-readiness.js'

describe('首次部署就绪度检查与店铺人工上传兜底', () => {
  let app: FastifyInstance
  let adminUserId = 0
  let adminCookie = ''
  const createdShopIds: number[] = []

  before(async () => {
    app = await buildApp()
    await app.ready()

    const pool = getPool()
    const username = `__ready_qa_${Date.now()}`
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO public.users (username, password_hash, real_name, role, user_type, tenant_id, status)
       VALUES ($1, '$2a$10$InvalidTestHashOnlyForSessionTests000000000000000000', 'Readiness QA', 'super_admin', 'agency_staff', 1, 1)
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
  })

  after(async () => {
    const pool = getPool()
    if (createdShopIds.length > 0) {
      await withSystemRlsContext(1, async (client) => {
        await client.query(`DELETE FROM public.dim_shop WHERE id = ANY($1::bigint[])`, [createdShopIds])
      }).catch(() => undefined)
    }
    if (adminUserId) {
      await pool.query('DELETE FROM public.user_sessions WHERE user_id = $1', [adminUserId]).catch(() => undefined)
      await pool.query('DELETE FROM public.users WHERE id = $1', [adminUserId]).catch(() => undefined)
    }
    await app.close()
  })

  test('inspectDeploymentReadiness 汇总核心、内置知识/记忆、内置 MCP 与平台摘要', async () => {
    const report = await inspectDeploymentReadiness(1)
    assert.equal(report.core.db, 'ok')
    assert.equal(report.core.api, 'ok')
    assert.equal(report.internalCapabilities.localMemory, true)
    assert.equal(report.mcp.builtinRegistered, true)
    assert.ok(Array.isArray(report.platforms.connectorsProbe))
    assert.equal(report.ready, true)
  })

  test('ensureManualFallbackShops 只将缺凭证未授权店铺改为 manual_only，不覆盖已有凭证店铺', async () => {
    await withSystemRlsContext(1, async (client) => {
      const noCredShop = await client.query<{ id: number }>(
        `INSERT INTO public.dim_shop (platform_code, shop_name, status, auth_status, auth_token_info, tenant_id)
         VALUES ('douyin', '__qa_unauth_shop', 'active', 'unauthorized', '{}'::jsonb, 1)
         RETURNING id`,
      )
      const authedShop = await client.query<{ id: number }>(
        `INSERT INTO public.dim_shop (platform_code, shop_name, status, auth_status, auth_token_info, tenant_id)
         VALUES ('douyin', '__qa_authed_shop', 'active', 'authorized', '{"accessToken":"enc-tok"}'::jsonb, 1)
         RETURNING id`,
      )
      const noCredId = Number(noCredShop.rows[0].id)
      const authedId = Number(authedShop.rows[0].id)
      createdShopIds.push(noCredId, authedId)

      const res = await ensureManualFallbackShops(client, 1)
      assert.ok(res.updatedCount >= 1)

      const check = await client.query<{ id: number; auth_status: string }>(
        `SELECT id, auth_status FROM public.dim_shop WHERE id = ANY($1::bigint[])`,
        [[noCredId, authedId]],
      )
      const byId = new Map(check.rows.map((r) => [Number(r.id), r.auth_status]))
      assert.equal(byId.get(noCredId), 'manual_only')
      assert.equal(byId.get(authedId), 'authorized')
    })
  })

  test('POST /api/v1/platforms/shops/manual-fallback 批量将无凭证店铺兜底为人工上传模式', async () => {
    const inserted = await withSystemRlsContext(1, async (client) => {
      const { rows } = await client.query<{ id: number }>(
        `INSERT INTO public.dim_shop (platform_code, shop_name, status, auth_status, auth_token_info, tenant_id)
         VALUES ('kuaishou', '__qa_api_fallback_shop', 'active', 'unauthorized', '{}'::jsonb, 1)
         RETURNING id`,
      )
      return Number(rows[0].id)
    })
    createdShopIds.push(inserted)

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/platforms/shops/manual-fallback',
      headers: { cookie: adminCookie },
      payload: {},
    })
    assert.equal(res.statusCode, 200)
    const body = res.json().data
    assert.ok(body.updatedCount >= 1)
  })
})
