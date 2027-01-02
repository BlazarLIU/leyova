import { useCallback, useEffect, useState } from 'react'
import { Plug, Plus, RefreshCw, Trash2, CheckCircle2, XCircle, Loader2, ShieldCheck, X } from 'lucide-react'
import { api } from '@/services/api'
import { PageHeader } from '@/components/ui/PageHeader'
import { Card, CardBody, CardHeader } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'

interface McpToolMeta {
  name: string
  description?: string
  readOnlyHint?: boolean
}

interface McpPluginItem {
  id: number
  slug: string
  name: string
  description: string
  transport: 'http' | 'sse'
  endpointUrl: string
  authType: 'none' | 'bearer' | 'header' | 'builtin_env'
  authConfigured: boolean
  isBuiltin: boolean
  enabled: boolean
  healthStatus: 'unknown' | 'healthy' | 'error'
  lastHealthAt: string | null
  lastError: string | null
  toolCount: number
  tools: McpToolMeta[]
}

const AUTH_LABEL: Record<McpPluginItem['authType'], string> = {
  none: '无鉴权',
  bearer: 'Bearer Token',
  header: '自定义 Header',
  builtin_env: '内置环境密钥（HMAC V2）',
}

export function McpPluginsPage() {
  const [plugins, setPlugins] = useState<McpPluginItem[]>([])
  const [loading, setLoading] = useState(true)
  const [testingId, setTestingId] = useState<number | null>(null)
  const [togglingId, setTogglingId] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const [form, setForm] = useState({
    name: '',
    description: '',
    transport: 'http' as 'http' | 'sse',
    endpointUrl: '',
    authType: 'none' as 'none' | 'bearer' | 'header',
    authToken: '',
    headersJson: '',
  })

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await api.get<McpPluginItem[]>('/mcp-plugins')
      setPlugins(Array.isArray(rows) ? rows : [])
    } catch (e: any) {
      toast.error(e?.message || '读取 MCP 插件失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleTest = async (id: number) => {
    setTestingId(id)
    try {
      const res = await api.post<{ plugin: McpPluginItem; latencyMs: number; ok: boolean; error?: string }>(
        `/mcp-plugins/${id}/test`,
        {},
      )
      setPlugins((prev) => prev.map((p) => (p.id === id ? res.plugin : p)))
      if (res.ok) {
        toast.success(`连接正常（${res.latencyMs}ms，发现 ${res.plugin.toolCount} 个工具）`)
      } else {
        toast.error(res.error || 'MCP 插件连接失败')
      }
    } catch (e: any) {
      toast.error(e?.message || 'MCP 插件检测失败')
    } finally {
      setTestingId(null)
    }
  }

  const handleToggle = async (plugin: McpPluginItem) => {
    setTogglingId(plugin.id)
    try {
      const updated = await api.post<McpPluginItem>(`/mcp-plugins/${plugin.id}/toggle`, {
        enabled: !plugin.enabled,
      })
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? updated : p)))
      toast.success(updated.enabled ? `已启用「${updated.name}」` : `已停用「${updated.name}」`)
    } catch (e: any) {
      toast.error(e?.message || '切换插件状态失败')
    } finally {
      setTogglingId(null)
    }
  }

  const handleDelete = async (plugin: McpPluginItem) => {
    setDeletingId(plugin.id)
    try {
      await api.delete(`/mcp-plugins/${plugin.id}`)
      setPlugins((prev) => prev.filter((p) => p.id !== plugin.id))
      toast.success(`已删除「${plugin.name}」`)
    } catch (e: any) {
      toast.error(e?.message || '删除插件失败')
    } finally {
      setDeletingId(null)
    }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    let parsedHeaders: Record<string, string> | undefined
    if (form.authType === 'header' && form.headersJson.trim()) {
      try {
        parsedHeaders = JSON.parse(form.headersJson)
      } catch {
        toast.error('自定义 Headers 必须是合法 JSON 对象')
        return
      }
    }

    setSubmitting(true)
    try {
      const created = await api.post<McpPluginItem>('/mcp-plugins', {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        transport: form.transport,
        endpointUrl: form.endpointUrl.trim(),
        authType: form.authType,
        authToken: form.authType === 'bearer' ? form.authToken.trim() : undefined,
        headers: parsedHeaders,
      })
      setPlugins((prev) => [...prev, created])
      setShowAdd(false)
      setForm({
        name: '',
        description: '',
        transport: 'http',
        endpointUrl: '',
        authType: 'none',
        authToken: '',
        headersJson: '',
      })
      toast.success(`已登记「${created.name}」，正在自动检测并拉取工具列表…`)
      void handleTest(created.id)
    } catch (e: any) {
      toast.error(e?.message || '添加 MCP 插件失败')
    } finally {
      setSubmitting(false)
    }
  }

  const builtinPlugins = plugins.filter((p) => p.isBuiltin)
  const thirdPartyPlugins = plugins.filter((p) => !p.isBuiltin)

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-6 max-w-400 w-full">
      <PageHeader
        eyebrow="MCP PLUGIN GATEWAY"
        title="MCP 插件与工具网关"
        subtitle="统一管理内置数据网关与远程 HTTP/SSE 第三方 MCP 插件；凭证使用 AES-256-GCM 加密落库，写工具强制走 HITL 审批。"
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
              刷新
            </Button>
            <Button variant="primary" size="sm" onClick={() => setShowAdd(true)}>
              <Plus className="w-3.5 h-3.5" />
              添加 MCP 插件
            </Button>
          </div>
        }
      />

      {loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-sm text-(--text-muted)">
          <Loader2 className="w-4 h-4 animate-spin" />
          正在加载 MCP 插件列表…
        </div>
      ) : (
        <>
          <Card>
            <CardHeader
              title="内置 MCP 数据网关"
              subtitle="随核心服务默认启动，无需第三方插件即可提供数据与知识库/记忆工具能力"
            />
            <CardBody className="space-y-3">
              {builtinPlugins.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-orbit-border bg-orbit-surface2 p-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-status-ai shrink-0" />
                      <span className="text-sm font-semibold text-(--text-primary)">{p.name}</span>
                      <Badge variant="accent">内置 · 已启用</Badge>
                      <Badge variant={p.healthStatus === 'healthy' ? 'success' : p.healthStatus === 'error' ? 'danger' : 'warning'}>
                        {p.healthStatus === 'healthy' ? '健康' : p.healthStatus === 'error' ? '异常' : '待检测'}
                      </Badge>
                      <Badge variant="neutral">{p.toolCount} 个工具</Badge>
                    </div>
                    <p className="text-xs text-(--text-muted)">{p.description}</p>
                    <p className="text-[11px] font-mono text-(--text-subtle)">
                      {p.transport.toUpperCase()} · {p.endpointUrl} · {AUTH_LABEL[p.authType]}
                      {p.lastHealthAt ? ` · 最近检测 ${new Date(p.lastHealthAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : ''}
                    </p>
                    {p.lastError && <p className="text-xs text-status-danger">{p.lastError}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={testingId === p.id}
                    onClick={() => void handleTest(p.id)}
                  >
                    {testingId === p.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    一键检测 / 刷新工具
                  </Button>
                </div>
              ))}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="第三方远程 MCP 插件（HTTP / SSE）"
              subtitle="v1 仅接入远程 HTTP/SSE 端点，私有内网网关需显式配置 INTEGRATION_ALLOW_PRIVATE_HOSTS=true"
            />
            <CardBody>
              {thirdPartyPlugins.length === 0 ? (
                <div className="rounded-xl border border-dashed border-orbit-border bg-orbit-surface2 p-8 text-center space-y-2">
                  <Plug className="w-7 h-7 mx-auto text-(--text-subtle)" />
                  <p className="text-sm font-medium text-(--text-primary)">
                    当前未添加第三方 MCP 插件，可从内置数据网关开始使用
                  </p>
                  <p className="text-xs text-(--text-muted)">
                    添加远程 MCP 插件后系统将自动执行握手并发现可用工具
                  </p>
                  <div className="pt-2">
                    <Button size="sm" variant="primary" onClick={() => setShowAdd(true)}>
                      <Plus className="w-3.5 h-3.5" />
                      添加首个第三方 MCP 插件
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {thirdPartyPlugins.map((p) => (
                    <div
                      key={p.id}
                      className="rounded-xl border border-orbit-border bg-orbit-surface2 p-4 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-semibold text-(--text-primary)">{p.name}</span>
                            <Badge variant={p.enabled ? 'success' : 'neutral'}>
                              {p.enabled ? '已启用' : '已停用'}
                            </Badge>
                            <Badge variant={p.healthStatus === 'healthy' ? 'success' : p.healthStatus === 'error' ? 'danger' : 'warning'}>
                              {p.healthStatus === 'healthy' ? '健康' : p.healthStatus === 'error' ? '异常' : '待检测'}
                            </Badge>
                            <Badge variant="neutral">{p.transport.toUpperCase()}</Badge>
                            <Badge variant="neutral">{p.toolCount} 个工具</Badge>
                          </div>
                          {p.description && <p className="text-xs text-(--text-muted)">{p.description}</p>}
                          <p className="text-[11px] font-mono text-(--text-subtle) break-all">
                            {p.endpointUrl} · {AUTH_LABEL[p.authType]}
                            {p.lastHealthAt ? ` · 检测于 ${new Date(p.lastHealthAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : ''}
                          </p>
                          {p.lastError && (
                            <p className="text-xs text-status-danger flex items-center gap-1">
                              <XCircle className="w-3.5 h-3.5 shrink-0" />
                              {p.lastError}
                            </p>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={testingId === p.id}
                            onClick={() => void handleTest(p.id)}
                          >
                            {testingId === p.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                            检测连接
                          </Button>
                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={togglingId === p.id}
                            onClick={() => void handleToggle(p)}
                          >
                            {p.enabled ? '停用' : '启用'}
                          </Button>
                          <Button
                            size="xs"
                            variant="destructive"
                            disabled={deletingId === p.id}
                            onClick={() => void handleDelete(p)}
                          >
                            <Trash2 className="w-3 h-3" />
                            删除
                          </Button>
                        </div>
                      </div>

                      {p.tools.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-orbit-border/60">
                          {p.tools.slice(0, 12).map((t) => (
                            <span
                              key={t.name}
                              title={t.description || t.name}
                              className="inline-flex items-center gap-1 rounded border border-orbit-border bg-orbit-surface px-2 py-0.5 text-[11px] font-mono text-(--text-secondary)"
                            >
                              <CheckCircle2 className="w-3 h-3 text-status-success" />
                              {t.name}
                            </span>
                          ))}
                          {p.tools.length > 12 && (
                            <span className="text-[11px] text-(--text-subtle) px-1">+{p.tools.length - 12} 个</span>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </CardBody>
          </Card>
        </>
      )}

      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-orbit-border bg-orbit-surface p-6 shadow-2xl text-(--text-primary)">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-orbit-border">
              <h3 className="text-base font-bold flex items-center gap-2">
                <Plug className="w-4 h-4 text-status-brand" />
                添加第三方 MCP 插件
              </h3>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="text-(--text-muted) hover:text-(--text-primary)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-(--text-muted) mb-1 font-medium">插件名称</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="例如：飞书多维表 MCP / 商品ERP网关"
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) outline-none focus:border-orbit-primary/60"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-(--text-muted) mb-1 font-medium">传输协议</label>
                  <select
                    value={form.transport}
                    onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value as 'http' | 'sse' }))}
                    className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) outline-none"
                  >
                    <option value="http">HTTP (Streamable)</option>
                    <option value="sse">SSE</option>
                  </select>
                </div>
                <div className="col-span-2">
                  <label className="block text-(--text-muted) mb-1 font-medium">Endpoint URL</label>
                  <input
                    required
                    type="url"
                    value={form.endpointUrl}
                    onChange={(e) => setForm((f) => ({ ...f, endpointUrl: e.target.value }))}
                    placeholder="https://mcp.example.com/mcp"
                    className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) font-mono outline-none focus:border-orbit-primary/60"
                  />
                </div>
              </div>

              <div>
                <label className="block text-(--text-muted) mb-1 font-medium">鉴权方式（AES-256-GCM 加密存储）</label>
                <select
                  value={form.authType}
                  onChange={(e) => setForm((f) => ({ ...f, authType: e.target.value as 'none' | 'bearer' | 'header' }))}
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) outline-none"
                >
                  <option value="none">无鉴权</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="header">自定义 Headers JSON</option>
                </select>
              </div>

              {form.authType === 'bearer' && (
                <div>
                  <label className="block text-(--text-muted) mb-1 font-medium">Bearer Token</label>
                  <input
                    type="password"
                    required
                    value={form.authToken}
                    onChange={(e) => setForm((f) => ({ ...f, authToken: e.target.value }))}
                    placeholder="填写 MCP 服务访问 Token"
                    className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) outline-none"
                  />
                </div>
              )}

              {form.authType === 'header' && (
                <div>
                  <label className="block text-(--text-muted) mb-1 font-medium">自定义 Headers（JSON 格式）</label>
                  <textarea
                    rows={3}
                    required
                    value={form.headersJson}
                    onChange={(e) => setForm((f) => ({ ...f, headersJson: e.target.value }))}
                    placeholder='{"X-API-Key": "your-secret"}'
                    className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) font-mono outline-none"
                  />
                </div>
              )}

              <div>
                <label className="block text-(--text-muted) mb-1 font-medium">用途说明（可选）</label>
                <input
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="简要说明该插件提供的能力范围"
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-(--text-primary) outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-orbit-border">
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowAdd(false)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" size="sm" disabled={submitting}>
                  {submitting ? '保存中…' : '保存并自动检测工具'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
