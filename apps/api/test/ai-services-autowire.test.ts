import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  autoProvisionAndWireWeKnora,
  upsertEnvText,
  wireOpenVikingService,
} from '../src/services/ai-services-manager.js'
import { applyRuntimeOpenVikingConfig, env } from '../src/config/env.js'
import { withSystemRlsContext } from '../src/lib/db.js'
import { getKbConfig, invalidateKbConfigCache } from '../src/lib/kb-client.js'

describe('AI 引擎一键部署与自动接线', () => {
  let tmpDir: string
  let prevOvState: { apiBase: string; apiKey: string; memoryEnabled: boolean }
  let prevKbRows: Array<{ config_key: string; config_value: string }> = []

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'leyova-aisvc-'))
    prevOvState = {
      apiBase: env.OPENVIKING_API_BASE,
      apiKey: env.OPENVIKING_API_KEY,
      memoryEnabled: env.OPENVIKING_MEMORY_ENABLED,
    }
    prevKbRows = await withSystemRlsContext(1, async (client) => {
      const { rows } = await client.query<{ config_key: string; config_value: string }>(
        `SELECT config_key, config_value FROM ai_config WHERE config_key IN ('kb.provider', 'kb.baseUrl', 'kb.apiKey')`,
      )
      return rows
    })
  })

  after(async () => {
    applyRuntimeOpenVikingConfig(prevOvState)
    await withSystemRlsContext(1, async (client) => {
      await client.query(`DELETE FROM ai_config WHERE config_key IN ('kb.provider', 'kb.baseUrl', 'kb.apiKey')`)
      for (const r of prevKbRows) {
        await client.query(
          `INSERT INTO ai_config (config_key, config_value) VALUES ($1, $2)`,
          [r.config_key, r.config_value],
        )
      }
    }).catch(() => undefined)
    invalidateKbConfigCache()
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  })

  test('upsertEnvText 幂等替换并保留注释和已有配置', () => {
    const original = '# comment\nPORT=8788\nOPENVIKING_MEMORY_ENABLED=false\n'
    const next = upsertEnvText(original, {
      OPENVIKING_MEMORY_ENABLED: 'true',
      OPENVIKING_API_KEY: 'ov-key-123',
    })
    assert.match(next, /^# comment/m)
    assert.match(next, /^PORT=8788$/m)
    assert.match(next, /^OPENVIKING_MEMORY_ENABLED=true$/m)
    assert.match(next, /^OPENVIKING_API_KEY=ov-key-123$/m)
    assert.equal((next.match(/OPENVIKING_MEMORY_ENABLED=/g) || []).length, 1)
  })

  test('wireOpenVikingService 自动读取 ov.conf 密钥并写入 .env 与运行时', async () => {
    const ovServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok', version: 'test' }))
        return
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => ovServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (ovServer.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      const fakeHome = path.join(tmpDir, 'home')
      await fs.mkdir(path.join(fakeHome, '.openviking'), { recursive: true })
      await fs.writeFile(
        path.join(fakeHome, '.openviking', 'ov.conf'),
        JSON.stringify({ server: { host: '127.0.0.1', port, root_api_key: 'ov-secret-test-999' } }),
      )
      const envPath = path.join(tmpDir, 'api.env')
      await fs.writeFile(envPath, 'PORT=8788\n')

      const res = await wireOpenVikingService({
        homeDir: fakeHome,
        envFilePath: envPath,
        candidateUrls: [baseUrl],
      })

      assert.equal(res.wired, true)
      assert.equal(res.baseUrl, baseUrl)
      assert.equal(res.memoryEnabled, true)
      assert.equal(env.OPENVIKING_API_KEY, 'ov-secret-test-999')
      assert.equal(env.OPENVIKING_MEMORY_ENABLED, true)

      const envContent = await fs.readFile(envPath, 'utf8')
      assert.match(envContent, /OPENVIKING_MEMORY_ENABLED=true/)
      assert.match(envContent, /OPENVIKING_API_KEY=ov-secret-test-999/)
    } finally {
      await new Promise<void>((resolve) => ovServer.close(() => resolve()))
    }
  })

  test('autoProvisionAndWireWeKnora 自动注册账号、签发 API Key 并绑定到 ai_config', async () => {
    let registered = false
    const mintedToken = 'sk-weknora-auto-test-token-123456'

    const wkServer = http.createServer(async (req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: 'ok' }))
        return
      }
      if (req.url === '/api/v1/auth/register' && req.method === 'POST') {
        registered = true
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true }))
        return
      }
      if (req.url === '/api/v1/auth/login' && req.method === 'POST') {
        if (!registered) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: false }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            success: true,
            token: 'jwt-test-token',
            active_tenant: { id: 77 },
          }),
        )
        return
      }
      if (req.url === '/api/v1/tenants/77/api-keys' && req.method === 'POST') {
        assert.equal(req.headers.authorization, 'Bearer jwt-test-token')
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, data: { token: mintedToken } }))
        return
      }
      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => wkServer.listen(0, '127.0.0.1', () => resolve()))
    const port = (wkServer.address() as { port: number }).port
    const baseUrl = `http://127.0.0.1:${port}`

    try {
      await withSystemRlsContext(1, async (client) => {
        await client.query(`DELETE FROM ai_config WHERE config_key IN ('kb.provider', 'kb.baseUrl', 'kb.apiKey')`)
      })
      invalidateKbConfigCache()

      const credsPath = path.join(tmpDir, 'wk-creds.json')
      const res = await autoProvisionAndWireWeKnora({
        candidateUrls: [baseUrl],
        credsFilePath: credsPath,
      })

      assert.equal(res.wired, true)
      assert.equal(res.baseUrl, baseUrl)

      const cfg = await getKbConfig()
      assert.equal(cfg.provider, 'weknora')
      assert.equal(cfg.baseUrl, baseUrl)
      assert.equal(cfg.apiKey, mintedToken)
    } finally {
      await new Promise<void>((resolve) => wkServer.close(() => resolve()))
    }
  })
})
