import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import {
  Server, Plus, Trash2, CheckCircle, XCircle, RefreshCw, BookOpen, Save, Plug,
} from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { ShareChart, ProgressChart } from '@/components/charts'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

interface Provider {
  id: number
  name: string
  provider_type: string
  base_url: string
  is_enabled: boolean
  is_default: boolean
  last_checked_at: string | null
  last_check_result: string | null
}

interface KbConfig {
  provider: 'weknora' | 'ragflow' | 'maxkb' | 'none'
  baseUrl: string
  apiKeyConfigured: boolean
  apiKeyMasked: string
  datasetIds: string[]
  topK: number
  similarityThreshold: number
  configured: boolean
}

export function ContentCenterConfigPage({ mode = 'all' }: { mode?: 'all' | 'knowledge' } = {}) {
  const [providers, setProviders] = useState<Provider[]>([])
  const [kb, setKb] = useState<KbConfig | null>(null)
  const [kbDraft, setKbDraft] = useState({ provider: 'none' as string, baseUrl: '', apiKey: '', datasetIds: '', topK: 5 })
  const [testing, setTesting] = useState<number | null>(null)
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; message: string }>>({})
  const [kbTesting, setKbTesting] = useState(false)
  const [kbTestResult, setKbTestResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({ name: '', providerType: 'comfyui', baseUrl: '' })
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [p, k] = await Promise.all([
        mode === 'knowledge' ? Promise.resolve([] as Provider[]) : api.get<Provider[]>('/content/providers').catch(() => [] as Provider[]),
        api.get<KbConfig>('/kb/config'),
      ])
      setProviders(p || [])
      setKb(k)
      setKbDraft({
        provider: k.provider,
        baseUrl: k.baseUrl,
        apiKey: '',
        datasetIds: k.datasetIds.join(','),
        topK: k.topK,
      })
    } catch (e: any) {
      setMsg(e?.message || '加载失败')
    }
  }, [mode])

  useEffect(() => { load() }, [load])

  const addProvider = async () => {
    if (!form.name || !form.baseUrl) { setMsg('请填写名称与服务地址'); return }
    try {
      await api.post('/content/providers', form)
      setForm({ name: '', providerType: 'comfyui', baseUrl: '' })
      setMsg('生成服务已添加')
      load()
    } catch (e: any) { setMsg(e?.message || '添加失败') }
  }

  const testProvider = async (id: number) => {
    setTesting(id)
    try {
      const r = await api.post<{ ok: boolean; message: string }>(`/content/providers/${id}/test`)
      setTestResults((t) => ({ ...t, [id]: r }))
    } catch (e: any) {
      setTestResults((t) => ({ ...t, [id]: { ok: false, message: e?.message || '测试失败' } }))
    } finally {
      setTesting(null)
      load()
    }
  }

  const removeProvider = async (id: number) => {
    try {
      await api.delete(`/content/providers/${id}`)
      load()
    } catch (e: any) { setMsg(e?.message || '删除失败') }
  }

  const saveKb = async () => {
    setSaving(true)
    try {
      await api.put('/kb/config', {
        provider: kbDraft.provider,
        baseUrl: kbDraft.baseUrl,
        apiKey: kbDraft.apiKey,
        datasetIds: kbDraft.datasetIds,
        topK: kbDraft.topK,
      })
      setMsg('知识库配置已保存')
      setKbDraft((d) => ({ ...d, apiKey: '' }))
      load()
    } catch (e: any) { setMsg(e?.message || '保存失败') }
    finally { setSaving(false) }
  }

  const testKb = async () => {
    setKbTesting(true)
    try {
      const r = await api.post<{ ok: boolean; message: string }>('/kb/test')
      setKbTestResult(r)
    } catch (e: any) {
      setKbTestResult({ ok: false, message: e?.message || '测试失败' })
    } finally { setKbTesting(false) }
  }

  return (
    <div className="space-y-6">
      <motion.div {...fadeIn}>
        <h1 className="text-2xl font-semibold text-(--text-primary)">
          {mode === 'knowledge' ? '外部知识库' : '内容中心配置'}
        </h1>
        <p className="mt-1 text-sm text-(--text-muted)">
          {mode === 'knowledge'
            ? '接入 RAGFlow / MaxKB，供 AI 助手检索企业资料'
            : '配置视频生成服务（ComfyUI）与企业知识库（RAGFlow / MaxKB）'}
        </p>
      </motion.div>

      {msg && (
        <div className="flex items-center justify-between rounded-lg border border-orbit-success/30 bg-orbit-success/10 p-3 text-sm text-status-ai">
          <span>{msg}</span>
          <button onClick={() => setMsg(null)} className="text-xs text-status-ai hover:text-status-ai">关闭</button>
        </div>
      )}

      {/* 生成服务（仅内容中心模式展示） */}
      {mode === 'all' && (
      <motion.div {...fadeIn}>
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4" />
              视频生成服务
            </div>
          </CardHeader>
          <CardBody className="space-y-4">
            {providers.length > 0 && (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                <ShareChart
                  title="生成服务启用状态"
                  variant="stacked"
                  unit="个"
                  data={[
                    { name: '已启用', value: providers.filter((p) => p.is_enabled).length },
                    { name: '已停用', value: providers.filter((p) => !p.is_enabled).length },
                  ]}
                  caliber={[{ label: '口径', value: '视频生成服务按启用状态统计' }]}
                />
                <ShareChart
                  title="生成服务类型分布"
                  variant="stacked"
                  unit="个"
                  data={Object.entries(
                    providers.reduce<Record<string, number>>((acc, p) => {
                      const key = p.provider_type === 'mock' ? 'Mock 服务' : p.provider_type
                      acc[key] = (acc[key] || 0) + 1
                      return acc
                    }, {}),
                  ).map(([name, value]) => ({ name, value }))}
                  caliber={[{ label: '口径', value: '按生成服务类型统计' }]}
                />
              </div>
            )}
            <div className="grid gap-2 sm:grid-cols-4">
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="名称，如：本地 ComfyUI"
                className="rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-3 py-2 text-sm text-(--text-muted)"
              />
              <select
                value={form.providerType}
                onChange={(e) => setForm({ ...form, providerType: e.target.value })}
                className="rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-3 py-2 text-sm text-(--text-muted)"
              >
                <option value="comfyui">ComfyUI</option>
                <option value="mock">Mock（演示用）</option>
              </select>
              <input
                value={form.baseUrl}
                onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
                placeholder="http://192.168.1.10:8188"
                className="rounded-lg border border-orbit-border bg-orbit-surface2 border border-orbit-border px-3 py-2 text-sm text-(--text-muted)"
              />
              <Button onClick={addProvider}>
                <Plus className="mr-1 h-4 w-4" /> 添加
              </Button>
            </div>

            {providers.length === 0 ? (
              <p className="py-6 text-center text-xs text-(--text-muted)">
                尚未配置生成服务 · 可在本地部署 ComfyUI 后填入地址接入
              </p>
            ) : (
              <div className="space-y-2">
                {providers.map((p) => {
                  const tr = testResults[p.id]
                  return (
                    <div key={p.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2">
                      <span className="text-sm font-medium text-(--text-secondary)">{p.name}</span>
                      <Badge variant={p.provider_type === 'mock' ? 'warning' : 'info'}>{p.provider_type}</Badge>
                      {p.is_default && <Badge variant="success">默认</Badge>}
                      <span className="font-mono text-xs text-(--text-muted)">{p.base_url}</span>
                      <div className="ml-auto flex items-center gap-2">
                        {tr && (
                          <span className={cn('flex items-center gap-1 text-xs', tr.ok ? 'text-status-success' : 'text-status-danger')}>
                            {tr.ok ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                            {tr.message}
                          </span>
                        )}
                        <Button variant="ghost" onClick={() => testProvider(p.id)} disabled={testing === p.id}>
                          <Plug className="mr-1 h-3 w-3" />
                          {testing === p.id ? '测试中…' : '测试连接'}
                        </Button>
                        <Button variant="ghost" onClick={() => removeProvider(p.id)}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </CardBody>
        </Card>
      </motion.div>
      )}

      {/* 企业知识库 */}
      <motion.div {...fadeIn}>
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4" />
              企业知识库
            </div>
          </CardHeader>
          <CardBody className="space-y-3">
            <ProgressChart
              title="知识库配置完整度"
              subtitle="知识库类型 / 服务地址 / API Key / 数据集"
              items={[
                {
                  label: '已完成配置项',
                  value: [
                    kbDraft.provider !== 'none',
                    Boolean(kbDraft.baseUrl),
                    Boolean(kb?.apiKeyConfigured || kbDraft.apiKey),
                    Boolean(kbDraft.datasetIds),
                  ].filter(Boolean).length,
                  max: 4,
                  display: `${[
                    kbDraft.provider !== 'none',
                    Boolean(kbDraft.baseUrl),
                    Boolean(kb?.apiKeyConfigured || kbDraft.apiKey),
                    Boolean(kbDraft.datasetIds),
                  ].filter(Boolean).length} / 4 项`,
                  tone: kbDraft.provider !== 'none' && kbDraft.baseUrl ? 'success' : 'warning',
                },
              ]}
              caliber={[{ label: '口径', value: '知识库关键配置项完成数 / 4' }]}
            />
            <div className="rounded-lg border border-orbit-border bg-orbit-surface2 p-3 text-xs text-(--text-muted)">
              推荐使用腾讯开源 <strong className="text-(--text-secondary)">WeKnora</strong> 作为企业知识库（同时兼容 RAGFlow / MaxKB）。
              可在「系统配置 → AI 服务与依赖」检测并选择一键非 Docker 部署 WeKnora，或在下方填入已有实例地址与 API Key。
              <br />
              未配置时，AI 助手自动结合本地合规规则库与当前页面上下文作答。
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-(--text-muted)">知识库类型</label>
                <select
                  value={kbDraft.provider}
                  onChange={(e) => setKbDraft({ ...kbDraft, provider: e.target.value })}
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-(--text-primary)"
                >
                  <option value="none">未启用</option>
                  <option value="weknora">WeKnora（推荐 · 腾讯开源）</option>
                  <option value="ragflow">RAGFlow</option>
                  <option value="maxkb">MaxKB</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs text-(--text-muted)">服务地址</label>
                <input
                  value={kbDraft.baseUrl}
                  onChange={(e) => setKbDraft({ ...kbDraft, baseUrl: e.target.value })}
                  placeholder="http://127.0.0.1:18080"
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-(--text-primary)"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-(--text-muted)">
                  API Key {kb?.apiKeyConfigured && <span className="text-(--text-muted)">（已配置 {kb.apiKeyMasked}，留空则不修改）</span>}
                </label>
                <input
                  type="password"
                  value={kbDraft.apiKey}
                  onChange={(e) => setKbDraft({ ...kbDraft, apiKey: e.target.value })}
                  placeholder={kb?.apiKeyConfigured ? '••••••••（留空保持不变）' : 'WeKnora X-API-Key / Bearer Token'}
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-(--text-primary)"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-(--text-muted)">知识库 / 数据集 ID（多个用逗号分隔）</label>
                <input
                  value={kbDraft.datasetIds}
                  onChange={(e) => setKbDraft({ ...kbDraft, datasetIds: e.target.value })}
                  placeholder="kb_xxx,kb_yyy（留空检索全部）"
                  className="w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-(--text-primary)"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button onClick={saveKb} disabled={saving}>
                <Save className="mr-1 h-4 w-4" />
                {saving ? '保存中…' : '保存配置'}
              </Button>
              <Button variant="ghost" onClick={testKb} disabled={kbTesting}>
                <RefreshCw className={cn('mr-1 h-4 w-4', kbTesting && 'animate-spin')} />
                {kbTesting ? '测试中…' : '测试连接'}
              </Button>
              {kbTestResult && (
                <span className={cn('flex items-center gap-1 text-xs', kbTestResult.ok ? 'text-status-success' : 'text-status-danger')}>
                  {kbTestResult.ok ? <CheckCircle className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
                  {kbTestResult.message}
                </span>
              )}
            </div>

            {kb && (
              <div className="flex items-center gap-2 rounded-lg bg-orbit-surface2 px-3 py-2 text-xs">
                <Badge variant={kb.configured ? 'success' : 'neutral'}>
                  {kb.configured ? '已接入' : '未接入'}
                </Badge>
                <span className="text-(--text-muted)">
                  {kb.configured
                    ? `当前使用 ${kb.provider}，检索 TopK=${kb.topK}`
                    : 'AI 助手将仅使用当前对话上下文'}
                </span>
              </div>
            )}
          </CardBody>
        </Card>
      </motion.div>
    </div>
  )
}
