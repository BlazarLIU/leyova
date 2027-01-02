/**
 * services/deployment-readiness.ts — 首次部署统一就绪清单、平台人工兜底与一键收口编排
 */

import { env } from '../config/env.js'
import { getPool, withSystemRlsContext, type DbExecutor } from '../lib/db.js'
import { connectorCatalog } from '../integrations/connectors.js'
import {
  autoWireExternalAiServices,
  detectRuntimeMode,
  inspectExternalAiServices,
  startAiServiceDeploy,
} from './ai-services-manager.js'
import {
  BUILTIN_MCP_SLUG,
  ensureBuiltinMcpPlugin,
  resolveBuiltinMcpEndpoint,
} from './mcp-plugin-manager.js'

export type BootstrapTarget = 'core' | 'external-ai' | 'mcp' | 'platform-fallback'

export interface DeploymentReadinessReport {
  core: {
    api: 'ok' | 'error'
    web: 'ok' | 'unknown'
    db: 'ok' | 'error'
    standaloneMcp: 'ok' | 'unknown'
  }
  internalCapabilities: {
    localKb: boolean
    localMemory: boolean
  }
  externalAi: {
    runtimeMode: 'docker' | 'host'
    deploySupported: boolean
    deployUnsupportedReason?: string
    deployJobStatus: string
    openviking: { installed: boolean; reachable: boolean; wired: boolean; reason?: string }
    weknora: { installed: boolean; reachable: boolean; wired: boolean; reason?: string }
    fallbackActive: boolean
  }
  mcp: {
    builtinRegistered: boolean
    builtinHealthy: boolean
    endpoint: string
  }
  plugins: {
    total: number
    enabled: number
    healthy: number
  }
  platforms: {
    enabledPlatforms: number
    shops: number
    manualOnlyShops: number
    unconfiguredShops: number
    connectorsProbe: Array<{ key: string; name: string; configured: boolean; ok?: boolean; message?: string }>
  }
  ready: boolean
  nextActions: string[]
}

/**
 * 将缺凭证的未授权有效店铺切为 manual_only，确保无 OAuth 凭证时也能直接手工上传数据
 */
export async function ensureManualFallbackShops(
  db: DbExecutor,
  tenantId = 1,
): Promise<{ updatedCount: number }> {
  const { rows } = await db.query<{ id: number }>(
    `UPDATE public.dim_shop
        SET auth_status = 'manual_only',
            updated_at = now()
      WHERE tenant_id = $1
        AND status = 'active'
        AND (auth_status IS NULL OR auth_status = '' OR auth_status = 'unauthorized')
        AND COALESCE(auth_token_info->>'accessToken', '') = ''
    RETURNING id`,
    [tenantId],
  )
  return { updatedCount: rows.length }
}

async function probeLocalHttpOk(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) })
    return res.ok
  } catch {
    return false
  }
}

export async function inspectDeploymentReadiness(tenantId = 1): Promise<DeploymentReadinessReport> {
  const pool = getPool()
  let dbOk = false
  let pgVectorOk = false
  try {
    const { rows } = await pool.query<{ has_vec: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_vec`,
    )
    dbOk = true
    pgVectorOk = Boolean(rows[0]?.has_vec)
  } catch {
    dbOk = false
  }

  const standaloneMcpUrl =
    process.env.LEYOVA_IN_DOCKER === 'true'
      ? `http://mcp:${env.MCP_PORT}/health`
      : `http://127.0.0.1:${env.MCP_PORT}/health`
  const [extAi, standaloneMcpOk] = await Promise.all([
    inspectExternalAiServices().catch(() => null),
    probeLocalHttpOk(standaloneMcpUrl),
  ])

  let builtinRegistered = false
  let builtinHealthy = false
  let pluginCounts = { total: 0, enabled: 0, healthy: 0 }
  let platformStats = { enabledPlatforms: 0, shops: 0, manualOnlyShops: 0, unconfiguredShops: 0 }
  let configuredConnectorSet = new Set<string>()

  if (dbOk) {
    try {
      await withSystemRlsContext(tenantId, async (client) => {
        // 确保内置 MCP 网关插件在查询就绪状态时已就绪
        await ensureBuiltinMcpPlugin(client, tenantId).catch(() => undefined)
        const pluginRes = await client.query<{
          total: number
          enabled: number
          healthy: number
          builtin_reg: boolean
          builtin_ok: boolean
        }>(
          `SELECT
             count(*)::int AS total,
             count(*) FILTER (WHERE enabled)::int AS enabled,
             count(*) FILTER (WHERE enabled AND health_status = 'healthy')::int AS healthy,
             bool_or(slug = $2 AND is_builtin) AS builtin_reg,
             bool_or(slug = $2 AND is_builtin AND enabled AND health_status = 'healthy') AS builtin_ok
           FROM public.mcp_plugins
           WHERE tenant_id = $1`,
          [tenantId, BUILTIN_MCP_SLUG],
        )
        const pr = pluginRes.rows[0]
        if (pr) {
          pluginCounts = {
            total: Number(pr.total) || 0,
            enabled: Number(pr.enabled) || 0,
            healthy: Number(pr.healthy) || 0,
          }
          builtinRegistered = Boolean(pr.builtin_reg)
          builtinHealthy = Boolean(pr.builtin_ok)
        }

        const platRes = await client.query<{
          enabled_platforms: number
          shops: number
          manual_only_shops: number
          unconfigured_shops: number
        }>(
          `SELECT
             (SELECT count(*)::int FROM public.system_platform_configs WHERE is_enabled) AS enabled_platforms,
             count(*) FILTER (WHERE status = 'active')::int AS shops,
             count(*) FILTER (WHERE status = 'active' AND auth_status = 'manual_only')::int AS manual_only_shops,
             count(*) FILTER (
               WHERE status = 'active'
                 AND COALESCE(auth_token_info->>'accessToken', '') = ''
                 AND auth_status <> 'manual_only'
             )::int AS unconfigured_shops
           FROM public.dim_shop
           WHERE tenant_id = $1`,
          [tenantId],
        )
        const ps = platRes.rows[0]
        if (ps) {
          platformStats = {
            enabledPlatforms: Number(ps.enabled_platforms) || 0,
            shops: Number(ps.shops) || 0,
            manualOnlyShops: Number(ps.manual_only_shops) || 0,
            unconfiguredShops: Number(ps.unconfigured_shops) || 0,
          }
        }

        const connRes = await client.query<{ platform: string }>(
          `SELECT ic.platform
             FROM public.integration_connections ic
             JOIN public.integration_credentials cred ON cred.connection_id = ic.id
            WHERE ic.tenant_id = $1`,
          [tenantId],
        ).catch(() => ({ rows: [] as Array<{ platform: string }> }))
        configuredConnectorSet = new Set(connRes.rows.map((r) => r.platform))
      })
    } catch {
      // ignore during pre-migration bootstrap
    }
  }

  const runtime = detectRuntimeMode()
  const ovHealthy = Boolean(extAi?.openviking.healthy)
  const ovWired = Boolean(extAi?.openviking.healthy && extAi?.openviking.memoryEnabled)
  const wkHealthy = Boolean(extAi?.weknora.healthy)
  const wkWired = Boolean(extAi?.weknora.healthy && extAi?.weknora.providerActive && extAi?.weknora.apiKeyConfigured)

  const connectorsProbe = connectorCatalog()
    .filter((c) => c.category === 'platform' || c.category === 'advertising')
    .map((c) => {
      const configured = configuredConnectorSet.has(c.platform)
      return {
        key: c.platform,
        name: c.name,
        configured,
        ok: configured ? undefined : false,
        message: configured ? '已配置凭证' : '未配置（可在系统集成中心或平台管理填写）',
      }
    })

  const nextActions: string[] = []
  if (!dbOk) nextActions.push('请确认 PostgreSQL 数据库连接正常并执行数据库迁移')
  if (!ovWired || !wkWired) {
    nextActions.push(
      runtime.deploySupported
        ? '可点击一键部署并接入外部记忆/知识库，不安装时主链路自动使用内置 PG 能力'
        : '如需外部增强引擎，请在宿主机执行 ./scripts/bootstrap.sh --mode docker 后点击重新检测',
    )
  }
  if (platformStats.unconfiguredShops > 0) {
    nextActions.push(`有 ${platformStats.unconfiguredShops} 家店铺缺少平台凭证，建议自动设为人工上传模式`)
  }

  return {
    core: {
      api: 'ok',
      web: 'ok',
      db: dbOk ? 'ok' : 'error',
      standaloneMcp: standaloneMcpOk ? 'ok' : 'unknown',
    },
    internalCapabilities: {
      localKb: dbOk && pgVectorOk,
      localMemory: dbOk,
    },
    externalAi: {
      runtimeMode: extAi?.runtimeMode || runtime.runtimeMode,
      deploySupported: extAi?.deploySupported ?? runtime.deploySupported,
      deployUnsupportedReason: extAi?.deployUnsupportedReason ?? runtime.reason,
      deployJobStatus: extAi?.deployJob.status || 'idle',
      openviking: {
        installed: Boolean(extAi?.openviking.reachable || extAi?.openviking.healthy),
        reachable: Boolean(extAi?.openviking.reachable),
        wired: ovWired,
        reason: extAi?.openviking.error || (ovHealthy && !ovWired ? '已在线但尚未开启开关' : undefined),
      },
      weknora: {
        installed: Boolean(extAi?.weknora.reachable || extAi?.weknora.healthy),
        reachable: Boolean(extAi?.weknora.reachable),
        wired: wkWired,
        reason: extAi?.weknora.error || (wkHealthy && !wkWired ? '已在线但尚未绑定 API Key' : undefined),
      },
      fallbackActive: !ovWired || !wkWired,
    },
    mcp: {
      builtinRegistered,
      builtinHealthy,
      endpoint: resolveBuiltinMcpEndpoint(),
    },
    plugins: pluginCounts,
    platforms: {
      ...platformStats,
      connectorsProbe,
    },
    ready: dbOk && builtinRegistered,
    nextActions,
  }
}

export async function runBootstrapSetup(opts: {
  targets?: BootstrapTarget[]
  tenantId?: number
}): Promise<{
  mode: 'docker' | 'host'
  accepted: boolean
  command?: string
  hint?: string
  mcpRegistered: boolean
  manualFallbackUpdated: number
  autoWireResult?: Awaited<ReturnType<typeof autoWireExternalAiServices>>
  deployTriggered?: string
}> {
  const tenantId = opts.tenantId ?? 1
  const targets = new Set<BootstrapTarget>(
    opts.targets && opts.targets.length > 0
      ? opts.targets
      : ['core', 'mcp', 'platform-fallback', 'external-ai'],
  )

  let mcpRegistered = false
  let manualFallbackUpdated = 0

  await withSystemRlsContext(tenantId, async (client) => {
    if (targets.has('core') || targets.has('mcp')) {
      const row = await ensureBuiltinMcpPlugin(client, tenantId)
      mcpRegistered = Boolean(row?.id)
    }
    if (targets.has('core') || targets.has('platform-fallback')) {
      const fb = await ensureManualFallbackShops(client, tenantId)
      manualFallbackUpdated = fb.updatedCount
    }
  })

  const runtime = detectRuntimeMode()
  if (!targets.has('external-ai')) {
    return {
      mode: runtime.runtimeMode,
      accepted: true,
      mcpRegistered,
      manualFallbackUpdated,
    }
  }

  // 先尝试对已存在/容器内运行的服务执行无痛自动接线
  const autoWireResult = await autoWireExternalAiServices().catch(() => undefined)
  const bothWired = Boolean(autoWireResult?.openviking.wired && autoWireResult?.weknora.wired)
  if (bothWired) {
    return {
      mode: runtime.runtimeMode,
      accepted: true,
      mcpRegistered,
      manualFallbackUpdated,
      autoWireResult,
    }
  }

  if (!runtime.deploySupported) {
    return {
      mode: 'docker',
      accepted: false,
      command: './scripts/bootstrap.sh --mode docker',
      hint: '请在宿主机执行一键部署命令拉起外部服务，完成后点击重新检测（内置能力已就绪，可先直接使用）',
      mcpRegistered,
      manualFallbackUpdated,
      autoWireResult,
    }
  }

  // 宿主机模式触发缺项一键部署
  const missingOv = !autoWireResult?.openviking.wired
  const missingWk = !autoWireResult?.weknora.wired
  const deployTarget = missingOv && missingWk ? 'all' : missingOv ? 'openviking' : 'weknora-auto'
  const deployRes = startAiServiceDeploy(deployTarget)

  return {
    mode: 'host',
    accepted: deployRes.accepted,
    hint: deployRes.message,
    mcpRegistered,
    manualFallbackUpdated,
    autoWireResult,
    deployTriggered: deployTarget,
  }
}
