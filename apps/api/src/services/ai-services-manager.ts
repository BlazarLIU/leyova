/**
 * services/ai-services-manager.ts — 外部 AI 服务（OpenViking / WeKnora）非 Docker 检测与一键部署编排
 */

import { execFile, spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { getPool } from '../lib/db.js'
import { env } from '../config/env.js'
import { getKbConfig } from '../lib/kb-client.js'
import { probeOpenVikingStatus } from '../lib/openviking-client.js'

const execFileAsync = promisify(execFile)

export type DeployTarget = 'openviking' | 'weknora-lite' | 'weknora-standard'

export interface ExternalAiServicesStatus {
  checkedAt: string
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
  const clean = baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/i, '')
    .replace(/\/+$/, '')
  for (const path of ['/health', '/api/v1/health', '/']) {
    try {
      const res = await fetch(`${clean}${path}`, { signal: AbortSignal.timeout(2500) })
      if (res.ok) return { reachable: true, healthy: true }
      if (res.status < 500) return { reachable: true, healthy: true }
    } catch {
      // try next path
    }
  }
  return { reachable: false, healthy: false, error: '服务未监听或不可达' }
}

export async function inspectExternalAiServices(): Promise<ExternalAiServicesStatus> {
  const home = process.env.HOME || '/home/odlive'
  const pool = getPool()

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

  const weknoraRecommendedUrl = 'http://127.0.0.1:18080'
  const weknoraCheckUrl = kbCfg.provider === 'weknora' && kbCfg.baseUrl ? kbCfg.baseUrl : weknoraRecommendedUrl
  const wkProbe = await probeWeKnoraHttp(weknoraCheckUrl)

  return {
    checkedAt: new Date().toISOString(),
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
  openviking: 'deploy-openviking',
  'weknora-lite': 'deploy-weknora-lite',
  'weknora-standard': 'deploy-weknora-standard',
}

export function startAiServiceDeploy(target: DeployTarget): {
  accepted: boolean
  message: string
  job: ExternalAiServicesStatus['deployJob']
} {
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
    deployState.logs.push(...lines)
    if (deployState.logs.length > 200) {
      deployState.logs.splice(0, deployState.logs.length - 200)
    }
  }

  child.stdout?.on('data', pushLines)
  child.stderr?.on('data', pushLines)

  child.on('error', (err) => {
    deployState.logs.push(`[error] ${err.message}`)
    deployState.status = 'failed'
    deployState.finishedAt = new Date().toISOString()
    deployState.exitCode = -1
  })

  child.on('close', (code) => {
    deployState.exitCode = code ?? -1
    deployState.finishedAt = new Date().toISOString()
    deployState.status = code === 0 ? 'succeeded' : 'failed'
    deployState.logs.push(`[${new Date().toISOString()}] 任务结束，退出码 ${deployState.exitCode}`)
  })

  return {
    accepted: true,
    message: `已启动 ${target} 非 Docker 部署`,
    job: { ...deployState, logs: deployState.logs.slice(-80) },
  }
}
