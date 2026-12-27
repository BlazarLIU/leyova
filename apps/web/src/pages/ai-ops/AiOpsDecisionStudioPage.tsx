/**
 * AiOpsDecisionStudioPage — 开播作战决策台（Wave 2）
 *
 * 三步向导：
 *   ① 目标与约束（读取真实场次 / 目标 / 成本证据）
 *   ② 多方案比选沙盘（五类生成器 → DecisionMatrix 对比）
 *   ③ 人工选定并填写理由 → 提交审批（选定动作永远由人触发）
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  PackageSearch,
  Megaphone,
  ShieldAlert,
  Sparkles,
  MessageSquareText,
} from 'lucide-react'
import { DecisionMatrix } from '@/components/charts'
import {
  decisionCaseAction,
  fetchDecisionStudioContext,
  generateDecisionStudio,
  selectDecisionOption,
  type DecisionMatrixRowItem,
  type StudioContextPayload,
  type StudioGenerationResult,
  type StudioScene,
} from '@/services/ai-ops-data'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'
import { useCopilotPageContext } from '@/contexts/CopilotContext'

const SCENES: Array<{ key: StudioScene; label: string; icon: typeof CalendarClock; hint: string }> = [
  { key: 'schedule', label: '排班', icon: CalendarClock, hint: '场次时段、主播与时长怎么排' },
  { key: 'assortment', label: '排品', icon: PackageSearch, hint: '引流 / 福利 / 利润款如何组合' },
  { key: 'script', label: '提词话术', icon: MessageSquareText, hint: '开场、逼单与合规改写' },
  { key: 'ads', label: '投放', icon: Megaphone, hint: '预算、ROI 与小额测试' },
  { key: 'compliance', label: '合规', icon: ShieldAlert, hint: '风险整改与话术停用' },
]

const money = (v: number | null | undefined) =>
  v == null ? '—' : `¥${Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`

const WB_FIELDS: Record<StudioScene, Array<{ key: string; label: string; placeholder: string }>> = {
  schedule: [
    { key: 'roomId', label: '直播间 ID', placeholder: '如 1' },
    { key: 'anchorId', label: '主播 ID', placeholder: '如 3' },
    { key: 'planDate', label: '排班日期', placeholder: 'YYYY-MM-DD' },
  ],
  assortment: [
    { key: 'sessionId', label: '场次 ID', placeholder: '如 1024' },
    { key: 'productId', label: '商品 ID', placeholder: '如 3001' },
    { key: 'businessDate', label: '业务日期', placeholder: 'YYYY-MM-DD' },
  ],
  script: [
    { key: 'title', label: '提词卡标题', placeholder: '如「开场 30 秒破冰」' },
    { key: 'content', label: '话术正文', placeholder: '填写可直接上播的话术正文' },
  ],
  ads: [],
  compliance: [],
}

export function AiOpsDecisionStudioPage() {
  const [scene, setScene] = useState<StudioScene>('schedule')
  const [sessionId, setSessionId] = useState('')
  const [context, setContext] = useState<StudioContextPayload | null>(null)
  const [generation, setGeneration] = useState<StudioGenerationResult | null>(null)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const [budgetCap, setBudgetCap] = useState('')
  const [writeback, setWriteback] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState<{ caseId: number; caseNo: string; status: string } | null>(null)

  const loadContext = useCallback(
    async (targetScene: StudioScene, targetSessionId?: number) => {
      setLoading(true)
      const res = await fetchDecisionStudioContext(targetScene, targetSessionId)
      setContext(res)
      setLoading(false)
      return res
    },
    [],
  )

  useEffect(() => {
    setGeneration(null)
    setSelectedKey(null)
    setSubmitted(null)
    setWriteback({})
    const sid = Number(sessionId)
    void loadContext(scene, Number.isInteger(sid) && sid > 0 ? sid : undefined)
  }, [scene, loadContext])

  const ctx = context?.context
  const gap = ctx?.targetGmv != null && ctx?.actualGmv != null ? ctx.targetGmv - ctx.actualGmv : null

  useCopilotPageContext({
    domain: 'decisions',
    label: '开播作战决策台',
    sessionId: Number(sessionId) > 0 ? Number(sessionId) : null,
    contextLabel: `决策场景：${SCENES.find((s) => s.key === scene)?.label || scene}`,
    summary: `场景 ${scene}，待比选方案 ${generation?.matrix?.length ?? 0} 个${submitted ? `，已提交决策案 #${submitted.caseNo}` : ''}`,
    quickPrompts: ['对比当前场景各方案的风险与预期 ROI', '查询当前所有待审批的决策案'],
  })

  const matrixRows: DecisionMatrixRowItem[] = useMemo(() => generation?.matrix || [], [generation])

  const handleGenerate = async () => {
    setLoading(true)
    const sid = Number(sessionId)
    const res = await generateDecisionStudio({
      scene,
      sessionId: Number.isInteger(sid) && sid > 0 ? sid : undefined,
      budgetCap: budgetCap.trim() === '' ? undefined : Number(budgetCap),
      writeback: normalizeWriteback(writeback),
      persist: false,
    })
    setLoading(false)
    if (!res) {
      toast.error('方案生成失败，请检查场景上下文')
      return
    }
    setGeneration(res.generation)
    setSelectedKey(null)
    setSubmitted(null)
    toast.success(`已生成 ${res.generation.options.length} 个可比方案`)
  }

  const handleSubmit = async () => {
    if (!generation) return
    if (!selectedKey) {
      toast.error('请先人工选定一个方案')
      return
    }
    if (reason.trim().length < 20) {
      toast.error('选择理由必填且不少于 20 字')
      return
    }
    setBusy(true)
    const sid = Number(sessionId)
    const persisted = await generateDecisionStudio({
      scene,
      sessionId: Number.isInteger(sid) && sid > 0 ? sid : undefined,
      budgetCap: budgetCap.trim() === '' ? undefined : Number(budgetCap),
      writeback: normalizeWriteback(writeback),
      persist: true,
    })
    if (!persisted?.caseRow) {
      setBusy(false)
      toast.error('决策案落库失败，请稍后重试')
      return
    }
    const caseRow = persisted.caseRow
    const selected = await selectDecisionOption(caseRow.id, selectedKey, reason.trim())
    if (!selected.ok) {
      setBusy(false)
      toast.error(selected.message || '选定方案失败')
      return
    }
    const submittedRes = await decisionCaseAction(caseRow.id, 'submit')
    setBusy(false)
    if (!submittedRes.ok) {
      toast.error(submittedRes.message || '提交审批失败（可能数据门禁未通过）')
      return
    }
    setSubmitted({ caseId: caseRow.id, caseNo: caseRow.caseNo, status: 'AWAITING_APPROVAL' })
    toast.success(`决策案 ${caseRow.caseNo} 已提交审批`)
  }

  const activeScene = SCENES.find((s) => s.key === scene)!
  const wbFields = WB_FIELDS[scene]

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-orbit-bg p-6 text-(--text-primary) lg:p-8">
      <div className="mx-auto max-w-350 space-y-6">
        {/* 标题 */}
        <div className="flex flex-col justify-between gap-4 border-b border-orbit-border pb-5 md:flex-row md:items-end">
          <div>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-orbit-accent-deep/40 bg-orbit-accent/35 px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em] text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
                <Sparkles className="h-3 w-3" />
                Decision Studio · 开播作战决策台
              </span>
              <span className="font-mono text-[11px] text-(--text-subtle)">
                目标与约束 → 方案沙盘 → 人工选定与审批
              </span>
            </div>
            <h1 className="text-[26px] font-extrabold leading-none tracking-[-0.04em]">把决策真正做出来</h1>
            <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-(--text-muted)">
              五类生成器产出 2~4 个可比方案（必须含「不做」），数值全部来自真实证据；
              系统只给推荐，最终选定与理由由人填写。
            </p>
          </div>
          <Link
            to="/ai-ops/governance/cases"
            className="inline-flex items-center gap-1.5 rounded-lg border border-orbit-border px-3 py-2 text-xs font-semibold text-(--text-secondary) transition-colors hover:bg-orbit-surface2"
          >
            <ClipboardCheck className="h-3.5 w-3.5" />
            查看全部决策案
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        {/* Step 1 / 场景与上下文 */}
        <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
          <div className="mb-4 flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orbit-ink text-[11px] font-bold text-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink">1</span>
            <h2 className="text-sm font-bold">目标与约束</h2>
            <span className="text-[11.5px] text-(--text-muted)">{activeScene.hint}</span>
          </div>

          <div className="mb-4 flex flex-wrap gap-2">
            {SCENES.map((s) => {
              const Icon = s.icon
              const active = s.key === scene
              return (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setScene(s.key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                    active
                      ? 'border-orbit-ink bg-orbit-ink text-orbit-snow dark:border-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink'
                      : 'border-orbit-border text-(--text-secondary) hover:bg-orbit-surface2',
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {s.label}
                </button>
              )
            })}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="space-y-2 rounded-xl border border-orbit-border bg-orbit-surface2/40 p-4">
              <label className="block text-[11px] font-semibold text-(--text-muted)">场次 ID（可选）</label>
              <div className="flex gap-2">
                <input
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="输入场次 ID 读取真实目标与成交"
                  className="min-w-0 flex-1 rounded-lg border border-orbit-border bg-orbit-bg px-3 py-1.5 text-xs outline-none focus:border-orbit-accent-deep"
                />
                <button
                  type="button"
                  onClick={() => {
                    const sid = Number(sessionId)
                    void loadContext(scene, Number.isInteger(sid) && sid > 0 ? sid : undefined)
                  }}
                  className="rounded-lg border border-orbit-border px-3 py-1.5 text-xs font-semibold hover:bg-orbit-surface2"
                >
                  读取
                </button>
              </div>
              {scene === 'ads' && (
                <div className="pt-1">
                  <label className="block text-[11px] font-semibold text-(--text-muted)">预算上限（元）</label>
                  <input
                    value={budgetCap}
                    onChange={(e) => setBudgetCap(e.target.value.replace(/[^\d.]/g, ''))}
                    placeholder="用于投放成本门禁"
                    className="mt-1 w-full rounded-lg border border-orbit-border bg-orbit-bg px-3 py-1.5 text-xs outline-none focus:border-orbit-accent-deep"
                  />
                </div>
              )}
            </div>

            <div className="lg:col-span-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Metric label="场次目标 GMV" value={money(ctx?.targetGmv)} />
              <Metric label="实际支付 GMV" value={money(ctx?.actualGmv)} />
              <Metric label="目标缺口" value={gap == null ? '—' : money(gap)} tone={gap != null && gap > 0 ? 'danger' : undefined} />
              <Metric label="客单价" value={ctx?.aov == null ? '—' : money(ctx.aov)} />
              <Metric label="退款率" value={ctx?.refundRate == null ? '—' : `${(ctx.refundRate * 100).toFixed(2)}%`} />
              <Metric label="广告消耗 / ROAS" value={ctx?.adCost == null ? '—' : `${money(ctx.adCost)} / ${ctx.roas ?? '—'}`} />
            </div>
          </div>

          {(context?.context.evidence?.length || 0) > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {context!.context.evidence!.map((e) => (
                <span
                  key={e.metricCode}
                  className="rounded-md border border-orbit-border bg-orbit-surface2 px-2 py-1 font-mono text-[10.5px] text-(--text-muted)"
                >
                  {e.metricName || e.metricCode}: {e.value ?? '缺失'}
                  {e.unit ? ` ${e.unit}` : ''}
                </span>
              ))}
            </div>
          )}

          {generation && generation.missing.length > 0 && (
            <div className="mt-3 rounded-lg border border-orbit-warning/30 bg-orbit-warning/10 px-3 py-2 text-[11.5px] text-status-warning">
              缺失项：{generation.missing.join('、')}。相关数值将标记为「不可评估」，系统不会补假数。
            </div>
          )}

          {wbFields.length > 0 && (
            <div className="mt-4 rounded-xl border border-orbit-border p-4">
              <p className="mb-2 text-[11px] font-semibold text-(--text-muted)">
                回写目标（审批通过后幂等写入，缺失则跳过并留痕）
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {wbFields.map((f) => (
                  <input
                    key={f.key}
                    value={writeback[f.key] || ''}
                    onChange={(e) => setWriteback((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={`${f.label} · ${f.placeholder}`}
                    className="rounded-lg border border-orbit-border bg-orbit-bg px-3 py-1.5 text-xs outline-none focus:border-orbit-accent-deep"
                  />
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 flex items-center justify-between gap-3">
            <p className="text-[11px] text-(--text-subtle)">
              {loading ? '正在读取经营证据…' : '证据缺失时仍可生成方案，但数值与推荐分会标记为不可评估。'}
            </p>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-orbit-ink px-4 py-2 text-xs font-bold text-orbit-snow transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-orbit-snow dark:text-orbit-ink"
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              生成可比方案
            </button>
          </div>
        </section>

        {/* Step 2 / 方案沙盘 */}
        {generation && (
          <section className="space-y-4">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orbit-ink text-[11px] font-bold text-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink">2</span>
              <h2 className="text-sm font-bold">多方案比选沙盘</h2>
              <span className="text-[11.5px] text-(--text-muted)">
                数据门禁：{generation.gate}
                {generation.gateExempt ? '（该场景豁免经营成本门禁）' : ''}
              </span>
            </div>

            <div className="rounded-xl border border-orbit-border bg-orbit-surface p-4">
              <p className="text-[12.5px] leading-relaxed text-(--text-secondary)">{generation.problemStatement}</p>
            </div>

            <DecisionMatrix
              rows={matrixRows}
              selectedKey={selectedKey}
              recommendedKey={generation.recommendedOptionKey}
              onSelect={setSelectedKey}
            />

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {generation.options.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => setSelectedKey(o.key)}
                  className={cn(
                    'rounded-xl border p-4 text-left transition-colors',
                    selectedKey === o.key
                      ? 'border-orbit-success/50 bg-orbit-success/10'
                      : 'border-orbit-border bg-orbit-surface hover:bg-orbit-surface2/60',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-bold">{o.label}</span>
                    <span className="rounded border border-orbit-border px-1.5 py-0.5 text-[10px] font-bold text-(--text-muted)">
                      {o.riskLevel}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11.5px] text-(--text-muted)">
                    <span className="font-semibold text-status-success">优点：</span>
                    {o.pros}
                  </p>
                  <p className="text-[11.5px] text-(--text-muted)">
                    <span className="font-semibold text-status-danger">代价：</span>
                    {o.cons}
                  </p>
                  <p className="mt-1 font-mono text-[10.5px] text-(--text-subtle)">{o.expectedImpact.basis}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {/* Step 3 / 选定与提交 */}
        {generation && (
          <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
            <div className="mb-3 flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-orbit-ink text-[11px] font-bold text-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink">3</span>
              <h2 className="text-sm font-bold">选定理由与提交审批</h2>
            </div>

            {submitted ? (
              <div className="flex flex-col gap-3 rounded-xl border border-orbit-success/40 bg-orbit-success/10 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 text-status-ai" />
                  <div>
                    <p className="text-xs font-bold text-status-ai">决策案 {submitted.caseNo} 已提交审批</p>
                    <p className="text-[11.5px] text-(--text-muted)">
                      当前状态 {submitted.status}，审批通过后将按选定方案幂等回写排班 / 排品 / 提词卡。
                    </p>
                  </div>
                </div>
                <Link
                  to="/ai-ops/governance/cases"
                  className="inline-flex items-center gap-1 rounded-lg border border-orbit-border px-3 py-1.5 text-[11.5px] font-semibold hover:bg-orbit-surface2"
                >
                  前往审批
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            ) : (
              <>
                <p className="mb-2 text-[11.5px] text-(--text-muted)">
                  已选方案：
                  <span className="font-semibold text-(--text-primary)">
                    {generation.options.find((o) => o.key === selectedKey)?.label || '尚未选定'}
                  </span>
                </p>
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  rows={3}
                  placeholder="请填写选择理由（不少于 20 字），系统会将其写入决策案与审计日志"
                  className="w-full rounded-xl border border-orbit-border bg-orbit-bg px-3 py-2 text-xs leading-relaxed outline-none focus:border-orbit-accent-deep"
                />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <span className={cn('text-[11px]', reason.trim().length >= 20 ? 'text-status-success' : 'text-(--text-subtle)')}>
                    {reason.trim().length}/20 字起
                  </span>
                  <button
                    type="button"
                    onClick={handleSubmit}
                    disabled={busy || !selectedKey || reason.trim().length < 20}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orbit-ink px-4 py-2 text-xs font-bold text-orbit-snow transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-orbit-snow dark:text-orbit-ink"
                  >
                    {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ClipboardCheck className="h-3.5 w-3.5" />}
                    选定并提交审批
                  </button>
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  )
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'danger' }) {
  return (
    <div className="rounded-lg border border-orbit-border bg-orbit-surface2/40 px-3 py-2">
      <p className="text-[10px] uppercase tracking-wider text-(--text-subtle)">{label}</p>
      <p className={cn('metric-num mt-0.5 font-mono text-[15px] font-bold', tone === 'danger' ? 'text-status-danger' : 'text-(--text-primary)')}>
        {value}
      </p>
    </div>
  )
}

function normalizeWriteback(raw: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw)) {
    const val = v.trim()
    if (!val) continue
    if (['roomId', 'anchorId', 'sessionId', 'productOrder', 'price'].includes(k)) {
      const n = Number(val)
      if (Number.isFinite(n)) out[k] = n
      continue
    }
    out[k] = val
  }
  return out
}
