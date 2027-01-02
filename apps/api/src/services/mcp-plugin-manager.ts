/**
 * services/mcp-plugin-manager.ts — 内置 MCP 网关与第三方 HTTP/SSE MCP 插件注册、探活与工具调用桥
 */

import crypto from 'node:crypto'
import type { PoolClient } from 'pg'
import { env } from '../config/env.js'
import type { DbExecutor } from '../lib/db.js'
import { signMcpUserId } from '../lib/mcp-auth.js'
import { assertEndpointAllowed } from '../integrations/connectors.js'
import { decryptSecretBundle, encryptSecretBundle } from '../integrations/credentials.js'

export const BUILTIN_MCP_SLUG = 'leyova-data-gateway'
const MAX_MCP_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_TOOL_OUTPUT_CHARS = 16_000

export type McpTransport = 'http' | 'sse'
export type McpAuthType = 'none' | 'bearer' | 'header' | 'builtin_env'

export interface McpToolSchema {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  readOnlyHint?: boolean
}

export interface McpPluginRow {
  id: number
  tenant_id: number
  slug: string
  name: string
  description: string
  transport: McpTransport
  endpoint_url: string
  auth_type: McpAuthType
  auth_config_encrypted: string | null
  headers_encrypted: string | null
  is_builtin: boolean
  enabled: boolean
  health_status: 'unknown' | 'healthy' | 'error'
  last_health_at: string | null
  last_error: string | null
  tools_json: McpToolSchema[]
  created_by: number | null
  created_at: string
  updated_at: string
}

export interface McpPluginView {
  id: number
  slug: string
  name: string
  description: string
  transport: McpTransport
  endpointUrl: string
  authType: McpAuthType
  authConfigured: boolean
  isBuiltin: boolean
  enabled: boolean
  healthStatus: 'unknown' | 'healthy' | 'error'
  lastHealthAt: string | null
  lastError: string | null
  toolCount: number
  tools: McpToolSchema[]
  createdAt: string
  updatedAt: string
}

export function resolveBuiltinMcpEndpoint(): string {
  const inDocker = process.env.LEYOVA_IN_DOCKER === 'true'
  return inDocker ? 'http://api:8788/mcp' : `http://127.0.0.1:${env.PORT}/mcp`
}

export function validatePluginEndpoint(rawUrl: string, isBuiltin = false): string | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return 'Endpoint URL 格式不合法'
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return '仅支持 http 或 https 协议的 MCP 端点'
  }
  if (parsed.username || parsed.password) {
    return 'Endpoint URL 不允许内嵌用户名或密码'
  }
  if (isBuiltin) return null
  return assertEndpointAllowed(parsed.toString())
}

export function buildMcpAuthHeaders(plugin: Pick<McpPluginRow, 'auth_type' | 'auth_config_encrypted' | 'headers_encrypted'>): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  }

  if (plugin.auth_type === 'builtin_env') {
    const token = env.LEYOVA_MCP_TOKEN
    if (token) headers.Authorization = `Bearer ${token}`
    const uid = String(env.LEYOVA_MCP_DEFAULT_USER_ID || 1)
    headers['X-Leyova-User-Id'] = uid
    const sigSecret = env.LEYOVA_MCP_SIGNING_SECRET || token
    if (sigSecret) {
      headers['X-Leyova-User-Sig'] = signMcpUserId(uid, sigSecret)
    }
    return headers
  }

  if (plugin.auth_type === 'bearer' && plugin.auth_config_encrypted) {
    const secrets = decryptSecretBundle(plugin.auth_config_encrypted)
    if (secrets.token) {
      headers.Authorization = `Bearer ${secrets.token}`
    }
  } else if (plugin.auth_type === 'header' && plugin.headers_encrypted) {
    const extra = decryptSecretBundle(plugin.headers_encrypted)
    for (const [k, v] of Object.entries(extra)) {
      const cleanKey = k.trim()
      if (!cleanKey || /[\r\n]/.test(cleanKey) || /[\r\n]/.test(v)) continue
      headers[cleanKey] = v
    }
  }

  return headers
}

/**
 * 解析 Streamable HTTP（JSON 或 SSE event-stream）返回的 JSON-RPC 载荷
 */
export function parseJsonRpcPayload(rawText: string, contentType = ''): any {
  const trimmed = rawText.trim()
  if (!trimmed) return null
  if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((line) => line && line !== '[DONE]')
    for (let i = dataLines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(dataLines[i])
        if (parsed && (parsed.result !== undefined || parsed.error !== undefined || parsed.id !== undefined)) {
          return parsed
        }
      } catch {
        // continue
      }
    }
    return null
  }
  return JSON.parse(trimmed)
}

async function readLimitedText(res: Response): Promise<string> {
  const buf = await res.arrayBuffer()
  if (buf.byteLength > MAX_MCP_RESPONSE_BYTES) {
    throw new Error(`MCP 响应体超过上限 (${MAX_MCP_RESPONSE_BYTES} bytes)`)
  }
  return new TextDecoder().decode(buf)
}

async function sendMcpRpc(
  endpointUrl: string,
  headers: Record<string, string>,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number,
  sessionId?: string | null,
): Promise<{ result: any; sessionId: string | null }> {
  const reqHeaders = { ...headers }
  if (sessionId) reqHeaders['mcp-session-id'] = sessionId
  const id = crypto.randomUUID()
  const res = await fetch(endpointUrl, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  })

  const rawText = await readLimitedText(res)
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 200)}`)
  }

  const nextSessionId = res.headers.get('mcp-session-id') || sessionId || null
  const payload = parseJsonRpcPayload(rawText, res.headers.get('content-type') || '')
  if (!payload) {
    throw new Error('MCP 响应非有效 JSON-RPC 载荷')
  }
  if (payload.error) {
    throw new Error(String(payload.error.message || payload.error.code || 'MCP JSON-RPC 错误'))
  }
  return { result: payload.result, sessionId: nextSessionId }
}

export async function probeMcpEndpoint(
  endpointUrl: string,
  headers: Record<string, string>,
  timeoutMs = 5000,
): Promise<{ tools: McpToolSchema[]; latencyMs: number }> {
  const started = Date.now()
  const initRes = await sendMcpRpc(
    endpointUrl,
    headers,
    'initialize',
    {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'leyova-mcp-client', version: '1.0.0' },
    },
    timeoutMs,
  )

  // 发送 initialized 通知（部分严格 MCP Server 要求；失败不阻断只读探活）
  await fetch(endpointUrl, {
    method: 'POST',
    headers: {
      ...headers,
      ...(initRes.sessionId ? { 'mcp-session-id': initRes.sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined)

  const toolsRes = await sendMcpRpc(endpointUrl, headers, 'tools/list', {}, timeoutMs, initRes.sessionId)
  const rawTools = Array.isArray(toolsRes.result?.tools) ? toolsRes.result.tools : []
  const tools: McpToolSchema[] = rawTools.slice(0, 200).map((t: any) => ({
    name: String(t?.name || ''),
    description: t?.description ? String(t.description).slice(0, 300) : undefined,
    inputSchema: t?.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : undefined,
    readOnlyHint: Boolean(t?.annotations?.readOnlyHint),
  })).filter((t: McpToolSchema) => Boolean(t.name))

  return { tools, latencyMs: Date.now() - started }
}

export async function callMcpToolEndpoint(
  endpointUrl: string,
  headers: Record<string, string>,
  toolName: string,
  args: Record<string, unknown>,
  timeoutMs = 10_000,
): Promise<string> {
  const initRes = await sendMcpRpc(
    endpointUrl,
    headers,
    'initialize',
    {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'leyova-mcp-client', version: '1.0.0' },
    },
    5000,
  )
  const callRes = await sendMcpRpc(
    endpointUrl,
    headers,
    'tools/call',
    { name: toolName, arguments: args || {} },
    timeoutMs,
    initRes.sessionId,
  )
  const serialized = typeof callRes.result === 'string' ? callRes.result : JSON.stringify(callRes.result ?? {})
  return serialized.slice(0, MAX_TOOL_OUTPUT_CHARS)
}

function mapPluginView(row: McpPluginRow): McpPluginView {
  const tools = Array.isArray(row.tools_json) ? row.tools_json : []
  return {
    id: Number(row.id),
    slug: row.slug,
    name: row.name,
    description: row.description || '',
    transport: row.transport,
    endpointUrl: row.is_builtin ? resolveBuiltinMcpEndpoint() : row.endpoint_url,
    authType: row.auth_type,
    authConfigured: row.auth_type === 'builtin_env'
      ? Boolean(env.LEYOVA_MCP_TOKEN)
      : row.auth_type === 'none'
        ? true
        : Boolean(row.auth_config_encrypted || row.headers_encrypted),
    isBuiltin: Boolean(row.is_builtin),
    enabled: Boolean(row.enabled),
    healthStatus: row.health_status,
    lastHealthAt: row.last_health_at ? new Date(row.last_health_at).toISOString() : null,
    lastError: row.last_error || null,
    toolCount: tools.length,
    tools,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  }
}

export async function ensureBuiltinMcpPlugin(db: DbExecutor, tenantId: number): Promise<McpPluginRow> {
  const builtinUrl = resolveBuiltinMcpEndpoint()
  await db.query(
    `INSERT INTO public.mcp_plugins
       (tenant_id, slug, name, description, transport, endpoint_url, auth_type, is_builtin, enabled, health_status)
     VALUES ($1, $2, $3, $4, 'http', $5, 'builtin_env', true, true, $6)
     ON CONFLICT (tenant_id, slug) DO UPDATE
       SET endpoint_url = EXCLUDED.endpoint_url,
           updated_at = now()`,
    [
      tenantId,
      BUILTIN_MCP_SLUG,
      'Leyova 数据网关（内置 MCP）',
      '内置 Streamable HTTP MCP 服务端，暴露实时经营分析、排班、货盘与记忆/知识检索工具',
      builtinUrl,
      env.LEYOVA_MCP_TOKEN ? 'healthy' : 'unknown',
    ],
  )
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 AND slug = $2 LIMIT 1`,
    [tenantId, BUILTIN_MCP_SLUG],
  )
  return rows[0]
}

export async function listMcpPlugins(db: DbExecutor, tenantId: number): Promise<McpPluginView[]> {
  await ensureBuiltinMcpPlugin(db, tenantId)
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 ORDER BY is_builtin DESC, id ASC`,
    [tenantId],
  )
  return rows.map(mapPluginView)
}

export interface UpsertMcpPluginInput {
  tenantId: number
  userId?: number | null
  slug?: string
  name: string
  description?: string
  transport: McpTransport
  endpointUrl: string
  authType: Exclude<McpAuthType, 'builtin_env'>
  authToken?: string
  headers?: Record<string, string>
}

export async function createOrUpdateMcpPlugin(db: DbExecutor, input: UpsertMcpPluginInput): Promise<McpPluginView> {
  const errMsg = validatePluginEndpoint(input.endpointUrl, false)
  if (errMsg) throw new Error(errMsg)

  const slugBase = (input.slug || input.name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  const slug = slugBase && slugBase !== BUILTIN_MCP_SLUG
    ? slugBase
    : `plugin-${crypto.randomBytes(4).toString('hex')}`

  const authEnc =
    input.authType === 'bearer' && input.authToken?.trim()
      ? encryptSecretBundle({ token: input.authToken.trim() })
      : null
  const headersEnc =
    input.authType === 'header' && input.headers && Object.keys(input.headers).length > 0
      ? encryptSecretBundle(input.headers)
      : null

  const { rows } = await db.query<McpPluginRow>(
    `INSERT INTO public.mcp_plugins
       (tenant_id, slug, name, description, transport, endpoint_url, auth_type, auth_config_encrypted, headers_encrypted, is_builtin, enabled, health_status, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false, true, 'unknown', $10)
     ON CONFLICT (tenant_id, slug) DO UPDATE
       SET name = EXCLUDED.name,
           description = EXCLUDED.description,
           transport = EXCLUDED.transport,
           endpoint_url = EXCLUDED.endpoint_url,
           auth_type = EXCLUDED.auth_type,
           auth_config_encrypted = COALESCE(EXCLUDED.auth_config_encrypted, public.mcp_plugins.auth_config_encrypted),
           headers_encrypted = COALESCE(EXCLUDED.headers_encrypted, public.mcp_plugins.headers_encrypted),
           updated_at = now()
     RETURNING *`,
    [
      input.tenantId,
      slug,
      input.name.trim(),
      (input.description || '').trim(),
      input.transport,
      input.endpointUrl.trim(),
      input.authType,
      authEnc,
      headersEnc,
      input.userId ?? null,
    ],
  )
  return mapPluginView(rows[0])
}

export async function testAndSaveMcpPlugin(db: DbExecutor, tenantId: number, pluginId: number): Promise<{
  plugin: McpPluginView
  latencyMs: number
  ok: boolean
  error?: string
}> {
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [tenantId, pluginId],
  )
  const row = rows[0]
  if (!row) throw new Error('MCP 插件不存在')

  const targetUrl = row.is_builtin ? resolveBuiltinMcpEndpoint() : row.endpoint_url
  const endpointErr = validatePluginEndpoint(targetUrl, row.is_builtin)
  if (endpointErr) {
    const { rows: updated } = await db.query<McpPluginRow>(
      `UPDATE public.mcp_plugins
          SET health_status = 'error', last_health_at = now(), last_error = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING *`,
      [tenantId, pluginId, endpointErr],
    )
    return { plugin: mapPluginView(updated[0]), latencyMs: 0, ok: false, error: endpointErr }
  }

  const headers = buildMcpAuthHeaders(row)
  try {
    const { tools, latencyMs } = await probeMcpEndpoint(targetUrl, headers)
    const { rows: updated } = await db.query<McpPluginRow>(
      `UPDATE public.mcp_plugins
          SET health_status = 'healthy',
              last_health_at = now(),
              last_error = NULL,
              tools_json = $3::jsonb,
              updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING *`,
      [tenantId, pluginId, JSON.stringify(tools)],
    )
    return { plugin: mapPluginView(updated[0]), latencyMs, ok: true }
  } catch (err) {
    const safeErr = String((err as Error)?.message || 'MCP 探活失败').slice(0, 300)
    const { rows: updated } = await db.query<McpPluginRow>(
      `UPDATE public.mcp_plugins
          SET health_status = 'error', last_health_at = now(), last_error = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING *`,
      [tenantId, pluginId, safeErr],
    )
    return { plugin: mapPluginView(updated[0]), latencyMs: 0, ok: false, error: safeErr }
  }
}

export async function toggleMcpPlugin(db: PoolClient, tenantId: number, pluginId: number, enabled?: boolean): Promise<McpPluginView> {
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [tenantId, pluginId],
  )
  const row = rows[0]
  if (!row) throw new Error('MCP 插件不存在')
  const nextEnabled = enabled !== undefined ? Boolean(enabled) : !row.enabled
  if (row.is_builtin && !nextEnabled) {
    throw new Error('内置 MCP 数据网关插件不可停用')
  }
  const { rows: updated } = await db.query<McpPluginRow>(
    `UPDATE public.mcp_plugins SET enabled = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *`,
    [tenantId, pluginId, nextEnabled],
  )
  return mapPluginView(updated[0])
}

export async function deleteMcpPlugin(db: PoolClient, tenantId: number, pluginId: number): Promise<void> {
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [tenantId, pluginId],
  )
  const row = rows[0]
  if (!row) throw new Error('MCP 插件不存在')
  if (row.is_builtin) throw new Error('内置 MCP 插件不可删除')
  await db.query(`DELETE FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2`, [tenantId, pluginId])
}

export async function invokeExternalMcpTool(
  db: DbExecutor,
  tenantId: number,
  pluginId: number,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ pluginName: string; tool: string; output: string }> {
  const { rows } = await db.query<McpPluginRow>(
    `SELECT * FROM public.mcp_plugins WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [tenantId, pluginId],
  )
  const row = rows[0]
  if (!row) throw new Error('指定的 MCP 插件不存在')
  if (!row.enabled) throw new Error(`MCP 插件「${row.name}」已停用`)
  if (row.health_status !== 'healthy') {
    throw new Error(`MCP 插件「${row.name}」当前未处于健康状态，请先执行连接检测`)
  }
  const targetUrl = row.is_builtin ? resolveBuiltinMcpEndpoint() : row.endpoint_url
  const endpointErr = validatePluginEndpoint(targetUrl, row.is_builtin)
  if (endpointErr) throw new Error(endpointErr)

  const headers = buildMcpAuthHeaders(row)
  const output = await callMcpToolEndpoint(targetUrl, headers, toolName, args)
  return { pluginName: row.name, tool: toolName, output }
}
