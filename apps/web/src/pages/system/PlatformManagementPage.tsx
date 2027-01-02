import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import { Settings, CheckCircle, XCircle, Store, Shield, KeyRound, RefreshCw, ExternalLink, X, Lock, AlertTriangle, CheckCircle2, Sparkles } from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { ShareChart } from '@/components/charts'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

interface AutomationHealth {
  engineActive: boolean
  mode: 'embedded' | 'worker' | 'inactive'
  yesterdayDate: string
  yesterdayAggregated: boolean
  yesterdayFactRows: number
  yesterdayAggRows: number
  lastComplianceScanAt: string | null
  shopSyncStatus: Array<{
    shopId: number
    shopName: string
    platformCode: string
    platformName: string
    authStatus: string
    lastSyncAt: string | null
    lastStatus: 'ok' | 'manual_only' | 'needs_auth' | 'error' | 'pending'
    insertedRows: number
    humanTitle: string
    humanHint: string
  }>
}

interface ShopAccessInfo {
  id: number
  name: string
  status: string
  authStatus: 'authorized' | 'manual_only' | 'unauthorized' | string
  hasCredentials?: boolean
  appKeyMasked?: string
  authorizedAt?: string | null
}

interface PlatformRow {
  platform_code: string
  platform_name: string
  category: 'live' | 'shelf' | 'content'
  is_enabled: boolean
  sort_order: number
  shops: ShopAccessInfo[]
  capabilities: {
    supportsLive: boolean
    supportsShelf: boolean
    supportsContent: boolean
    supportsAds: boolean
    supportsAutoSync: boolean
    supportsManualUpload: boolean
  } | null
}

interface PermissionRow {
  id: number
  role_id: number
  role_code: string
  role_name: string
  platform_code: string
  platform_name: string
  allowed_modules: string[]
}

const CATEGORY_LABEL: Record<string, string> = { live: '直播电商', shelf: '货架电商', content: '内容种草' }
const CATEGORY_VARIANT: Record<string, 'info' | 'success' | 'warning'> = {
  live: 'info', shelf: 'success', content: 'warning',
}

export function PlatformManagementPage() {
  const { refreshPlatforms } = usePlatform()
  const [platforms, setPlatforms] = useState<PlatformRow[]>([])
  const [perms, setPerms] = useState<PermissionRow[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState<string | null>(null)
  const [syncingShopId, setSyncingShopId] = useState<number | null>(null)
  const [applyingFallback, setApplyingFallback] = useState(false)
  const [automationHealth, setAutomationHealth] = useState<AutomationHealth | null>(null)
  const [runningCatchup, setRunningCatchup] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  // 凭证 / OAuth 弹窗状态
  const [activeShop, setActiveShop] = useState<{ platformCode: string; platformName: string; shop: ShopAccessInfo } | null>(null)
  const [modalTab, setModalTab] = useState<'oauth' | 'direct'>('oauth')
  const [appKey, setAppKey] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [accessToken, setAccessToken] = useState('')
  const [refreshToken, setRefreshToken] = useState('')
  const [authStatus, setAuthStatus] = useState<'authorized' | 'manual_only' | 'unauthorized'>('authorized')
  const [redirectUri, setRedirectUri] = useState('')
  const [oauthUrl, setOauthUrl] = useState('')
  const [oauthCode, setOauthCode] = useState('')
  const [submittingCreds, setSubmittingCreds] = useState(false)
  const [modalErr, setModalErr] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [p, m, health] = await Promise.all([
        api.get<PlatformRow[]>('/platforms'),
        api.get<PermissionRow[]>('/platforms/permissions').catch(() => []),
        api.get<AutomationHealth>('/system/automation-health').catch(() => null),
      ])
      setPlatforms(p || [])
      setPerms(m || [])
      setAutomationHealth(health)
    } catch (e: any) {
      setMsg(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const handleRunCatchup = async () => {
    setRunningCatchup(true)
    try {
      const res = await api.post<{ targetDate: string }>('/system/automation-catchup', {})
      setMsg(`已完成 ${res?.targetDate || '昨日'} 经营数据自动同步与汇总补齐`)
      await load()
    } catch (e: any) {
      setMsg(e?.message || '自动补齐失败')
    } finally {
      setRunningCatchup(false)
    }
  }

  useEffect(() => { load() }, [load])

  const openCredentialModal = (platformCode: string, platformName: string, shop: ShopAccessInfo) => {
    setActiveShop({ platformCode, platformName, shop })
    setModalTab('oauth')
    setAppKey('')
    setAppSecret('')
    setAccessToken('')
    setRefreshToken('')
    setAuthStatus(shop.authStatus === 'manual_only' ? 'authorized' : (shop.authStatus as any) || 'authorized')
    setRedirectUri(`${window.location.origin}/api/v1/platforms/${platformCode}/oauth/callback`)
    setOauthUrl('')
    setOauthCode('')
    setModalErr(null)
  }

  const togglePlatform = async (code: string, enabled: boolean) => {
    setSaving(code)
    try {
      await api.put(`/platforms/${code}`, { is_enabled: enabled })
      setMsg(`已${enabled ? '启用' : '停用'}该平台，全站相关入口将同步${enabled ? '显示' : '隐藏'}`)
      await load()
      await refreshPlatforms()
    } catch (e: any) {
      setMsg(e?.message || '操作失败')
    } finally {
      setSaving(null)
    }
  }

  const handleGenerateOAuthUrl = async () => {
    if (!activeShop) return
    setSubmittingCreds(true)
    setModalErr(null)
    try {
      const params = new URLSearchParams({ shopId: String(activeShop.shop.id) })
      if (redirectUri.trim()) params.set('redirectUri', redirectUri.trim())
      if (appKey.trim()) params.set('appKey', appKey.trim())
      const res = await api.get<{ authorizeUrl: string }>(
        `/platforms/${activeShop.platformCode}/oauth/url?${params.toString()}`,
      )
      setOauthUrl(res.authorizeUrl)
    } catch (e: any) {
      setModalErr(e?.message || '生成授权地址失败')
    } finally {
      setSubmittingCreds(false)
    }
  }

  const handleOAuthExchange = async () => {
    if (!activeShop) return
    setSubmittingCreds(true)
    setModalErr(null)
    try {
      const res = await api.post<{ appKeyMasked: string; accessTokenMasked: string }>(
        `/platforms/${activeShop.platformCode}/oauth/callback`,
        {
          shopId: activeShop.shop.id,
          code: oauthCode.trim(),
          ...(appKey.trim() ? { appKey: appKey.trim() } : {}),
          ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
        },
      )
      setMsg(`店铺 [${activeShop.shop.name}] OAuth 授权绑定成功（AccessToken: ${res.accessTokenMasked}）`)
      setActiveShop(null)
      await load()
    } catch (e: any) {
      setModalErr(e?.message || 'OAuth 授权码换取 Token 失败')
    } finally {
      setSubmittingCreds(false)
    }
  }

  const handleSaveDirectCredentials = async () => {
    if (!activeShop) return
    setSubmittingCreds(true)
    setModalErr(null)
    try {
      const res = await api.post<{ authStatus: string; accessTokenMasked: string }>(
        `/platforms/${activeShop.platformCode}/shops/${activeShop.shop.id}/credentials`,
        {
          authStatus,
          ...(appKey.trim() ? { appKey: appKey.trim() } : {}),
          ...(appSecret.trim() ? { appSecret: appSecret.trim() } : {}),
          ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
          ...(refreshToken.trim() ? { refreshToken: refreshToken.trim() } : {}),
        },
      )
      setMsg(
        authStatus === 'manual_only'
          ? `店铺 [${activeShop.shop.name}] 已切回仅手动上传模式`
          : `店铺 [${activeShop.shop.name}] API 凭证已 AES-256-GCM 加密更新（状态: ${res.authStatus}）`,
      )
      setActiveShop(null)
      await load()
    } catch (e: any) {
      setModalErr(e?.message || '凭证保存失败')
    } finally {
      setSubmittingCreds(false)
    }
  }

  const handleTriggerSync = async (platformCode: string, shop: ShopAccessInfo) => {
    setSyncingShopId(shop.id)
    try {
      const res = await api.post<{
        summary: { completed: number; skipped: number; failed: number }
        results: Array<{ status: string; insertedRows: number; reason?: string; error?: string }>
      }>('/ingest/sync', { platformCode, shopId: shop.id, dataType: 'trade' })
      const job = res?.results?.[0]
      if (job?.status === 'completed') {
        setMsg(`店铺 [${shop.name}] 交易 API 同步完成：入库 ${job.insertedRows} 条日维度记录`)
      } else if (job?.status === 'skipped') {
        setMsg(`店铺 [${shop.name}] 已安全跳过同步：${job.reason || '未启用或仅手动上传'}`)
      } else {
        setMsg(`店铺 [${shop.name}] 同步未完成：${job?.error || job?.reason || '未知原因'}`)
      }
    } catch (e: any) {
      setMsg(e?.message || '触发同步失败')
    } finally {
      setSyncingShopId(null)
    }
  }

  const handleManualFallback = async () => {
    setApplyingFallback(true)
    try {
      const res = await api.post<{ updatedCount: number }>('/platforms/shops/manual-fallback', {})
      setMsg(
        res.updatedCount > 0
          ? `已将 ${res.updatedCount} 家未配置凭证的店铺设为人工上传模式（无需外部凭证即可上传 CSV/Excel）`
          : '当前所有缺凭证店铺均已处于人工上传模式',
      )
      await load()
    } catch (e: any) {
      setMsg(e?.message || '批量设置人工上传模式失败')
    } finally {
      setApplyingFallback(false)
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-6 max-w-400 w-full">
      <motion.div {...fadeIn}>
        <h1 className="text-2xl font-semibold text-(--text-primary)">平台与渠道管理</h1>
        <p className="mt-1 text-sm text-(--text-muted)">
          管理全站平台的启用状态、店铺 OAuth/AES-256-GCM API 凭证绑定与角色权限矩阵
        </p>
      </motion.div>

      {msg && (
        <div className="flex items-center justify-between rounded-lg border border-orbit-success/30 bg-orbit-success/10 p-3 text-sm text-status-ai">
          <span>{msg}</span>
          <button onClick={() => setMsg(null)} className="text-xs text-status-ai hover:text-status-ai">关闭</button>
        </div>
      )}

      {loading ? (
        <div className="py-20 text-center text-sm text-(--text-muted)">加载中…</div>
      ) : (
        <>
          {(() => {
            const allShops = platforms.flatMap((p) => p.shops || [])
            const authorizedCnt = allShops.filter((s) => s.authStatus === 'authorized' && s.hasCredentials).length
            const manualCnt = allShops.filter((s) => s.authStatus === 'manual_only').length
            const unconfiguredCnt = allShops.filter((s) => !s.hasCredentials && s.authStatus !== 'manual_only').length
            return (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orbit-border bg-orbit-surface2 px-4 py-3 text-xs">
                <div className="space-y-0.5">
                  <div className="font-semibold text-(--text-primary)">
                    店铺接入与数据上传兜底：已授权 API {authorizedCnt} 家 · 人工上传模式 {manualCnt} 家 · 待兜底 {unconfiguredCnt} 家
                  </div>
                  <div className="text-(--text-muted)">
                    未授权店铺可设为人工上传模式运行，无需外部连接器凭证即可直接上传 CSV / Excel 数据使用
                  </div>
                </div>
                <button
                  onClick={handleManualFallback}
                  disabled={applyingFallback}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-orbit-border bg-orbit-surface px-3 py-1.5 text-xs font-medium text-(--text-primary) hover:bg-(--hover-bg) disabled:opacity-50"
                >
                  {applyingFallback ? '处理中…' : '将所有未配置凭证的店铺设为人工上传模式'}
                </button>
              </div>
            )
          })()}
          {platforms.length > 0 && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <ShareChart
                title="平台类型分布"
                variant="stacked"
                unit="个"
                data={[
                  { name: '直播电商', value: platforms.filter((p) => p.category === 'live').length },
                  { name: '货架电商', value: platforms.filter((p) => p.category === 'shelf').length },
                  { name: '内容种草', value: platforms.filter((p) => p.category === 'content').length },
                ]}
                caliber={[{ label: '口径', value: '按平台业务类型统计' }]}
              />
              <ShareChart
                title="店铺同步状态分布"
                variant="stacked"
                unit="家"
                data={[
                  { name: '同步正常', value: (automationHealth?.shopSyncStatus || []).filter((s) => s.lastStatus === 'ok').length },
                  { name: '仅手动上传', value: (automationHealth?.shopSyncStatus || []).filter((s) => s.lastStatus === 'manual_only').length },
                  { name: '待授权', value: (automationHealth?.shopSyncStatus || []).filter((s) => s.lastStatus === 'needs_auth').length },
                  { name: '异常', value: (automationHealth?.shopSyncStatus || []).filter((s) => s.lastStatus === 'error').length },
                  { name: '待处理', value: (automationHealth?.shopSyncStatus || []).filter((s) => s.lastStatus === 'pending').length },
                ]}
                caliber={[{ label: '口径', value: '按店铺最近同步状态统计' }]}
              />
            </div>
          )}

          {/* 业务化自动化运维状态总览（零 IT 黑话，替代通用任务队列中心） */}
          {automationHealth && (
            <motion.div {...fadeIn}>
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-status-ai" />
                      <span>数据自动同步与日常汇总状态</span>
                      <Badge variant={automationHealth.yesterdayAggregated ? 'success' : 'warning'}>
                        {automationHealth.yesterdayAggregated ? '昨日汇总就绪' : '昨日数据待补齐'}
                      </Badge>
                    </div>
                    <button
                      onClick={handleRunCatchup}
                      disabled={runningCatchup}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-orbit-primary/40 bg-orbit-primary/15 px-3 py-1.5 text-xs font-medium text-status-brand hover:bg-orbit-primary/25 disabled:opacity-50"
                    >
                      <RefreshCw className={cn('h-3.5 w-3.5', runningCatchup && 'animate-spin')} />
                      {runningCatchup ? '正在补齐昨日数据…' : '一键同步并重算昨日数据'}
                    </button>
                  </div>
                </CardHeader>
                <CardBody>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <div className="rounded-lg border border-orbit-border bg-orbit-surface2 p-3 space-y-1">
                      <div className="text-(--text-muted)">昨日经营汇总 ({automationHealth.yesterdayDate})</div>
                      <div className="flex items-center gap-1.5 font-medium text-(--text-primary)">
                        {automationHealth.yesterdayAggregated ? (
                          <CheckCircle2 className="h-4 w-4 text-status-success" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-status-warning" />
                        )}
                        <span>
                          {automationHealth.yesterdayAggregated
                            ? `已就绪（事实 ${automationHealth.yesterdayFactRows} 条 / 汇总 ${automationHealth.yesterdayAggRows} 条）`
                            : `检测到昨日数据尚未汇总（事实 ${automationHealth.yesterdayFactRows} 条），建议点击右上角补齐`}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-lg border border-orbit-border bg-orbit-surface2 p-3 space-y-1">
                      <div className="text-(--text-muted)">平台规则自动化巡检</div>
                      <div className="font-medium text-(--text-primary)">
                        {automationHealth.lastComplianceScanAt && !isNaN(new Date(automationHealth.lastComplianceScanAt).getTime())
                          ? `最近巡检：${new Date(automationHealth.lastComplianceScanAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
                          : '每日 09:30 / 13:00 / 18:30 自动巡检公开规则'}
                      </div>
                    </div>

                    <div className="rounded-lg border border-orbit-border bg-orbit-surface2 p-3 space-y-1">
                      <div className="text-(--text-muted)">店铺自动拉数健康度</div>
                      <div className="font-medium text-(--text-primary)">
                        {(automationHealth.shopSyncStatus || []).some((s) => s.lastStatus === 'error')
                          ? `${(automationHealth.shopSyncStatus || []).filter((s) => s.lastStatus === 'error').length} 家店铺同步异常，请查看下方指引`
                          : `在线店铺同步正常（共 ${(automationHealth.shopSyncStatus || []).length} 家）`}
                      </div>
                    </div>
                  </div>

                  {(automationHealth.shopSyncStatus || []).some((s) => s.lastStatus === 'error' || s.lastStatus === 'needs_auth') && (
                    <div className="mt-3 space-y-2">
                      {(automationHealth.shopSyncStatus || [])
                        .filter((s) => s.lastStatus === 'error' || s.lastStatus === 'needs_auth')
                        .map((s) => (
                          <div
                            key={s.shopId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-orbit-warning/30 bg-orbit-warning/10 px-3 py-2 text-xs"
                          >
                            <div>
                              <span className="font-semibold text-(--text-primary)">
                                [{s.platformName} · {s.shopName}] {s.humanTitle}：
                              </span>
                              <span className="text-(--text-secondary)">{s.humanHint}</span>
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </CardBody>
              </Card>
            </motion.div>
          )}

          {/* 平台总控 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Settings className="h-4 w-4" /> 平台启停总控
                  <span className="text-xs text-(--text-muted)">停用后，全站导航、大盘、AI 问答、上传模板中的该平台将全部隐藏</span>
                </div>
              </CardHeader>
              <CardBody>
                <div className="space-y-2">
                  {platforms.map((p) => (
                    <div
                      key={p.platform_code}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2.5"
                    >
                      <span className="text-sm font-medium text-(--text-secondary)">{p.platform_name}</span>
                      <Badge variant={CATEGORY_VARIANT[p.category] || 'neutral'}>
                        {CATEGORY_LABEL[p.category] || p.category}
                      </Badge>
                      <span className="font-mono text-[11px] text-(--text-primary)">{p.platform_code}</span>

                      {p.capabilities && (
                        <span className="flex gap-1 text-[10px] text-(--text-muted)">
                          {p.capabilities.supportsLive && <span className="rounded bg-orbit-surface3 px-1.5 py-0.5">直播</span>}
                          {p.capabilities.supportsShelf && <span className="rounded bg-orbit-surface3 px-1.5 py-0.5">货架</span>}
                          {p.capabilities.supportsContent && <span className="rounded bg-orbit-surface3 px-1.5 py-0.5">内容</span>}
                          {p.capabilities.supportsAutoSync && <span className="rounded bg-orbit-success/15 px-1.5 py-0.5 text-status-success">API</span>}
                        </span>
                      )}

                      <span className="text-xs text-(--text-muted)">{p.shops.length} 个店铺</span>

                      <div className="ml-auto flex items-center gap-2">
                        <span className={cn('flex items-center gap-1 text-xs', p.is_enabled ? 'text-status-success' : 'text-(--text-muted)')}>
                          {p.is_enabled ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                          {p.is_enabled ? '已启用' : '已停用'}
                        </span>
                        <button
                          onClick={() => togglePlatform(p.platform_code, !p.is_enabled)}
                          disabled={saving === p.platform_code}
                          className={cn(
                            'relative h-5 w-9 rounded-full transition',
                            p.is_enabled ? 'bg-orbit-success' : 'bg-orbit-border2',
                            saving === p.platform_code && 'opacity-50',
                          )}
                        >
                          <span
                            className={cn(
                              'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all',
                              p.is_enabled ? 'left-4.5' : 'left-0.5',
                            )}
                          />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </CardBody>
            </Card>
          </motion.div>

          {/* 店铺接入与 OAuth/加密凭证管理 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Store className="h-4 w-4" /> 店铺接入情况与 OpenAPI 授权
                  <span className="text-xs text-(--text-muted)">所有敏感密钥采用 AES-256-GCM 密文存储，未授权店铺自动 fail-closed 跳过外部请求</span>
                </div>
              </CardHeader>
              <CardBody>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-orbit-border text-left text-xs text-(--text-muted)">
                        <th className="py-2 pr-3">平台</th>
                        <th className="py-2 pr-3">店铺</th>
                        <th className="py-2 pr-3">状态</th>
                        <th className="py-2 pr-3">授权方式</th>
                        <th className="py-2 pr-3">已绑凭证 (脱敏)</th>
                        <th className="py-2 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(platforms || []).flatMap((p) =>
                        (p.shops || []).map((s) => (
                          <tr key={`${p.platform_code}-${s.id}`} className="border-b border-orbit-border text-(--text-secondary)">
                            <td className="py-2.5 pr-3">{p.platform_name}</td>
                            <td className="py-2.5 pr-3 text-(--text-secondary)">{s.name}</td>
                            <td className="py-2.5 pr-3">
                              <Badge variant={s.status === 'active' ? 'success' : 'neutral'}>{s.status}</Badge>
                            </td>
                            <td className="py-2.5 pr-3">
                              <Badge variant={s.authStatus === 'authorized' ? 'success' : 'warning'}>
                                {s.authStatus === 'authorized' ? 'API 已授权' : s.authStatus === 'manual_only' ? '仅手动上传' : s.authStatus}
                              </Badge>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-xs text-(--text-muted)">
                              {s.hasCredentials ? (
                                <span className="inline-flex items-center gap-1 text-status-success">
                                  <Lock className="h-3 w-3" /> {s.appKeyMasked || '已加密'}
                                </span>
                              ) : (
                                <span className="text-(--text-primary)">未配置</span>
                              )}
                            </td>
                            <td className="py-2.5 text-right">
                              <div className="inline-flex items-center gap-2">
                                <button
                                  onClick={() => openCredentialModal(p.platform_code, p.platform_name, s)}
                                  className="inline-flex items-center gap-1 rounded border border-orbit-success/30 bg-orbit-success/10 px-2.5 py-1 text-xs text-status-ai hover:bg-orbit-success/20"
                                >
                                  <KeyRound className="h-3 w-3" /> 配置 OAuth / 凭证
                                </button>
                                <button
                                  onClick={() => handleTriggerSync(p.platform_code, s)}
                                  disabled={syncingShopId === s.id}
                                  className="inline-flex items-center gap-1 rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1 text-xs text-(--text-secondary) hover:bg-(--hover-bg2) disabled:opacity-50"
                                >
                                  <RefreshCw className={cn('h-3 w-3', syncingShopId === s.id && 'animate-spin')} />
                                  {syncingShopId === s.id ? '同步中…' : '立即同步'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        )),
                      )}
                      {platforms.every((p) => p.shops.length === 0) && (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-xs text-(--text-muted)">暂无店铺</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </CardBody>
            </Card>
          </motion.div>

          {/* 权限矩阵 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4" /> 角色平台权限矩阵
                  <span className="text-xs text-(--text-muted)">（只读展示，修改请使用权限编辑接口）</span>
                </div>
              </CardHeader>
              <CardBody>
                {perms.length === 0 ? (
                  <div className="py-8 text-center text-xs text-(--text-muted)">暂无权限配置</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-orbit-border text-left text-xs text-(--text-muted)">
                          <th className="py-2 pr-3">角色</th>
                          <th className="py-2 pr-3">可访问平台</th>
                          <th className="py-2">模块限制</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Object.entries(
                          perms.reduce<Record<string, PermissionRow[]>>((acc, r) => {
                            const key = `${r.role_code}(${r.role_name})`
                            ;(acc[key] ||= []).push(r)
                            return acc
                          }, {}),
                        ).map(([roleLabel, rows]) => (
                          <tr key={roleLabel} className="border-b border-orbit-border text-(--text-secondary)">
                            <td className="py-2 pr-3 text-(--text-secondary)">{roleLabel}</td>
                            <td className="py-2 pr-3">
                              <div className="flex flex-wrap gap-1">
                                {rows.map((r) => (
                                  <span key={r.id} className="rounded bg-orbit-surface3 px-1.5 py-0.5 text-[10px]">
                                    {r.platform_name}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="py-2 text-xs text-(--text-muted)">
                              {rows.every((r) => r.allowed_modules.length === 0)
                                ? '全部模块'
                                : Array.from(new Set(rows.flatMap((r) => r.allowed_modules))).join(', ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
          </motion.div>
        </>
      )}

      {/* OAuth / 凭证绑定弹窗 */}
      {activeShop && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-xl border border-orbit-border bg-orbit-surface p-5 shadow-2xl text-(--text-primary)">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-(--text-primary)">
                  {activeShop.platformName} · {activeShop.shop.name}
                </h2>
                <p className="text-xs text-(--text-muted)">选择通过官方 OAuth 换取 Token 或直接绑定加密 API 凭据</p>
              </div>
              <button onClick={() => setActiveShop(null)} className="rounded p-1 text-(--text-muted) hover:bg-(--hover-bg) hover:text-(--text-primary)">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4 flex gap-2 border-b border-orbit-border pb-2">
              <button
                onClick={() => { setModalTab('oauth'); setModalErr(null) }}
                className={cn(
                  'rounded-md px-3 py-1.5 text-xs font-medium',
                  modalTab === 'oauth' ? 'bg-orbit-success/15 text-status-ai' : 'text-(--text-muted) hover:text-(--text-primary)',
                )}
              >
                官方 OAuth 授权码换 Token
              </button>
              <button
                onClick={() => { setModalTab('direct'); setModalErr(null) }}
                className={cn(
                  'rounded-md px-3 py-1.5 text-xs font-medium',
                  modalTab === 'direct' ? 'bg-orbit-success/15 text-status-ai' : 'text-(--text-muted) hover:text-(--text-primary)',
                )}
              >
                直接绑定凭证 / 模式切换
              </button>
            </div>

            {modalErr && (
              <div className="mb-3 rounded border border-orbit-danger/40 bg-orbit-danger/10 p-2.5 text-xs text-status-danger">
                {modalErr}
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-(--text-muted)">AppKey</span>
                  <input
                    value={appKey}
                    onChange={(e) => setAppKey(e.target.value)}
                    placeholder="填写开放平台真实 AppKey"
                    className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-(--text-muted)">AppSecret</span>
                  <input
                    type="password"
                    value={appSecret}
                    onChange={(e) => setAppSecret(e.target.value)}
                    placeholder="将使用 AES-256-GCM 加密存储"
                    className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                  />
                </label>
              </div>

              {modalTab === 'oauth' ? (
                <>
                  <label className="block space-y-1">
                    <span className="text-(--text-muted)">回调地址 (Redirect URI)</span>
                    <input
                      value={redirectUri}
                      onChange={(e) => setRedirectUri(e.target.value)}
                      className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                    />
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleGenerateOAuthUrl}
                      disabled={submittingCreds}
                      className="rounded border border-orbit-border bg-orbit-surface2 px-3 py-1.5 text-(--text-secondary) hover:bg-(--hover-bg) disabled:opacity-50"
                    >
                      1. 生成官方授权链接
                    </button>
                    {oauthUrl && (
                      <a
                        href={oauthUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-status-ai hover:underline"
                      >
                        前往平台授权 <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  {oauthUrl && (
                    <div className="break-all rounded border border-orbit-border bg-orbit-surface2 p-2 font-mono text-[11px] text-(--text-secondary)">
                      {oauthUrl}
                    </div>
                  )}
                  <label className="block space-y-1">
                    <span className="text-(--text-muted)">2. 输入授权回调得到的 Code</span>
                    <input
                      value={oauthCode}
                      onChange={(e) => setOauthCode(e.target.value)}
                      placeholder="粘贴回跳 URL 中的 ?code=..."
                      className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                    />
                  </label>
                  <div className="flex justify-end gap-2 pt-2">
                    <button onClick={() => setActiveShop(null)} className="rounded px-3 py-1.5 text-(--text-muted) hover:text-(--text-primary)">
                      取消
                    </button>
                    <button
                      onClick={handleOAuthExchange}
                      disabled={submittingCreds || !oauthCode.trim()}
                      className="rounded bg-orbit-success px-3.5 py-1.5 font-medium text-white hover:bg-orbit-success disabled:opacity-50"
                    >
                      {submittingCreds ? '提交中…' : '换取 Token 并绑定'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <label className="block space-y-1">
                    <span className="text-(--text-muted)">授权状态</span>
                    <select
                      value={authStatus}
                      onChange={(e) => setAuthStatus(e.target.value as any)}
                      className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                    >
                      <option value="authorized">authorized（启用 API 自动同步）</option>
                      <option value="manual_only">manual_only（清空凭证，仅手动上传）</option>
                      <option value="unauthorized">unauthorized（暂停自动拉取）</option>
                    </select>
                  </label>
                  {authStatus !== 'manual_only' && (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-(--text-muted)">AccessToken</span>
                        <input
                          type="password"
                          value={accessToken}
                          onChange={(e) => setAccessToken(e.target.value)}
                          placeholder="真实商户 AccessToken"
                          className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-(--text-muted)">RefreshToken（可选）</span>
                        <input
                          type="password"
                          value={refreshToken}
                          onChange={(e) => setRefreshToken(e.target.value)}
                          placeholder="用于后续刷新续期"
                          className="w-full rounded border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-(--text-primary) outline-none focus:border-orbit-success"
                        />
                      </label>
                    </div>
                  )}
                  <div className="flex justify-end gap-2 pt-2">
                    <button onClick={() => setActiveShop(null)} className="rounded px-3 py-1.5 text-(--text-muted) hover:text-(--text-primary)">
                      取消
                    </button>
                    <button
                      onClick={handleSaveDirectCredentials}
                      disabled={submittingCreds}
                      className="rounded bg-orbit-success px-3.5 py-1.5 font-medium text-white hover:bg-orbit-success disabled:opacity-50"
                    >
                      {submittingCreds ? '保存中…' : 'AES-256-GCM 加密保存'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
