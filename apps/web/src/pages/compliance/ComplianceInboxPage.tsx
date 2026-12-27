import { useEffect, useMemo, useState } from 'react'
import {
  ShieldCheck,
  RefreshCw,
  Image as ImageIcon,
  Video,
  ExternalLink,
  CheckCircle2,
  XCircle,
  Sparkles,
  AlertTriangle,
  ArrowLeft,
  Upload,
  Plus,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../services/api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { ShareChart } from '../../components/charts'
import { useCopilotPageContext } from '../../contexts/CopilotContext'

interface MediaAsset {
  url: string
  mimeType: string
  width?: number
  height?: number
  durationSeconds?: number
  sha256?: string
  sizeBytes?: number
}

interface IngestItem {
  id: number
  platform_code: string
  external_id: string
  title: string
  source_url: string
  status: string
  raw_content: string
  media_assets: MediaAsset[]
  ai_summary: string
  ai_changes: string
  ai_categories: string[]
  ai_risk_level: string
  ai_actions: string[]
  ai_effective_at: string | null
  ai_expires_at: string | null
  fetched_at: string
  review_note?: string
}

interface ReviewLog {
  action: string
  actor_id: number | null
  note: string
  created_at: string
}

const PLATFORM_LABELS: Record<string, string> = {
  douyin: '抖音电商',
  kuaishou: '快手电商',
  wechat: '视频号小店',
}

const RISK_LABELS: Record<string, string> = {
  critical: '极高危',
  high: '高危',
  medium: '中风险',
  low: '低风险',
}

function riskBadge(level: string) {
  if (level === 'critical') return <Badge variant="danger" dot>极高危</Badge>
  if (level === 'high') return <Badge variant="warning" dot>高危</Badge>
  if (level === 'low') return <Badge variant="neutral">低风险</Badge>
  return <Badge variant="info">中风险</Badge>
}

export function ComplianceInboxPage() {
  const navigate = useNavigate()
  const [status, setStatus] = useState('pending_review')
  const [items, setItems] = useState<IngestItem[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [detail, setDetail] = useState<IngestItem | null>(null)
  const [logs, setLogs] = useState<ReviewLog[]>([])
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [showUploadModal, setShowUploadModal] = useState(false)
  const [uploadSubmitting, setUploadSubmitting] = useState(false)
  const [uploadFiles, setUploadFiles] = useState<File[]>([])
  const [uploadForm, setUploadForm] = useState({
    platformCode: 'douyin',
    externalId: '',
    title: '',
    sourceUrl: '',
    rawContent: '',
    aiRiskLevel: 'medium',
    aiCategories: '',
    effectiveAt: '',
    expiredAt: '',
  })

  const [form, setForm] = useState({
    riskLevel: 'medium',
    categories: '',
    summary: '',
    changes: '',
    actions: '',
    effectiveAt: '',
    expiresAt: '',
    note: '',
  })

  const loadList = async (nextStatus = status) => {
    setLoading(true)
    try {
      const res = await api.get<{ items: IngestItem[] }>('/compliance/inbox', {
        status: nextStatus,
        pageSize: 50,
      })
      setItems(res.items || [])
      if (res.items?.length && !selectedId) setSelectedId(res.items[0].id)
    } catch (err) {
      console.error('Failed to load compliance inbox:', err)
    } finally {
      setLoading(false)
    }
  }

  const loadDetail = async (id: number) => {
    try {
      const res = await api.get<{ item: IngestItem; logs: ReviewLog[] }>(`/compliance/inbox/${id}`)
      const item = res.item
      setDetail(item)
      setLogs(res.logs || [])
      setForm({
        riskLevel: item.ai_risk_level || 'medium',
        categories: (item.ai_categories || []).join('、'),
        summary: item.ai_summary || '',
        changes: item.ai_changes || '',
        actions: (item.ai_actions || []).join('\n'),
        effectiveAt: item.ai_effective_at ? item.ai_effective_at.slice(0, 10) : '',
        expiresAt: item.ai_expires_at ? item.ai_expires_at.slice(0, 10) : '',
        note: '',
      })
    } catch (err) {
      console.error('Failed to load compliance item:', err)
    }
  }

  useEffect(() => {
    void loadList(status)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status])

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId)
  }, [selectedId])

  useCopilotPageContext({
    domain: 'compliance',
    label: '合规新规待审台',
    contextLabel: detail ? `待审新规 #${detail.id} · ${detail.title}` : `合规待审队列 (${status})`,
    summary: detail
      ? `正在查看「${detail.title}」（平台 ${detail.platform_code}，风险 ${detail.ai_risk_level}），共 ${items.length} 条记录`
      : `当前状态 ${status}，队列共 ${items.length} 条记录`,
    quickPrompts: ['总结当前选中合规规则的变动点与影响类目', '查询近期高危平台规则及生效时间'],
    onActionSuccess: () => void loadList(status),
  })

  const images = useMemo(
    () => (detail?.media_assets || []).filter((asset) => asset.mimeType.startsWith('image/')),
    [detail]
  )
  const videos = useMemo(
    () => (detail?.media_assets || []).filter((asset) => asset.mimeType.startsWith('video/')),
    [detail]
  )

  const handleApprove = async () => {
    if (!detail) return
    setSubmitting(true)
    setMessage(null)
    try {
      const res = await api.post<{ ruleId: number; itemId: number }>(
        `/compliance/inbox/${detail.id}/approve`,
        {
          riskLevel: form.riskLevel,
          categories: form.categories.split(/[、,，\s]+/).filter(Boolean),
          summary: form.summary,
          changes: form.changes,
          actions: form.actions.split('\n').map((line) => line.trim()).filter(Boolean),
          effectiveAt: form.effectiveAt ? new Date(form.effectiveAt).toISOString() : undefined,
          expiresAt: form.expiresAt ? new Date(form.expiresAt).toISOString() : undefined,
          note: form.note,
        }
      )
      setMessage(`已确认入库，正式规则 #${res.ruleId}`)
      setSelectedId(null)
      setDetail(null)
      await loadList(status)
    } catch (err) {
      setMessage((err as Error)?.message || '确认入库失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleExtract = async () => {
    if (!detail) return
    setExtracting(true)
    setMessage(null)
    try {
      const res = await api.post<{ usedLlm: boolean; usedMultimodal: boolean }>(
        `/compliance/inbox/${detail.id}/extract`,
        {}
      )
      await loadDetail(detail.id)
      await loadList(status)
      setMessage(
        res.usedLlm
          ? res.usedMultimodal
            ? '多模态大模型已结合正文与图片原件提炼新草案，请核对后点击入库'
            : '大模型已重新提炼合规草案，请核对后点击入库'
          : '未配置大模型，已保持当前规则初筛草案'
      )
    } catch (err) {
      setMessage((err as Error)?.message || 'AI 提炼失败')
    } finally {
      setExtracting(false)
    }
  }

  const handleReject = async () => {
    if (!detail) return
    setSubmitting(true)
    setMessage(null)
    try {
      await api.post(`/compliance/inbox/${detail.id}/reject`, { note: form.note || '人工驳回' })
      setMessage('已驳回，未写入正式规则库')
      setSelectedId(null)
      setDetail(null)
      await loadList(status)
    } catch (err) {
      setMessage((err as Error)?.message || '驳回失败')
    } finally {
      setSubmitting(false)
    }
  }

  const handleManualUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!uploadForm.title.trim()) return
    if (!uploadForm.rawContent.trim() && uploadFiles.length === 0) {
      setMessage('请至少填写规则文本或上传 1 张图片 / 1 段视频原件')
      return
    }
    setUploadSubmitting(true)
    setMessage(null)
    try {
      let mediaAssets: MediaAsset[] = []
      if (uploadFiles.length > 0) {
        const fd = new FormData()
        for (const file of uploadFiles.slice(0, 12)) {
          fd.append('files', file)
        }
        const uploaded = await api.upload<{ mediaAssets: MediaAsset[] }>('/compliance/inbox/media', fd)
        mediaAssets = uploaded.mediaAssets || []
      }
      const created = await api.post<IngestItem>('/compliance/inbox', {
        platformCode: uploadForm.platformCode,
        externalId: uploadForm.externalId.trim() || undefined,
        title: uploadForm.title.trim(),
        sourceUrl: uploadForm.sourceUrl.trim() || 'manual-upload',
        rawContent: uploadForm.rawContent.trim(),
        mediaAssets,
        aiRiskLevel: uploadForm.aiRiskLevel,
        aiCategories: uploadForm.aiCategories.split(/[、,，\s]+/).filter(Boolean),
        effectiveAt: uploadForm.effectiveAt ? new Date(uploadForm.effectiveAt).toISOString() : undefined,
        expiredAt: uploadForm.expiredAt ? new Date(uploadForm.expiredAt).toISOString() : undefined,
      })
      setShowUploadModal(false)
      setUploadFiles([])
      setUploadForm({
        platformCode: 'douyin',
        externalId: '',
        title: '',
        sourceUrl: '',
        rawContent: '',
        aiRiskLevel: 'medium',
        aiCategories: '',
        effectiveAt: '',
        expiredAt: '',
      })
      setStatus('pending_review')
      setSelectedId(created.id)
      await loadList('pending_review')
      await loadDetail(created.id)
      setMessage(`已提交「${created.title}」至待审队列（原件直存 ${mediaAssets.length} 个），可点击 AI 提炼或直接确认入库`)
    } catch (err) {
      setMessage((err as Error)?.message || '上传入待审失败')
    } finally {
      setUploadSubmitting(false)
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6 max-w-400 w-full mx-auto space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-orbit-border/50 pb-5">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate('/compliance/rules')}
            className="p-2 rounded-lg border border-orbit-border text-(--text-secondary) hover:text-orbit-primary hover:border-orbit-primary/40"
            title="返回合规风控雷达"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="p-2.5 rounded-xl bg-orbit-primary/10 border border-orbit-primary/20 text-orbit-primary">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-orbit-text tracking-tight">合规待审入库</h1>
            <p className="text-sm text-(--text-secondary) mt-1">
              AI 仅提炼草案；请核对原文与原件后点击入库，正式规则库 100% 经人工确认
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="primary"
            onClick={() => setShowUploadModal(true)}
            className="flex items-center gap-2"
          >
            <Upload className="w-4 h-4" />
            上传原件入待审
          </Button>
          <Button
            variant="outline"
            onClick={() => loadList(status)}
            className="flex items-center gap-2"
            disabled={loading}
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            刷新队列
          </Button>
        </div>
      </div>

      {message && (
        <div className="p-3 rounded-xl bg-orbit-primary/10 border border-orbit-primary/30 text-sm text-orbit-primary flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4" />
          {message}
        </div>
      )}

      <div className="flex items-center gap-2">
        {[
          { key: 'pending_review', label: '待审核' },
          { key: 'fetched', label: '已抓取' },
          { key: 'approved', label: '已入库' },
          { key: 'rejected', label: '已驳回' },
        ].map((tab) => (
          <button
            key={tab.key}
            onClick={() => {
              setStatus(tab.key)
              setSelectedId(null)
              setDetail(null)
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              status === tab.key
                ? 'bg-orbit-primary text-white shadow-sm'
                : 'text-(--text-secondary) hover:text-orbit-text hover:bg-orbit-surface'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {items.length > 0 && (
        <ShareChart
          title="待审条目 AI 风险等级分布"
          variant="stacked"
          unit="条"
          data={[
            { name: '严重', value: items.filter((i) => i.ai_risk_level === 'critical' || i.ai_risk_level === 'high').length },
            { name: '中等', value: items.filter((i) => i.ai_risk_level === 'medium').length },
            { name: '低风险', value: items.filter((i) => !['critical', 'high', 'medium'].includes(i.ai_risk_level)).length },
          ]}
          caliber={[{ label: '口径', value: '当前队列待审条目 AI 风险等级' }]}
        />
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Card className="lg:col-span-4 bg-orbit-surface border-orbit-border p-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-orbit-border text-sm font-semibold text-orbit-text">
            待审条目（{items.length}）
          </div>
          <div className="max-h-[70vh] overflow-y-auto divide-y divide-orbit-border/60">
            {loading ? (
              <div className="p-8 text-center text-(--text-muted)">
                <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2" />
                加载中…
              </div>
            ) : items.length === 0 ? (
              <div className="p-8 text-center text-(--text-muted) text-sm">当前队列为空</div>
            ) : (
              items.map((item) => (
                <button
                  key={item.id}
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    selectedId === item.id ? 'bg-orbit-primary/10' : 'hover:bg-orbit-surface2'
                  }`}
                >
                  <div className="flex items-center gap-2 text-[11px] text-(--text-muted)">
                    <span className="px-1.5 py-0.5 rounded bg-orbit-surface3 text-(--text-secondary)">
                      {PLATFORM_LABELS[item.platform_code] || item.platform_code}
                    </span>
                    {riskBadge(item.ai_risk_level)}
                    <span>{new Date(item.fetched_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}</span>
                  </div>
                  <p className="mt-1.5 text-sm font-medium text-orbit-text line-clamp-2">{item.title}</p>
                  <p className="mt-1 text-xs text-(--text-muted) line-clamp-2">{item.ai_summary || '暂无 AI 摘要'}</p>
                </button>
              ))
            )}
          </div>
        </Card>

        <div className="lg:col-span-8 space-y-4">
          {!detail ? (
            <Card className="p-12 bg-orbit-surface border-orbit-border text-center text-(--text-muted)">
              选择左侧待审条目，核对原文与原件后点击入库
            </Card>
          ) : (
            <>
              <Card className="p-5 bg-orbit-surface border-orbit-border space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-(--text-muted)">
                      <span className="px-2 py-0.5 rounded bg-orbit-primary/15 text-orbit-primary font-medium">
                        {PLATFORM_LABELS[detail.platform_code] || detail.platform_code}
                      </span>
                      {riskBadge(detail.ai_risk_level)}
                      <span className="font-mono">{detail.external_id}</span>
                    </div>
                    <h2 className="mt-2 text-lg font-bold text-orbit-text">{detail.title}</h2>
                  </div>
                  {detail.source_url?.startsWith('http') && (
                    <a
                      href={detail.source_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-orbit-primary hover:text-status-brand inline-flex items-center gap-1"
                    >
                      平台原文
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>

                <div>
                  <div className="text-xs font-semibold text-(--text-secondary) mb-1.5">规则正文（原文）</div>
                  <div className="max-h-48 overflow-y-auto rounded-lg border border-orbit-border bg-orbit-surface2 p-3 text-xs whitespace-pre-wrap text-(--text-secondary)">
                    {detail.raw_content || '无正文'}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-semibold text-(--text-secondary) mb-1.5 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5" />
                    原件预览（图片 / 视频直存，不转文字）
                  </div>
                  {detail.media_assets.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-orbit-border p-4 text-xs text-(--text-muted)">
                      无图片或视频原件
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                      {images.map((asset, index) => (
                        <a
                          key={`img-${index}`}
                          href={asset.url}
                          target="_blank"
                          rel="noreferrer"
                          className="group relative rounded-lg overflow-hidden border border-orbit-border bg-orbit-surface2"
                        >
                          <img
                            src={asset.url}
                            alt={`合规原件 ${index + 1}`}
                            className="w-full h-32 object-cover group-hover:scale-102 transition-transform"
                          />
                          <span className="absolute bottom-1 left-1 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">
                            {asset.width && asset.height ? `${asset.width}×${asset.height}` : '原件'}
                          </span>
                        </a>
                      ))}
                      {videos.map((asset, index) => (
                        <div key={`video-${index}`} className="rounded-lg overflow-hidden border border-orbit-border bg-black">
                          <video src={asset.url} controls preload="metadata" className="w-full h-32 object-cover" />
                          <div className="px-1.5 py-1 text-[10px] text-(--text-primary)/70 flex items-center gap-1">
                            <Video className="w-3 h-3" />
                            {asset.durationSeconds ? `${asset.durationSeconds}s` : '视频原件'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>

              <Card className="p-5 bg-orbit-surface border-orbit-border space-y-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-orbit-text">
                  <Sparkles className="w-4 h-4 text-orbit-primary" />
                  AI 提炼草案（人工可修改）
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="text-xs text-(--text-secondary)">
                    风险等级
                    <select
                      value={form.riskLevel}
                      onChange={(event) => setForm({ ...form, riskLevel: event.target.value })}
                      className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                    >
                      {Object.entries(RISK_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label className="text-xs text-(--text-secondary)">
                    适用类目（顿号分隔）
                    <input
                      value={form.categories}
                      onChange={(event) => setForm({ ...form, categories: event.target.value })}
                      placeholder="商品、类目、直播话术"
                      className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                    />
                  </label>
                  <label className="text-xs text-(--text-secondary)">
                    生效日期
                    <input
                      type="date"
                      value={form.effectiveAt}
                      onChange={(event) => setForm({ ...form, effectiveAt: event.target.value })}
                      className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                    />
                  </label>
                  <label className="text-xs text-(--text-secondary)">
                    失效日期（可选）
                    <input
                      type="date"
                      value={form.expiresAt}
                      onChange={(event) => setForm({ ...form, expiresAt: event.target.value })}
                      className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                    />
                  </label>
                </div>

                <label className="block text-xs text-(--text-secondary)">
                  核心摘要
                  <textarea
                    rows={2}
                    value={form.summary}
                    onChange={(event) => setForm({ ...form, summary: event.target.value })}
                    className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                  />
                </label>

                <label className="block text-xs text-(--text-secondary)">
                  关键变化
                  <textarea
                    rows={2}
                    value={form.changes}
                    onChange={(event) => setForm({ ...form, changes: event.target.value })}
                    className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                  />
                </label>

                <label className="block text-xs text-(--text-secondary)">
                  整改动作（每行一条）
                  <textarea
                    rows={3}
                    value={form.actions}
                    onChange={(event) => setForm({ ...form, actions: event.target.value })}
                    className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                  />
                </label>

                <label className="block text-xs text-(--text-secondary)">
                  审核备注
                  <input
                    value={form.note}
                    onChange={(event) => setForm({ ...form, note: event.target.value })}
                    placeholder="核对依据、修改原因…"
                    className="mt-1 w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-orbit-text"
                  />
                </label>

                <div className="flex items-center justify-between pt-2 border-t border-orbit-border">
                  <div className="text-[11px] text-(--text-muted) inline-flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3 text-status-warning" />
                    未点击入库前不会写入正式规则库
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      onClick={handleExtract}
                      disabled={submitting || extracting || detail.status !== 'pending_review'}
                    >
                      <Sparkles className="w-4 h-4 mr-1" />
                      {extracting ? '提炼中…' : 'AI 提炼草案'}
                    </Button>
                    <Button variant="ghost" onClick={handleReject} disabled={submitting || extracting || detail.status !== 'pending_review'}>
                      <XCircle className="w-4 h-4 mr-1" />
                      驳回
                    </Button>
                    <Button
                      variant="primary"
                      onClick={handleApprove}
                      disabled={submitting || extracting || detail.status !== 'pending_review'}
                    >
                      <CheckCircle2 className="w-4 h-4 mr-1" />
                      {submitting ? '提交中…' : '确认入库'}
                    </Button>
                  </div>
                </div>
              </Card>

              {logs.length > 0 && (
                <Card className="p-4 bg-orbit-surface border-orbit-border">
                  <div className="text-xs font-semibold text-(--text-secondary) mb-2">审核留痕（≥3 年）</div>
                  <ul className="space-y-1.5">
                    {logs.map((log, index) => (
                      <li key={index} className="text-[11px] text-(--text-muted)">
                        {new Date(log.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} · {log.action === 'approve' ? '入库' : '驳回'} · {log.note || '无备注'}
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </>
          )}
        </div>
      </div>

      {showUploadModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-orbit-border bg-orbit-surface p-6 shadow-sm max-h-[90vh] overflow-y-auto space-y-4">
            <div className="flex items-center justify-between border-b border-orbit-border pb-3">
              <h3 className="flex items-center gap-2 text-base font-bold text-orbit-text">
                <Plus className="w-4 h-4 text-orbit-primary" />
                上传合规规则与原图/原视频原件（进入待审队列）
              </h3>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                className="text-sm text-(--text-muted) hover:text-orbit-text"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-(--text-muted)">
              图片与视频原件将直接保存到受控存储并在工作台原生预览/播放，不做 OCR/ASR 转写；提交后进入「待审核」队列，可再用多模态大模型提炼草案并人工确认入库。
            </p>
            <form onSubmit={handleManualUploadSubmit} className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block text-xs text-(--text-secondary)">
                  平台
                  <select
                    value={uploadForm.platformCode}
                    onChange={(e) => setUploadForm({ ...uploadForm, platformCode: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  >
                    <option value="douyin">抖音电商</option>
                    <option value="kuaishou">快手电商</option>
                    <option value="wechat">视频号小店</option>
                  </select>
                </label>
                <label className="block text-xs text-(--text-secondary)">
                  初筛风险等级
                  <select
                    value={uploadForm.aiRiskLevel}
                    onChange={(e) => setUploadForm({ ...uploadForm, aiRiskLevel: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  >
                    <option value="critical">极高危</option>
                    <option value="high">高危</option>
                    <option value="medium">中风险</option>
                    <option value="low">低风险</option>
                  </select>
                </label>
              </div>
              <label className="block text-xs text-(--text-secondary)">
                规则标题 *
                <input
                  required
                  value={uploadForm.title}
                  onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })}
                  placeholder="例如：抖音服饰材质标签新规截图与说明视频"
                  className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                />
              </label>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block text-xs text-(--text-secondary)">
                  关联类目（顿号分隔）
                  <input
                    value={uploadForm.aiCategories}
                    onChange={(e) => setUploadForm({ ...uploadForm, aiCategories: e.target.value })}
                    placeholder="女装、内衣、直播话术"
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  />
                </label>
                <label className="block text-xs text-(--text-secondary)">
                  原文链接（选填）
                  <input
                    value={uploadForm.sourceUrl}
                    onChange={(e) => setUploadForm({ ...uploadForm, sourceUrl: e.target.value })}
                    placeholder="https://..."
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <label className="block text-xs text-(--text-secondary)">
                  生效日期
                  <input
                    type="date"
                    value={uploadForm.effectiveAt}
                    onChange={(e) => setUploadForm({ ...uploadForm, effectiveAt: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  />
                </label>
                <label className="block text-xs text-(--text-secondary)">
                  失效/截止日期
                  <input
                    type="date"
                    value={uploadForm.expiredAt}
                    onChange={(e) => setUploadForm({ ...uploadForm, expiredAt: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                  />
                </label>
              </div>
              <label className="block text-xs text-(--text-secondary)">
                上传原图 / 原视频（支持 PNG/JPG/WEBP/GIF/MP4/WEBM/MOV，最多 12 个）
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                  onChange={(e) => setUploadFiles(Array.from(e.target.files || []).slice(0, 12))}
                  className="mt-1 block w-full rounded-lg border border-dashed border-orbit-border bg-orbit-surface2 px-3 py-2 text-xs text-orbit-text file:mr-3 file:rounded file:border-0 file:bg-orbit-primary/15 file:px-2.5 file:py-1 file:text-xs file:font-semibold file:text-orbit-primary"
                />
                {uploadFiles.length > 0 && (
                  <span className="mt-1 block text-[11px] text-orbit-primary">
                    已选 {uploadFiles.length} 个原件：{uploadFiles.map((f) => f.name).join('、')}
                  </span>
                )}
              </label>
              <label className="block text-xs text-(--text-secondary)">
                规则原文说明（若仅上传图片/视频可留空或写背景备注）
                <textarea
                  rows={4}
                  value={uploadForm.rawContent}
                  onChange={(e) => setUploadForm({ ...uploadForm, rawContent: e.target.value })}
                  placeholder="粘贴公告文本或人工备注…"
                  className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-orbit-text"
                />
              </label>
              <div className="flex justify-end gap-2 pt-2 border-t border-orbit-border">
                <Button type="button" variant="ghost" onClick={() => setShowUploadModal(false)}>
                  取消
                </Button>
                <Button type="submit" variant="primary" disabled={uploadSubmitting}>
                  {uploadSubmitting ? '上传提交中…' : '提交至待审队列'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

export default ComplianceInboxPage
