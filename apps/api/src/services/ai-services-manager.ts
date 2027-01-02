/**
 * services/ai-services-manager.ts — 外部 AI 服务（OpenViking / WeKnora）检测、一键部署与自动接线编排
 */

import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { getPool, withSystemRlsContext } from '../lib/db.js'
import { applyRuntimeOpenVikingConfig, env } from '../config/env.js'
import { getKbConfig, invalidateKbConfigCache, normalizeKbBaseUrl } from '../lib/kb-client.js'
import { probeOpenVikingStatus } from '../lib/openviking-client.js'

const execFileAsync = promisify(execFile)

export const DEPLOY_TARGETS = [
  'all',
  'openviking',
  'weknora-auto',
  'weknora-lite',
  'weknora-standard',
] as const

export type DeployTarget = (typeof DEPLOY_TARGETS)[number]

export interface ExternalAiServicesStatus {
  checkedAt: string
  runtimeMode: 'docker' | 'host'
  deploySupported: boolean
  deployUnsupportedReason?: string
  hostCapabilities: {
    hasUv: boolean
    hasGo: boolean
    hasNode: boolean
    hasPm2: boolean
    hasRedis: boolean
    hasOllama: boolean
    hasPgVector: boolean
    hasPgSearch: boolean
  }
  openviking: {
    reachable: boolean
    healthy: boolean
    version?: string
    authMode?: string
    memoryEnabled: boolean
    apiKeyConfigured: boolean
    baseUrl: string
    error?: string
  }
  weknora: {
    providerActive: boolean
    reachable: boolean
    healthy: boolean
    apiKeyConfigured: boolean
    baseUrl: string
    recommendedUrl: string
    modeHint: 'native-lite' | 'native-standard' | 'external'
    error?: string
  }
  deployJob: {
    status: 'idle' | 'running' | 'succeeded' | 'failed'
    target: DeployTarget | null
    startedAt: string | null
    finishedAt: string | null
    exitCode: number | null
    logs: string[]
  }
}

export interface AutoWireResult {
  openviking: {
    wired: boolean
    baseUrl?: string
    memoryEnabled: boolean
    reason: string
  }
  weknora: {
    wired: boolean
    baseUrl?: string
    reason: string
  }
}

const deployState: ExternalAiServicesStatus['deployJob'] = {
  status: 'idle',
  target: null,
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  logs: [],
}

function repoRoot(): string {
  // apps/api/src/services -> repo root
  return resolve(import.meta.dirname, '../../../..')
}

export function detectRuntimeMode(): { runtimeMode: 'docker' | 'host'; deploySupported: boolean; reason?: string } {
  const inDocker = existsSync('/.dockerenv') || process.env.LEYOVA_IN_DOCKER === 'true'
  if (inDocker) {
    return {
      runtimeMode: 'docker',
      deploySupported: false,
      reason: '当前运行在 Docker 容器中，请使用 docker compose --profile ai up -d 启动服务后点击「自动探测并接入」',
    }
  }
  const scriptPath = resolve(repoRoot(), 'scripts', 'ai-services.sh')
  if (!existsSync(scriptPath)) {
    return {
      runtimeMode: 'host',
      deploySupported: false,
      reason: '未找到宿主机部署脚本 scripts/ai-services.sh',
    }
  }
  return { runtimeMode: 'host', deploySupported: true }
}

function pushDeployLog(line: string): void {
  deployState.logs.push(line)
  if (deployState.logs.length > 200) {
    deployState.logs.splice(0, deployState.logs.length - 200)
  }
}

/**
 * 幂等更新 .env 文件中的指定键值对（保留注释与无关配置，避免重复追加）
 */
export function upsertEnvText(existingContent: string, updates: Record<string, string>): string {
  const remaining = { ...updates }
  const lines = existingContent ? existingContent.split(/\r?\n/) : []
  const nextLines = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=/)
    if (!m) return line
    const key = m[1]
    if (Object.prototype.hasOwnProperty.call(remaining, key)) {
      const val = remaining[key]
      delete remaining[key]
      return `${key}=${val}`
    }
    return line
  })

  for (const [key, val] of Object.entries(remaining)) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      nextLines.push(`${key}=${val}`)
    } else if (nextLines.length === 0) {
      nextLines.push(`${key}=${val}`)
    } else {
      nextLines[nextLines.length - 1] = `${key}=${val}`
    }
  }

  return `${nextLines.join('\n').replace(/\n+$/, '')}\n`
}

export async function upsertEnvFile(filePath: string, updates: Record<string, string>): Promise<void> {
  let current = ''
  try {
    current = await readFile(filePath, 'utf8')
  } catch {
    current = ''
  }
  await mkdir(dirname(filePath), { recursive: true })
  const next = upsertEnvText(current, updates)
  await writeFile(filePath, next, { encoding: 'utf8', mode: 0o600 })
}

async function hasBinary(cmd: string, extraPaths: string[] = []): Promise<boolean> {
  try {
    await execFileAsync('which', [cmd], { timeout: 2000 })
    return true
  } catch {
    for (const p of extraPaths) {
      try {
        await access(p)
        return true
      } catch {
        // continue
      }
    }
    return false
  }
}

async function probeWeKnoraHttp(baseUrl: string): Promise<{ reachable: boolean; healthy: boolean; error?: string }> {
  const clean = normalizeKbBaseUrl(baseUrl)
  if (!clean) return { reachable: false, healthy: false, error: '未配置地址' }
  for (const path of ['/health', '/api/v1/health', '/']) {
    try {
      const res = await fetch(`${clean}${path}`, { signal: AbortSignal.timeout(2500) })
      if (res.ok || res.status < 500) return { reachable: true, healthy: true }
    } catch {
      // try next path
    }
  }
  return { reachable: false, healthy: false, error: '服务未监听或不可达' }
}

async function probeOpenVikingUrl(baseUrl: string): Promise<boolean> {
  const clean = baseUrl.replace(/\/+$/, '')
  try {
    const res = await fetch(`${clean}/health`, { signal: AbortSignal.timeout(2500) })
    return res.ok
  } catch {
    return false
  }
}

function generateStrongWeKnoraPassword(): string {
  // 满足 WeKnora 强密码策略（8~32 字符，包含大小写、数字和特殊字符）
  return `Lv@${crypto.randomBytes(6).toString('hex')}A9!`
}

interface WeKnoraCredsFile {
  email: string
  username: string
  password: string
  apiKey?: string
  tenantId?: number
}

/**
 * 探测并自动把本地/容器内已启动的 OpenViking 写入运行时配置与 apps/api/.env
 */
export async function wireOpenVikingService(opts?: {
  homeDir?: string
  envFilePath?: string
  candidateUrls?: string[]
}): Promise<AutoWireResult['openviking']> {
  const home = opts?.homeDir || process.env.HOME || '/home/odlive'
  const ovConfPath = resolve(home, '.openviking', 'ov.conf')

  let confApiKey = ''
  let confPort = 1933
  try {
    const raw = await readFile(ovConfPath, 'utf8')
    const parsed = JSON.parse(raw) as { server?: { port?: number; root_api_key?: string } }
    confApiKey = String(parsed?.server?.root_api_key || '').trim()
    if (parsed?.server?.port) confPort = Number(parsed.server.port) || 1933
  } catch {
    // ov.conf 不存在（如 Docker 外部容器部署）则继续探测候选地址
  }

  const candidates = opts?.candidateUrls || Array.from(
    new Set([
      env.OPENVIKING_API_BASE,
      `http://127.0.0.1:${confPort}`,
      'http://openviking:1933',
      'http://127.0.0.1:1933',
    ].filter(Boolean)),
  )

  let reachableUrl: string | null = null
  for (const url of candidates) {
    if (await probeOpenVikingUrl(url)) {
      reachableUrl = url.replace(/\/+$/, '')
      break
    }
  }

  if (!reachableUrl) {
    return {
      wired: false,
      memoryEnabled: env.OPENVIKING_MEMORY_ENABLED,
      reason: 'OpenViking 服务未监听，保持内置 PG 记忆引擎',
    }
  }

  const finalKey = confApiKey || env.OPENVIKING_API_KEY
  applyRuntimeOpenVikingConfig({
    apiBase: reachableUrl,
    ...(finalKey ? { apiKey: finalKey } : {}),
    memoryEnabled: true,
  })

  const runtime = detectRuntimeMode()
  if (runtime.runtimeMode === 'host') {
    const apiEnvPath = opts?.envFilePath || resolve(repoRoot(), 'apps', 'api', '.env')
    const updates: Record<string, string> = {
      OPENVIKING_MEMORY_ENABLED: 'true',
      OPENVIKING_API_BASE: reachableUrl,
    }
    if (finalKey) updates.OPENVIKING_API_KEY = finalKey
    await upsertEnvFile(apiEnvPath, updates).catch(() => undefined)
  }

  return {
    wired: true,
    baseUrl: reachableUrl,
    memoryEnabled: true,
    reason: '已自动接通 OpenViking 记忆引擎并激活运行时开关',
  }
}

/**
 * 探测并自动注册/申请 WeKnora API Key，再写入 ai_config（kb.provider / kb.baseUrl / kb.apiKey）
 */
export async function autoProvisionAndWireWeKnora(opts?: {
  candidateUrls?: string[]
  credsFilePath?: string
}): Promise<AutoWireResult['weknora']> {
  const existing = await getKbConfig()
  const candidates = opts?.candidateUrls || Array.from(
    new Set([
      existing.provider === 'weknora' ? existing.baseUrl : '',
      process.env.LEYOVA_KB_BASE_URL || '',
      'http://127.0.0.1:18080',
      'http://weknora:8080',
    ].filter(Boolean)),
  )

  let baseUrl = ''
  for (const url of candidates) {
    const probe = await probeWeKnoraHttp(url)
    if (probe.healthy) {
      baseUrl = normalizeKbBaseUrl(url)
      break
    }
  }

  if (!baseUrl) {
    return { wired: false, reason: 'WeKnora 服务暂未监听，保持内置 PG 知识平台' }
  }

  // 若已有可用 WeKnora Key，验证是否有效，有效则不重复创建
  if (existing.provider === 'weknora' && existing.apiKey) {
    try {
      const checkRes = await fetch(`${baseUrl}/api/v1/knowledge-bases`, {
        headers: { 'X-API-Key': existing.apiKey },
        signal: AbortSignal.timeout(4000),
      })
      if (checkRes.ok) {
        if (existing.baseUrl !== baseUrl) {
          await saveKbConfigSystem({ provider: 'weknora', baseUrl })
        }
        return { wired: true, baseUrl, reason: '已复用现有可用 WeKnora 凭证' }
      }
    } catch {
      // 继续尝试重新签发 Key
    }
  }

  const credsPath = opts?.credsFilePath || resolve(repoRoot(), 'services', 'weknora', '.leyova-service-creds.json')
  let creds: WeKnoraCredsFile | null = null
  try {
    creds = JSON.parse(await readFile(credsPath, 'utf8')) as WeKnoraCredsFile
  } catch {
    creds = null
  }

  if (!creds?.email || !creds?.password) {
    creds = {
      email: 'leyova-admin@weknora.local',
      username: 'leyova_admin',
      password: generateStrongWeKnoraPassword(),
    }
  }

  let loginData = await loginWeKnora(baseUrl, creds.email, creds.password)
  if (!loginData) {
    // 尝试注册服务账号（WeKnora 默认开启 DISABLE_REGISTRATION=false）
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: creds.username,
        email: creds.email,
        password: creds.password,
      }),
      signal: AbortSignal.timeout(8000),
    }).catch(() => null)

    if (regRes && regRes.ok) {
      loginData = await loginWeKnora(baseUrl, creds.email, creds.password)
    }
  }

  if (!loginData?.token || !loginData.tenantId) {
    await saveKbConfigSystem({ provider: 'weknora', baseUrl })
    return {
      wired: false,
      baseUrl,
      reason: 'WeKnora 服务在线并已写入地址，但未自动开通 API Key（请登录 WeKnora 创建并回填 X-API-Key）',
    }
  }

  const keyRes = await fetch(`${baseUrl}/api/v1/tenants/${loginData.tenantId}/api-keys`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${loginData.token}`,
    },
    body: JSON.stringify({
      name: 'leyova-auto',
      full_access: true,
    }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)

  const keyJson = keyRes ? ((await keyRes.json().catch(() => null)) as { data?: { token?: string; api_key?: string } } | null) : null
  const apiKey = String(keyJson?.data?.token || keyJson?.data?.api_key || '').trim()
  if (!keyRes?.ok || !apiKey) {
    await saveKbConfigSystem({ provider: 'weknora', baseUrl })
    return {
      wired: false,
      baseUrl,
      reason: '已登录 WeKnora 但签发 API Key 失败，请登录 WeKnora 手动创建并回填',
    }
  }

  creds.apiKey = apiKey
  creds.tenantId = loginData.tenantId
  try {
    await mkdir(dirname(credsPath), { recursive: true })
    await writeFile(credsPath, JSON.stringify({ email: creds.email, username: creds.username, password: creds.password, tenantId: creds.tenantId }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    })
  } catch {
    // 容器 read_only 下仅写 DB 即可
  }

  await saveKbConfigSystem({
    provider: 'weknora',
    baseUrl,
    apiKey,
  })

  return {
    wired: true,
    baseUrl,
    reason: '已自动完成 WeKnora 服务账号初始化、API Key 签发与绑定',
  }
}

async function loginWeKnora(
  baseUrl: string,
  email: string,
  password: string,
): Promise<{ token: string; tenantId: number } | null> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null)

  if (!res || !res.ok) return null
  const data = (await res.json().catch(() => null)) as {
    token?: string
    active_tenant?: { id?: number }
    user?: { tenant_id?: number }
    memberships?: Array<{ tenant_id?: number }>
  } | null
  const token = String(data?.token || '').trim()
  const tenantId = Number(
    data?.active_tenant?.id || data?.user?.tenant_id || data?.memberships?.[0]?.tenant_id || 0,
  )
  if (!token || !tenantId) return null
  return { token, tenantId }
}

async function saveKbConfigSystem(opts: {
  provider: 'weknora'
  baseUrl: string
  apiKey?: string
}): Promise<void> {
  const pairs: Array<[string, string]> = [
    ['kb.provider', opts.provider],
    ['kb.baseUrl', normalizeKbBaseUrl(opts.baseUrl)],
  ]
  if (opts.apiKey) {
    pairs.push(['kb.apiKey', opts.apiKey])
  }
  await withSystemRlsContext(1, async (client) => {
    for (const [k, v] of pairs) {
      await client.query(
        `INSERT INTO ai_config (config_key, config_value)
         VALUES ($1, $2)
         ON CONFLICT (config_key) DO UPDATE SET config_value = EXCLUDED.config_value, updated_at = now()`,
        [k, v],
      )
    }
  })
  invalidateKbConfigCache()
}

export async function autoWireExternalAiServices(): Promise<AutoWireResult> {
  const [openviking, weknora] = await Promise.all([
    wireOpenVikingService(),
    autoProvisionAndWireWeKnora(),
  ])
  return { openviking, weknora }
}

export async function inspectExternalAiServices(): Promise<ExternalAiServicesStatus> {
  const home = process.env.HOME || '/home/odlive'
  const pool = getPool()
  const runtime = detectRuntimeMode()

  const [ov, kbCfg, pgExts, hasUv, hasGo, hasNode, hasPm2, hasRedis, hasOllama] = await Promise.all([
    probeOpenVikingStatus(),
    getKbConfig(),
    pool
      .query<{ name: string }>(
        `SELECT name FROM pg_available_extensions WHERE name IN ('vector', 'pg_search')`,
      )
      .then((r) => r.rows.map((x) => x.name))
      .catch(() => [] as string[]),
    hasBinary('uv', [`${home}/.local/bin/uv`]),
    hasBinary('go', [`${home}/.local/go/bin/go`, '/usr/local/go/bin/go']),
    hasBinary('node'),
    hasBinary('pm2'),
    hasBinary('redis-server'),
    hasBinary('ollama', [`${home}/ollama/bin/ollama`]),
  ])

  const weknoraRecommendedUrl = runtime.runtimeMode === 'docker' ? 'http://weknora:8080' : 'http://127.0.0.1:18080'
  const weknoraCheckUrl = kbCfg.provider === 'weknora' && kbCfg.baseUrl ? kbCfg.baseUrl : weknoraRecommendedUrl
  const wkProbe = await probeWeKnoraHttp(weknoraCheckUrl)

  return {
    checkedAt: new Date().toISOString(),
    runtimeMode: runtime.runtimeMode,
    deploySupported: runtime.deploySupported,
    deployUnsupportedReason: runtime.reason,
    hostCapabilities: {
      hasUv,
      hasGo,
      hasNode,
      hasPm2,
      hasRedis,
      hasOllama,
      hasPgVector: pgExts.includes('vector'),
      hasPgSearch: pgExts.includes('pg_search'),
    },
    openviking: {
      ...ov,
      apiKeyConfigured: Boolean(env.OPENVIKING_API_KEY),
    },
    weknora: {
      providerActive: kbCfg.provider === 'weknora',
      reachable: wkProbe.reachable,
      healthy: wkProbe.healthy,
      apiKeyConfigured: kbCfg.provider === 'weknora' && Boolean(kbCfg.apiKey),
      baseUrl: weknoraCheckUrl,
      recommendedUrl: weknoraRecommendedUrl,
      modeHint: pgExts.includes('pg_search') ? 'native-standard' : 'native-lite',
      error: wkProbe.error,
    },
    deployJob: {
      ...deployState,
      logs: deployState.logs.slice(-80),
    },
  }
}

const TARGET_TO_ARG: Record<DeployTarget, string> = {
  all: 'deploy-all',
  openviking: 'deploy-openviking',
  'weknora-auto': 'deploy-weknora-auto',
  'weknora-lite': 'deploy-weknora-lite',
  'weknora-standard': 'deploy-weknora-standard',
}

export function startAiServiceDeploy(target: DeployTarget): {
  accepted: boolean
  message: string
  job: ExternalAiServicesStatus['deployJob']
} {
  const runtime = detectRuntimeMode()
  if (!runtime.deploySupported) {
    return {
      accepted: false,
      message: runtime.reason || '当前运行环境不支持宿主机脚本一键部署',
      job: { ...deployState, logs: deployState.logs.slice(-80) },
    }
  }

  if (deployState.status === 'running') {
    return {
      accepted: false,
      message: `已有部署任务 (${deployState.target}) 正在运行，请等待其完成`,
      job: { ...deployState, logs: deployState.logs.slice(-80) },
    }
  }

  const scriptPath = resolve(repoRoot(), 'scripts', 'ai-services.sh')
  const scriptArg = TARGET_TO_ARG[target]

  deployState.status = 'running'
  deployState.target = target
  deployState.startedAt = new Date().toISOString()
  deployState.finishedAt = null
  deployState.exitCode = null
  deployState.logs = [`[${new Date().toISOString()}] 启动非 Docker 部署任务: ${target}`]

  const child = spawn('bash', [scriptPath, scriptArg], {
    cwd: repoRoot(),
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const pushLines = (chunk: Buffer) => {
    const lines = chunk
      .toString('utf8')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter(Boolean)
    if (lines.length === 0) return
    for (const l of lines) pushDeployLog(l)
  }

  child.stdout?.on('data', pushLines)
  child.stderr?.on('data', pushLines)

  child.on('error', (err) => {
    pushDeployLog(`[error] ${err.message}`)
    deployState.status = 'failed'
    deployState.finishedAt = new Date().toISOString()
    deployState.exitCode = -1
  })

  child.on('close', (code) => {
    void (async () => {
      const exitCode = code ?? -1
      if (exitCode === 0) {
        try {
          if (target === 'all' || target === 'openviking') {
            const ovRes = await wireOpenVikingService()
            pushDeployLog(`[auto-wire] OpenViking: ${ovRes.reason}`)
          }
          if (target === 'all' || target.startsWith('weknora')) {
            const wkRes = await autoProvisionAndWireWeKnora()
            pushDeployLog(`[auto-wire] WeKnora: ${wkRes.reason}`)
          }
        } catch (wireErr) {
          pushDeployLog(`[auto-wire] 警告: ${(wireErr as Error)?.message || '自动接线异常'}`)
        }
      }
      deployState.exitCode = exitCode
      deployState.finishedAt = new Date().toISOString()
      deployState.status = exitCode === 0 ? 'succeeded' : 'failed'
      pushDeployLog(`[${new Date().toISOString()}] 任务结束，退出码 ${deployState.exitCode}`)
    })()
  })

  return {
    accepted: true,
    message: `已启动 ${target} 部署任务（完成后将自动写入密钥并接入）`,
    job: { ...deployState, logs: deployState.logs.slice(-80) },
  }
}
