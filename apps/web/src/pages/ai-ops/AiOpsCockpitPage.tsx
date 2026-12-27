import { useState, useEffect } from 'react'
import { shanghaiToday } from '@/utils/date'
import { motion } from 'framer-motion'
import {
  Flame,
  CheckCircle2,
  ArrowRight,
  ShieldCheck,
  Check,
  X,
  Calendar,
  Sparkles,
} from 'lucide-react'
import { cn } from '@/utils/cn'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { GaugeRing, TrendChart, ComparisonBars } from '@/components/charts'
import { fetchTodayBattleData, decideApproval, type TodayBattleData } from '@/services/ai-ops-data'
import { api } from '@/services/api'
import { toast } from '@/utils/toast'
import { useAuth } from '@/hooks/useAuth'
import { useCopilotPageContext } from '@/contexts/CopilotContext'

interface ComplianceReminderData {
  counts: { newRules: number; highRisk: number; effectiveThisWeek: number }
  categories: string[]
  latest: Array<{
    id: number
    platform_code: string
    title: string
    category: string
    risk_level: string
    source_url: string
    effective_at: string | null
    ai_summary: string
    change_id?: number | null
    is_read?: boolean | null
  }>
}

const CASE_STATUS_TEXT: Record<string, string> = {
  DRAFT: '草稿',
  INVESTIGATING: '调查中',
  PROPOSED: '已提案',
  AWAITING_APPROVAL: '待审批',
  APPROVED: '已批准',
  EXECUTING: '执行中',
  AWAITING_REVIEW: '待复核',
  REVIEWED: '已复核',
  ARCHIVED: '已归档',
  DATA_INSUFFICIENT: '数据不足',
  BLOCKED: '已阻断',
  REJECTED: '已驳回',
  CANCELLED: '已取消',
}

const GATE_TEXT: Record<string, string> = {
  PASS: '证据质量：通过',
  FAIL: '证据质量：未通过',
  NOT_EVALUABLE: '证据质量：不可评估',
}

export function AiOpsCockpitPage() {
  const { hasModule } = useAuth()
  const canReadCompliance = hasModule('compliance')
  const [data, setData] = useState<TodayBattleData | null>(null)
  const [compliance, setCompliance] = useState<ComplianceReminderData | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'pending' | 'executed'>('pending')
  const [decidedCases, setDecidedCases] = useState<Record<string, 'approved' | 'rejected'>>({})
  const [reloadTick, setReloadTick] = useState(0)

  useCopilotPageContext({
    domain: 'cockpit',
    label: 'AI 作战指挥舱',
    date: data?.date || shanghaiToday(0),
    contextLabel: '每日作战指挥与决策审批',
    summary: data
      ? `日期 ${data.date}，待审批决策案 ${data.pendingDecisionCases.length} 条，新规提醒 ${compliance?.counts.newRules ?? 0} 条（高危 ${compliance?.counts.highRisk ?? 0} 条）`
      : undefined,
    quickPrompts: ['汇总今日待审批决策案与风险点', '今天哪些高危合规新规即将生效？'],
    onActionSuccess: () => setReloadTick((n) => n + 1),
  })

  useEffect(() => {
    fetchTodayBattleData().then((res) => {
      setData(res)
      setLoading(false)
    })
    if (canReadCompliance) {
      api.get<ComplianceReminderData>('/api/v1/ai-ops/compliance-reminders')
        .then(setCompliance)
        .catch(() => undefined)
    }
  }, [reloadTick, canReadCompliance])

  const handleDecision = async (caseId: number, id: string, decision: 'approved' | 'rejected') => {
    const ok = await decideApproval(caseId, decision === 'approved' ? 'approve' : 'reject')
    if (!ok) {
      toast.error(`决策案 ${id} 提交失败，请稍后重试`)
      return
    }
    setDecidedCases(prev => ({ ...prev, [id]: decision }))
  }

  const handleAckReminder = async (changeId: number) => {
    try {
      await api.post(`/compliance/changes/${changeId}/ack`, {})
      setCompliance((prev) =>
        prev
          ? {
              ...prev,
              latest: prev.latest.map((item) =>
                item.change_id === changeId ? { ...item, is_read: true } : item
              ),
            }
          : prev
      )
    } catch {
      toast.error('标记已读失败，请稍后重试')
    }
  }

  if (loading || !data) {
    return (
      <div className="flex min-h-screen flex-1 items-center justify-center bg-orbit-bg p-12">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-orbit-primary border-t-transparent" />
          <p className="text-[12.5px] font-medium tracking-wide text-(--text-muted)">
            AI 运营引擎载入实时经营数据中...
          </p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 space-y-6 overflow-y-auto bg-orbit-bg p-6 text-(--text-primary) lg:p-8">
      {/* ── 顶部标题栏 ── */}
      <div className="flex flex-col justify-between gap-5 border-b border-orbit-border pb-5 md:flex-row md:items-end">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-orbit-accent-deep/40 bg-orbit-accent/35 px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em] text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
              <span className="h-1.5 w-1.5 rounded-full bg-orbit-accent-deep" />
              工作面 1 · 作战台
            </span>
            <span className="font-mono text-[11px] text-(--text-subtle)">{data.date} 日循环</span>
          </div>
          <h1 className="flex flex-wrap items-center gap-2.5 text-[26px] font-extrabold leading-none tracking-[-0.04em]">
            今日经营作战单
            <Badge variant="accent">AI 默认执行 · 人管例外</Badge>
          </h1>
          <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-(--text-muted)">
            第一性问题：<span className="font-semibold text-(--text-primary)">今天这场怎么打</span>。AI
            持续观察经营、诊断问题、产出可执行决策草案供您拍板。
          </p>
        </div>

        {/* 顶部指标速览 */}
        <div className="flex items-stretch gap-2.5">
          <div className="hidden w-30 items-center justify-center rounded-lg border border-orbit-border bg-orbit-surface sm:flex">
            <GaugeRing
              value={data.targetGmv && data.targetGmv > 0 ? (data.actualGmv / data.targetGmv) * 100 : null}
              label="目标达成"
              size={92}
            />
          </div>
          <div className="min-w-37.5 rounded-lg border border-orbit-border bg-orbit-surface px-4 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-(--text-subtle)">
              今日目标支付 GMV
            </p>
            <p className="metric-num mt-0.5 text-xl font-extrabold leading-tight text-orbit-primary">
              {data.targetGmv != null ? `¥${(data.targetGmv / 10000).toFixed(1)}万` : '未设目标'}
            </p>
            <p className="mt-0.5 font-mono text-[10.5px] text-(--text-muted)">
              实际 ¥{(data.actualGmv / 10000).toFixed(2)}万
            </p>
          </div>
          <div className="min-w-37.5 rounded-lg border border-orbit-border bg-orbit-surface px-4 py-2.5">
            <p className="text-[10.5px] font-semibold uppercase tracking-[0.08em] text-(--text-subtle)">
              AI 预测达成{data.prediction ? `（区间 ${(data.prediction.interval[0] / 10000).toFixed(1)}–${(data.prediction.interval[1] / 10000).toFixed(1)}万）` : ''}
            </p>
            <p className="metric-num mt-0.5 text-xl font-extrabold leading-tight text-orbit-success dark:text-orbit-accent">
              {data.predictedGmv != null ? `¥${(data.predictedGmv / 10000).toFixed(1)}万` : '数据不足'}
            </p>
          </div>
        </div>
      </div>

      {/* ── 今天的变化（硬限制最多 3 项） ── */}
      <section className="rounded-xl border border-orbit-border bg-orbit-surface p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-orbit-border pb-3">
          <h2 className="flex items-center gap-2 text-[13px] font-bold tracking-tight">
            <Flame className="h-3.5 w-3.5 text-orbit-primary" />
            今天的变化
            <span className="rounded-[3px] bg-orbit-surface3 px-1.5 py-0.5 font-mono text-[10px] font-bold text-(--text-muted)">
              最多 3 项
            </span>
          </h2>
          <a
            href="/ai-ops/governance/cases"
            className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-orbit-primary hover:text-orbit-primary-dark"
          >
            进入调查与决策
            <ArrowRight className="h-3 w-3" />
          </a>
        </div>
        {data.pendingDecisionCases.length === 0 ? (
          <p className="py-4 text-center text-xs text-(--text-muted)">
            今天暂无需要关注的变化（无待处理决策案）
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {data.pendingDecisionCases.slice(0, 3).map((change) => (
              <div key={change.id} className="rounded-[9px] border border-orbit-border bg-orbit-surface2/70 p-3.5">
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-[3px] border border-orbit-border bg-orbit-surface3 px-1.5 py-0.5 font-mono text-[10px] font-bold text-(--text-secondary)">
                    {change.id}
                  </span>
                  <Badge variant={change.status === 'AWAITING_APPROVAL' ? 'warning' : 'neutral'}>
                    {CASE_STATUS_TEXT[change.status] || change.status}
                  </Badge>
                </div>
                <p className="line-clamp-2 text-[12.5px] font-semibold">{change.subject}</p>
                <div className="mt-2 space-y-1 text-[11px] text-(--text-muted)">
                  <p className={change.dataGateStatus === 'PASS' ? 'text-orbit-success dark:text-orbit-accent' : 'text-status-warning'}>
                    {GATE_TEXT[change.dataGateStatus] || `证据质量：${change.dataGateStatus}`}
                  </p>
                  <p>影响范围：{change.domain} · 责任岗 {change.ownerName || '未指定'}</p>
                  <p className="font-mono text-(--text-subtle)">{change.proposal.expectedGain}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* ── 首页风控提醒：新规 / 高危 / 本周生效 + 类目匹配最新 3 条 ── */}
      {compliance && (
        <section className="rounded-xl border border-orbit-border bg-orbit-surface p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-orbit-border pb-3">
            <h2 className="flex items-center gap-2 text-[13px] font-bold tracking-tight">
              <ShieldCheck className="h-3.5 w-3.5 text-orbit-primary" />
              风控提醒
              <span className="rounded-[3px] bg-orbit-surface3 px-1.5 py-0.5 font-mono text-[10px] font-bold text-(--text-muted)">
                匹配当前角色类目
              </span>
            </h2>
            <a
              href="/compliance/rules"
              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-orbit-primary hover:text-orbit-primary-dark"
            >
              进入合规风控雷达
              <ArrowRight className="h-3 w-3" />
            </a>
          </div>

          <div className="grid grid-cols-3 gap-3">
            {[
              { label: '近 7 天新规', value: compliance.counts.newRules, tone: 'text-orbit-primary' },
              { label: '高风险规则', value: compliance.counts.highRisk, tone: 'text-status-warning' },
              { label: '本周将生效', value: compliance.counts.effectiveThisWeek, tone: 'text-orbit-success dark:text-orbit-accent' },
            ].map((item) => (
              <div key={item.label} className="rounded-[9px] border border-orbit-border bg-orbit-surface2/70 px-3 py-2.5">
                <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--text-subtle)">{item.label}</p>
                <p className={cn('metric-num mt-1 text-[22px] font-extrabold leading-none', item.tone)}>{item.value}</p>
              </div>
            ))}
          </div>

          {compliance.latest.length > 0 && (
            <ul className="mt-3 space-y-1.5">
              {compliance.latest.map((rule) => (
                <li key={rule.id} className="flex items-start justify-between gap-3 rounded-[7px] bg-orbit-surface2/50 px-3 py-2">
                  <div className="min-w-0">
                    {rule.change_id ? (
                      <a href={`/compliance/changes/${rule.change_id}`} className="block truncate text-xs font-semibold hover:text-orbit-primary">
                        {rule.title}
                      </a>
                    ) : (
                      <p className="truncate text-xs font-semibold">{rule.title}</p>
                    )}
                    <p className="mt-0.5 truncate text-[10.5px] text-(--text-muted)">
                      {rule.ai_summary || `${rule.category} · ${rule.platform_code}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {rule.change_id && !rule.is_read && (
                      <button
                        type="button"
                        onClick={() => void handleAckReminder(rule.change_id!)}
                        className="rounded border border-orbit-border px-2 py-0.5 text-[10.5px] text-(--text-secondary) hover:border-orbit-primary/50 hover:text-orbit-primary"
                      >
                        标为已读
                      </button>
                    )}
                    {rule.change_id && rule.is_read && (
                      <span className="text-[10.5px] text-(--text-muted)">已读</span>
                    )}
                    <Badge variant={rule.risk_level === 'critical' ? 'danger' : rule.risk_level === 'high' ? 'warning' : 'neutral'}>
                      {rule.risk_level === 'critical' ? '极高危' : rule.risk_level === 'high' ? '高危' : '关注'}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* ── Bento 经营图形带：场次/预测区间曲线 + 待拍板决策收益对比 ── */}
      {(() => {
        const sessionSeries = data.todaySessions.map((s, idx) => {
          const share = Math.max(data.todaySessions.length, 1)
          const predLow = data.prediction ? Math.round(((data.prediction.interval[0] / share) * (idx + 1)) / 100) / 100 : null
          const predHigh = data.prediction ? Math.round(((data.prediction.interval[1] / share) * (idx + 1)) / 100) / 100 : null
          return {
            slot: s.timeRange && s.timeRange !== '--:-- ~ --:--' ? s.timeRange : `场次 ${idx + 1}`,
            actualWan: Math.round((Number(s.gmv || 0) / 10000) * 100) / 100,
            targetWan: s.targetGmv != null ? Math.round((Number(s.targetGmv) / 10000) * 100) / 100 : null,
            ...(predLow != null && predHigh != null ? { predLowWan: predLow, predHighWan: predHigh } : {}),
          }
        })

        const decisionBenefitBars = data.pendingDecisionCases.slice(0, 5).map((c) => {
          const raw = String(c.proposal?.expectedGain || '')
          const match = raw.match(/([-+]?\d+(?:\.\d+)?)\s*(万|w|%)?/i)
          let gainScore = match ? Math.abs(parseFloat(match[1])) : (c.confidence ? Math.round(c.confidence * 100) : 0)
          if (match && !match[2] && gainScore > 1000) gainScore = Math.round((gainScore / 10000) * 100) / 100
          return {
            name: c.subject.length > 14 ? `${c.subject.slice(0, 14)}…` : c.subject,
            value: gainScore,
            confidencePct: c.confidence != null ? Math.round(c.confidence * 100) : 0,
          }
        })

        return (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <TrendChart
                title="场次 GMV 目标达成与预测区间"
                subtitle={data.prediction ? `${data.prediction.method}（区间 ${(data.prediction.interval[0] / 10000).toFixed(1)}–${(data.prediction.interval[1] / 10000).toFixed(1)} 万）` : '今日排期各场次实际与目标对比'}
                data={sessionSeries}
                xKey="slot"
                unit="万"
                height={200}
                series={[
                  { key: 'actualWan', label: '实际 GMV', variant: 'area' },
                  { key: 'targetWan', label: '目标 GMV', variant: 'line' },
                  ...(data.prediction
                    ? [
                        { key: 'predLowWan', label: '预测下界', variant: 'line' as const },
                        { key: 'predHighWan', label: '预测上界', variant: 'line' as const },
                      ]
                    : []),
                ]}
                caliber={[{ label: '口径', value: '实时场次流水（万元）· 预测区间非真实成交' }]}
                emptyMessage="今日暂无排期场次数据"
              />
            </div>
            <div className="lg:col-span-5">
              <ComparisonBars
                title="待拍板决策预期收益对比"
                subtitle="按待决策事项预期增量 / 置信度对比"
                data={decisionBenefitBars}
                categoryKey="name"
                layout="vertical"
                categoryWidth={110}
                height={200}
                series={[
                  { key: 'value', label: '预期收益分值' },
                  { key: 'confidencePct', label: '置信度 (%)' },
                ]}
                caliber={[{ label: '口径', value: '取决策提案 expectedGain 与系统置信度' }]}
                emptyMessage="暂无待拍板决策案"
              />
            </div>
          </div>
        )
      })()}

      {/* ── 核心分栏 ── */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* 左侧：AI 决策中心 */}
        <div className="space-y-5 lg:col-span-8">
          {/* Tab 切换 */}
          <div className="flex items-center gap-1.5 rounded-[9px] border border-orbit-border bg-orbit-surface2 p-1">
            <button
              onClick={() => setActiveTab('pending')}
              className={cn(
                'flex flex-1 items-center justify-center gap-2 rounded-[7px] px-3.5 py-2 text-[12.5px] font-semibold transition-all sm:flex-none',
                activeTab === 'pending'
                  ? 'bg-orbit-ink text-orbit-snow shadow-[0_1px_2px_rgba(23,23,23,0.14)] dark:bg-orbit-snow dark:text-orbit-ink'
                  : 'text-(--text-muted) hover:text-(--text-primary)'
              )}
            >
              <Flame className={cn('h-3.5 w-3.5', activeTab === 'pending' ? 'text-orbit-primary-light dark:text-orbit-primary' : 'text-status-brand')} />
              <span>待我拍板决策 (L3/R3)</span>
              <span
                className={cn(
                  'rounded-[3px] px-1.5 py-px font-mono text-[10.5px]',
                  activeTab === 'pending' ? 'bg-white/15 text-orbit-snow dark:bg-orbit-ink/12 dark:text-orbit-ink' : 'bg-orbit-primary/10 text-status-brand'
                )}
              >
                {data.pendingDecisionCases.length}
              </span>
            </button>

            <button
              onClick={() => setActiveTab('executed')}
              className={cn(
                'flex flex-1 items-center justify-center gap-2 rounded-[7px] px-3.5 py-2 text-[12.5px] font-semibold transition-all sm:flex-none',
                activeTab === 'executed'
                  ? 'bg-orbit-ink text-orbit-snow shadow-[0_1px_2px_rgba(23,23,23,0.14)] dark:bg-orbit-snow dark:text-orbit-ink'
                  : 'text-(--text-muted) hover:text-(--text-primary)'
              )}
            >
              <CheckCircle2 className={cn('h-3.5 w-3.5', activeTab === 'executed' ? 'text-orbit-accent dark:text-status-ai' : 'text-status-success')} />
              <span>AI 今日替你做了什么 (L1/L2)</span>
              <span
                className={cn(
                  'rounded-[3px] px-1.5 py-px font-mono text-[10.5px]',
                  activeTab === 'executed' ? 'bg-white/15 text-orbit-snow dark:bg-orbit-ink/12 dark:text-orbit-ink' : 'bg-(--text-subtle)/10 text-(--text-muted)'
                )}
              >
                {data.aiActionsExecutedToday.length}
              </span>
            </button>
          </div>

          {/* 待拍板决策 */}
          {activeTab === 'pending' ? (
            <div className="space-y-3.5">
              {data.pendingDecisionCases.length === 0 && (
                <Card className="p-10 text-center text-[12.5px] text-(--text-muted)">
                  暂无待拍板的 AI 决策案
                </Card>
              )}
              {data.pendingDecisionCases.map((caseItem) => {
                const decided = decidedCases[caseItem.id]
                return (
                  <motion.div
                    key={caseItem.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    className={cn(
                      'relative overflow-hidden rounded-xl border p-5 transition-all',
                      decided === 'approved'
                        ? 'border-orbit-accent-deep/40 bg-orbit-accent/[0.07]'
                        : decided === 'rejected'
                          ? 'border-orbit-border bg-orbit-surface2/60 opacity-60'
                          : 'border-orbit-border bg-orbit-surface hover:border-orbit-border2'
                    )}
                  >
                    {/* 左侧状态条：待处理橙红 / 已采纳荧光绿 */}
                    <span
                      className={cn(
                        'absolute inset-y-0 left-0 w-0.75',
                        decided === 'approved'
                          ? 'bg-orbit-accent-deep'
                          : decided === 'rejected'
                            ? 'bg-(--text-subtle)'
                            : 'bg-orbit-primary'
                      )}
                    />

                    <div className="mb-3 flex flex-col justify-between gap-3 md:flex-row md:items-start">
                      <div className="min-w-0">
                        <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                          <span className="rounded-[3px] border border-orbit-border bg-orbit-surface3 px-1.5 py-0.5 font-mono text-[10px] font-bold text-(--text-secondary)">
                            {caseItem.id}
                          </span>
                          <Badge variant={caseItem.proposal.risk === 'R3' ? 'warning' : 'neutral'}>
                            风险级别 {caseItem.proposal.risk}
                          </Badge>
                          <span className="font-mono text-[11px] text-(--text-subtle)">
                            置信度 {caseItem.confidence != null ? `${(caseItem.confidence * 100).toFixed(0)}%` : '未评分'}
                          </span>
                        </div>
                        <h3 className="truncate text-[15px] font-bold tracking-tight">{caseItem.subject}</h3>
                      </div>

                      {!decided ? (
                        caseItem.status === 'AWAITING_APPROVAL' ? (
                          <div className="flex shrink-0 items-center gap-2 self-end md:self-auto">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => handleDecision(caseItem.caseId, caseItem.id, 'rejected')}
                            >
                              <X className="h-3.5 w-3.5" />
                              驳回
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() => handleDecision(caseItem.caseId, caseItem.id, 'approved')}
                            >
                              <Check className="h-3.5 w-3.5" />
                              采纳并执行
                            </Button>
                          </div>
                        ) : (
                          <a
                            href="/ai-ops/governance/cases"
                            className="inline-flex shrink-0 items-center gap-1 self-end text-[11.5px] font-semibold text-orbit-primary hover:underline md:self-auto"
                          >
                            当前：{CASE_STATUS_TEXT[caseItem.status] || caseItem.status} · 进入决策流
                            <ArrowRight className="h-3 w-3" />
                          </a>
                        )
                      ) : (
                        <Badge variant={decided === 'approved' ? 'accent' : 'neutral'} dot className="self-end md:self-auto">
                          {decided === 'approved' ? '已采纳 · 动作已入库执行' : '已驳回'}
                        </Badge>
                      )}
                    </div>

                    {/* AI 诊断（荧光绿语言） */}
                    <div className="mb-3 space-y-1.5 rounded-lg border-l-2 border-orbit-accent-deep bg-orbit-accent/[0.08] p-3.5">
                      <p className="flex items-center gap-1.5 text-[11.5px] font-semibold text-orbit-success dark:text-orbit-accent">
                        <span className="h-1.5 w-1.5 rounded-full bg-orbit-accent-deep" />
                        核心问题：{caseItem.question}
                      </p>
                      <p className="pl-3 text-xs leading-relaxed text-(--text-secondary)">
                        <strong className="font-semibold text-(--text-muted)">AI 诊断：</strong>
                        {caseItem.diagnosis}
                      </p>
                    </div>

                    {/* 建议动作与收益预估 */}
                    <div className="mb-3 grid grid-cols-1 gap-3 rounded-lg border border-orbit-border bg-orbit-surface2 p-3 text-xs sm:grid-cols-3">
                      <div>
                        <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--text-subtle)">
                          候选提案
                        </span>
                        <span className="mt-0.5 block font-medium">{caseItem.proposal.action}</span>
                      </div>
                      <div>
                        <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--text-subtle)">
                          预期增量
                        </span>
                        <span className="metric-num mt-0.5 block font-bold text-orbit-success dark:text-orbit-accent">
                          {caseItem.proposal.expectedGain}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-(--text-subtle)">
                          成本 / 影响
                        </span>
                        <span className="metric-num mt-0.5 block font-medium text-status-warning">
                          {caseItem.proposal.cost}
                        </span>
                      </div>
                    </div>

                    {/* 证据链 */}
                    <div>
                      <div className="mb-1.5 flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-(--text-subtle)">
                        <ShieldCheck className="h-3.5 w-3.5 text-orbit-primary" />
                        <span>Critic 数字复算证据链（三口径已对齐，不可篡改）</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {caseItem.evidence.map((ev, i) => (
                          <div
                            key={i}
                            className="inline-flex items-center gap-2 rounded-[5px] border border-orbit-border bg-orbit-surface px-2 py-1 font-mono text-[11px]"
                          >
                            <span className="text-(--text-muted)">{ev.metric}</span>
                            <span className="font-bold text-(--text-primary)">{ev.value}</span>
                            <span className="border-l border-orbit-border pl-1.5 text-[9.5px] text-(--text-subtle)">
                              {ev.caliber}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </motion.div>
                )
              })}
            </div>
          ) : (
            /* 已自动执行清单 */
            <Card className="divide-y divide-orbit-border p-5">
              {data.aiActionsExecutedToday.length === 0 && (
                <div className="py-8 text-center text-[12.5px] text-(--text-muted)">今日暂无 AI 自动执行动作</div>
              )}
              {data.aiActionsExecutedToday.map((act) => (
                <div key={act.id} className="flex items-center justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 rounded-[3px] border border-orbit-accent-deep/35 bg-orbit-accent/30 px-1.5 py-0.5 font-mono text-[10px] font-bold text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
                      {act.level}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-[12.5px] font-semibold">{act.title}</p>
                        <span className="font-mono text-[11px] text-(--text-subtle)">{act.time}</span>
                      </div>
                      <p className="mt-0.5 text-[11.5px] text-(--text-muted)">
                        类型：<span className="text-(--text-secondary)">{act.type}</span> · 效果：
                        <span className="font-semibold text-orbit-success dark:text-orbit-accent">{act.impact}</span>
                      </p>
                    </div>
                  </div>
                  <Badge variant="accent" className="shrink-0">已生效</Badge>
                </div>
              ))}
            </Card>
          )}
        </div>

        {/* 右侧：今日场次 & 原则 */}
        <div className="space-y-5 lg:col-span-4">
          {/* 今日作战场次 */}
          <Card className="p-5">
            <div className="mb-3.5 flex items-center justify-between border-b border-orbit-border pb-3">
              <h3 className="flex items-center gap-2 text-[13px] font-bold tracking-tight">
                <Calendar className="h-3.5 w-3.5 text-orbit-primary" />
                今日作战场次
              </h3>
              <a
                href="/ai-ops/session/planning"
                className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-orbit-primary hover:text-orbit-primary-dark"
              >
                排品台
                <ArrowRight className="h-3 w-3" />
              </a>
            </div>

            <div className="relative space-y-3 pl-4 before:absolute before:bottom-3 before:left-1.25 before:top-3 before:w-px before:bg-orbit-border">
              {data.todaySessions.length === 0 && (
                <div className="py-6 text-center text-[11.5px] text-(--text-muted)">今日暂无排期场次</div>
              )}
              {data.todaySessions.map((session) => (
                <div
                  key={session.id}
                  className={cn(
                    'relative rounded-[9px] border p-3.5 transition-all',
                    session.status === 'live'
                      ? 'border-orbit-accent-deep/45 bg-orbit-accent/[0.1]'
                      : 'border-orbit-border bg-orbit-surface2/70'
                  )}
                >
                  <span
                    className={cn(
                      'absolute -left-3.75 top-4 h-2.5 w-2.5 rounded-full border-2 border-orbit-surface',
                      session.status === 'live'
                        ? 'bg-orbit-accent-deep animate-pulse'
                        : session.status === 'ended'
                          ? 'bg-(--text-subtle)'
                          : 'bg-orbit-primary'
                    )}
                  />
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-semibold">{session.title}</span>
                    {session.status === 'live' ? (
                      <span className="inline-flex shrink-0 items-center gap-1 rounded-[3px] bg-orbit-accent px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide text-orbit-ink">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-orbit-ink" />
                        直播盯盘中
                      </span>
                    ) : (
                      <Badge variant={session.status === 'ended' ? 'neutral' : 'primary'}>
                        {session.status === 'ended' ? '已下播待复盘' : '待开播'}
                      </Badge>
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between text-[11.5px] text-(--text-muted)">
                    <span>主播：{session.anchorName}</span>
                    <span className="metric-num font-bold text-(--text-primary)">
                      目标 {session.targetGmv != null ? `¥${(session.targetGmv / 10000).toFixed(1)}w` : '—'}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between border-t border-orbit-border pt-1.5 text-[10.5px] text-(--text-subtle)">
                    <span>{session.timeRange}</span>
                    {session.status === 'ended' ? (
                      <a href="/ai-ops/session/review" className="inline-flex items-center gap-0.5 font-semibold text-orbit-primary hover:underline">
                        生成五段复盘
                        <ArrowRight className="h-3 w-3" />
                      </a>
                    ) : session.status === 'live' ? (
                      <a href="/ai-ops/session/live-watch" className="inline-flex items-center gap-0.5 font-semibold text-orbit-success hover:underline dark:text-orbit-accent">
                        进入盯盘驾驶舱
                        <ArrowRight className="h-3 w-3" />
                      </a>
                    ) : (
                      <a href="/ai-ops/session/planning" className="inline-flex items-center gap-0.5 font-semibold text-(--text-muted) hover:text-(--text-primary)">
                        检查排品表
                        <ArrowRight className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* 核心原则（墨黑底 + 荧光绿点） */}
          <div className="rounded-xl border border-orbit-ink bg-orbit-ink p-5 dark:border-orbit-border2 dark:bg-orbit-surface2">
            <h4 className="mb-3 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.12em] text-orbit-snow/55">
              <Sparkles className="h-3.5 w-3.5 text-orbit-accent" />
              AI 运营系统核心原则
            </h4>
            <div className="space-y-2.5 text-[11.5px] leading-relaxed text-orbit-snow/70">
              <div className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-orbit-accent" />
                <span>主语永远是<strong className="font-semibold text-orbit-snow">动作</strong>，绝不把报表单据当主角</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-orbit-accent" />
                <span>产出必须是<strong className="font-semibold text-orbit-snow">可执行物</strong>（可入库、可审批）</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-orbit-accent" />
                <span>下播 30 分钟出复盘，<strong className="font-semibold text-orbit-snow">行动项自动验证效果</strong></span>
              </div>
              <div className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-orbit-accent" />
                <span>底层数据 100% 消费主系统真实流水，双向闭环</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
