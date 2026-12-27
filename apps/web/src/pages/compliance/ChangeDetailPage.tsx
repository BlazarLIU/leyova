import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Sparkles,
  Layers,
  ShoppingBag,
  FileText,
  Image as ImageIcon,
  Video,
} from 'lucide-react'
import { api } from '../../services/api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { ProgressChart } from '../../components/charts'

interface ChangeDetail {
  id: number
  snapshot_id: number
  platform_code: string
  platform_name: string
  external_id: string
  change_type: 'new' | 'revised' | 'repealed'
  diff_summary: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  is_read: boolean
  read_at: string | null
  read_by_name: string | null
  rule_title: string
  rule_category: string
  source_url: string
  content_text: string
  ai_summary?: string | null
  media_assets?: Array<{
    url: string
    mimeType?: string
    width?: number
    height?: number
    durationSeconds?: number
  }>
  effective_at: string | null
  published_at: string | null
  created_at: string
}

interface AssessmentDetail {
  id: number
  change_id: number
  risk_summary: string
  operational_impact: string
  recommended_actions: string[]
  evidence_refs: Array<{ source: string; url?: string }>
  assessed_by: string
  created_at: string
}

export function ChangeDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()

  const [change, setChange] = useState<ChangeDetail | null>(null)
  const [assessment, setAssessment] = useState<AssessmentDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [acking, setAcking] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const fetchDetail = async () => {
      setLoading(true)
      try {
        const res = await api.get<{
          change: ChangeDetail
          assessment: AssessmentDetail | null
        }>(`/compliance/changes/${id}/assessment`)

        setChange(res.change)
        setAssessment(res.assessment)
      } catch (err: any) {
        setError(err.message || '获取变更评估失败')
      } finally {
        setLoading(false)
      }
    }

    if (id) {
      fetchDetail()
    }
  }, [id])

  const handleAck = async () => {
    if (!id || !change) return
    setAcking(true)
    try {
      await api.post(`/compliance/changes/${id}/ack`, {})
      setChange({
        ...change,
        is_read: true,
        read_at: new Date().toISOString(),
      })
    } catch (err: any) {
      alert(`标记失败: ${err.message || '未知错误'}`)
    } finally {
      setAcking(false)
    }
  }

  const getSeverityBadge = (severity: string) => {
    switch (severity) {
      case 'critical':
        return <Badge variant="danger" dot>极高危阻断 (Critical)</Badge>
      case 'high':
        return <Badge variant="warning" dot>高危警示 (High)</Badge>
      case 'medium':
        return <Badge variant="info">中度合规 (Medium)</Badge>
      default:
        return <Badge variant="neutral">普通参考 (Low)</Badge>
    }
  }

  if (loading) {
    return (
      <div className="py-24 text-center text-(--text-muted)">
        <Sparkles className="w-8 h-8 animate-spin text-orbit-primary mx-auto mb-3" />
        加载合规变更及 AI 风险评估中...
      </div>
    )
  }

  if (error || !change) {
    return (
      <div className="p-8 max-w-4xl mx-auto text-center space-y-4">
        <div className="text-status-danger font-bold">{error || '未找到该变更记录'}</div>
        <Button variant="outline" onClick={() => navigate('/compliance/rules')}>
          返回合规风控雷达
        </Button>
      </div>
    )
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Top Bar / Breadcrumb */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => navigate('/compliance/rules')}
          className="flex items-center gap-2 text-sm text-(--text-muted) hover:text-(--text-primary) transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          返回合规风控雷达
        </button>

        <div className="flex items-center gap-3">
          {change.is_read ? (
            <div className="flex items-center gap-1.5 text-xs text-status-success bg-orbit-success/10 px-3 py-1.5 rounded-lg border border-orbit-success/20">
              <CheckCircle2 className="w-4 h-4" />
              <span>已于 {new Date(change.read_at!).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })} 确认知晓</span>
            </div>
          ) : (
            <Button
              variant="primary"
              onClick={handleAck}
              disabled={acking}
              className="bg-orbit-success hover:bg-orbit-success text-white flex items-center gap-2 shadow-lg shadow-emerald-600/20"
            >
              <CheckCircle2 className="w-4 h-4" />
              {acking ? '提交中...' : '确认已读并同步排班/选品团队'}
            </Button>
          )}
        </div>
      </div>

      {/* Main Header Card */}
      <div className="p-6 rounded-2xl bg-linear-to-r from-orbit-surface to-orbit-surface/60 border border-orbit-border space-y-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="px-2.5 py-1 rounded text-xs font-bold bg-orbit-primary/20 text-orbit-primary border border-orbit-primary/30">
            {change.platform_name || change.platform_code}
          </span>
          {getSeverityBadge(change.severity)}
          <span className="text-xs px-2.5 py-1 rounded bg-orbit-surface2 text-(--text-secondary) font-mono">
            {change.change_type === 'new' ? '全新发布' : change.change_type === 'revised' ? '规则修订' : '废止'}
          </span>
          <span className="text-xs text-(--text-muted)">
            检出时间: {new Date(change.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
          </span>
        </div>

        <div>
          <h1 className="text-2xl font-bold text-orbit-text tracking-tight flex items-center gap-3">
            {change.rule_title}
            {change.source_url && change.source_url.startsWith('http') && (
              <a
                href={change.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-(--text-muted) hover:text-orbit-primary text-sm font-normal inline-flex items-center gap-1"
              >
                平台原文
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
          </h1>
          <p className="text-sm text-(--text-secondary) mt-2 font-mono">
            外部编号: {change.external_id} | 类目分类: {change.rule_category} | 预计生效时间:{' '}
            {change.effective_at ? new Date(change.effective_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '即时生效'}
          </p>
        </div>

        <div className="p-4 rounded-xl bg-orbit-primary/20 border border-orbit-primary/30 text-orbit-primary text-sm leading-relaxed">
          <strong className="text-orbit-primary">变更差量摘要：</strong>
          {change.diff_summary}
        </div>
      </div>

      <ProgressChart
        title="风险处置进度"
        subtitle="规则已读确认与 AI 风险研判完成情况"
        items={[
          {
            label: '规则已读确认',
            value: change.is_read ? 1 : 0,
            max: 1,
            display: change.is_read ? '已完成' : '待确认',
            tone: change.is_read ? 'success' : 'warning',
          },
          {
            label: 'AI 风险研判',
            value: assessment ? 1 : 0,
            max: 1,
            display: assessment ? '已完成' : '待生成',
            tone: assessment ? 'success' : 'warning',
          },
        ]}
        caliber={[{ label: '口径', value: '规则确认状态 + AI 研判结果存在性' }]}
      />

      {/* Two Column Layout: Left = Full Text / Right = AI Risk Assessment */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left Column (5 cols): Snapshot Full Text */}
        <div className="lg:col-span-5 space-y-4">
          <Card className="p-5 bg-orbit-surface border-orbit-border space-y-3">
            <div className="flex items-center justify-between border-b border-orbit-border pb-3">
              <h3 className="text-sm font-bold text-orbit-text flex items-center gap-2">
                <FileText className="w-4 h-4 text-orbit-primary" />
                规则原文快照 (SHA-256 哈希防伪)
              </h3>
            </div>

            <div className="text-xs text-(--text-secondary) font-mono bg-orbit-surface2/60 p-4 rounded-xl border border-orbit-border/40 whitespace-pre-wrap leading-relaxed max-h-137.5 overflow-y-auto">
              {change.content_text}
            </div>
          </Card>

          {Array.isArray(change.media_assets) && change.media_assets.length > 0 && (
            <Card className="p-5 bg-orbit-surface border-orbit-border space-y-3">
              <h3 className="text-sm font-bold text-orbit-text flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-orbit-primary" />
                规则原件媒体（直存原文件，未转写文字）
              </h3>
              <div className="grid grid-cols-2 gap-3">
                {change.media_assets
                  .filter((asset) => String(asset.mimeType || '').startsWith('image/'))
                  .map((asset, idx) => (
                    <a
                      key={`chg-img-${idx}`}
                      href={asset.url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-lg overflow-hidden border border-orbit-border bg-orbit-surface2"
                    >
                      <img src={asset.url} alt={`规则原图 ${idx + 1}`} className="w-full h-32 object-cover" />
                    </a>
                  ))}
                {change.media_assets
                  .filter((asset) => String(asset.mimeType || '').startsWith('video/'))
                  .map((asset, idx) => (
                    <div key={`chg-vid-${idx}`} className="rounded-lg overflow-hidden border border-orbit-border bg-black">
                      <video src={asset.url} controls preload="metadata" className="w-full h-32 object-cover" />
                      <div className="px-2 py-1 text-[10px] text-(--text-primary)/75 flex items-center gap-1">
                        <Video className="w-3 h-3" />
                        {asset.durationSeconds ? `${asset.durationSeconds}s` : '原件视频'}
                      </div>
                    </div>
                  ))}
              </div>
            </Card>
          )}
        </div>

        {/* Right Column (7 cols): AI Risk Assessment & Actions */}
        <div className="lg:col-span-7 space-y-4">
          <Card className="p-6 bg-orbit-surface border-orbit-primary/30 shadow-xl shadow-violet-950/20 space-y-5">
            <div className="flex items-center justify-between border-b border-orbit-border pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-lg bg-orbit-primary/10 text-orbit-primary">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-orbit-text">AI 风险与运营影响智能研判</h3>
                  <div className="text-xs text-(--text-muted)">
                    评估引擎: {assessment?.assessed_by || 'AI_RISK_ENGINE'}
                  </div>
                </div>
              </div>
            </div>

            {assessment ? (
              <div className="space-y-4">
                {/* Risk Summary */}
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--text-muted) flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-status-warning" />
                    核心风险摘要
                  </h4>
                  <div className="p-3.5 rounded-xl bg-orbit-warning/10 border border-orbit-warning/20 text-status-warning text-sm font-medium">
                    {assessment.risk_summary}
                  </div>
                </div>

                {/* Operational Impact */}
                <div className="space-y-1.5">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--text-muted) flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5 text-orbit-info" />
                    对业务与排班的实质影响
                  </h4>
                  <p className="text-sm text-(--text-secondary) bg-orbit-surface2/40 p-3.5 rounded-xl border border-orbit-border/40 leading-relaxed">
                    {assessment.operational_impact}
                  </p>
                </div>

                {/* Recommended Actions */}
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wider text-(--text-muted) flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-status-success" />
                    建议应对闭环措施 (Checklist)
                  </h4>
                  <div className="space-y-2">
                    {assessment.recommended_actions?.map((act, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-lg bg-orbit-surface2/60 border border-orbit-border/50 text-xs text-(--text-secondary) flex items-start gap-2.5"
                      >
                        <span className="shrink-0 w-4 h-4 rounded-full bg-orbit-success/20 text-status-success flex items-center justify-center font-bold text-[10px] mt-0.5">
                          {idx + 1}
                        </span>
                        <span>{act}</span>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Evidence citation */}
                {assessment.evidence_refs && assessment.evidence_refs.length > 0 && (
                  <div className="text-xs text-(--text-muted) pt-2 border-t border-orbit-border flex items-center gap-2">
                    <span>证据链原文引用:</span>
                    {assessment.evidence_refs.map((ref, idx) => (
                      <span key={idx} className="font-mono text-orbit-primary">
                        {ref.source}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="py-8 text-center text-(--text-muted)">
                暂无专门生成的 AI 风险评估记录
              </div>
            )}
          </Card>

          {/* Quick Integration Actions */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Card
              onClick={() => navigate('/ai/selection')}
              className="p-4 bg-orbit-surface border-orbit-border hover:border-orbit-primary/40 cursor-pointer transition-all group"
            >
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-orbit-primary/10 text-orbit-primary group-hover:scale-105 transition-transform">
                  <ShoppingBag className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-orbit-text group-hover:text-orbit-primary">
                    去多因子 AI 选品
                  </h4>
                  <p className="text-xs text-(--text-muted) mt-0.5">
                    基于合规红线过滤不可售/违禁品类
                  </p>
                </div>
              </div>
            </Card>

            <Card
              onClick={() => navigate('/ops/script-library')}
              className="p-4 bg-orbit-surface border-orbit-border hover:border-orbit-primary/40 cursor-pointer transition-all group"
            >
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-orbit-primary/10 text-orbit-primary group-hover:scale-105 transition-transform">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h4 className="text-sm font-semibold text-orbit-text group-hover:text-orbit-primary">
                    话术模板库合规校验
                  </h4>
                  <p className="text-xs text-(--text-muted) mt-0.5">
                    核验话术模板中的违禁词与合规规范
                  </p>
                </div>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </div>
  )
}
export default ChangeDetailPage
