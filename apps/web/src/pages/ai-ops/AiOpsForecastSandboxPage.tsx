/**
 * AiOpsForecastSandboxPage — 预测沙盘（Wave 3）
 *
 * 基于近 N 天已完结场次的真实基线，做确定性情景模拟：
 * 预算 / 转化 / 客单 / 加播场次 → 预计 GMV、投流后净贡献、ROAS 与 80% 区间。
 * 结果始终标记为预测，样本不足时直接 NOT_EVALUABLE，不输出数字。
 */

import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Loader2, Play, TrendingUp } from 'lucide-react'
import { TrendChart, ComparisonBars } from '@/components/charts'
import {
  fetchForecastBaseline,
  runForecastSandbox,
  type ForecastBaselineItem,
  type ForecastPresetItem,
  type ForecastResultItem,
  type ForecastScenarioItem,
} from '@/services/ai-ops-data'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'

const DEFAULT_SCENARIO: ForecastScenarioItem = {
  budgetDeltaPct: 20,
  conversionDeltaPct: 5,
  aovDeltaPct: 2,
  extraSessions: 1,
  elasticity: 0.5,
  horizonDays: 7,
}

const money = (v: number | null | undefined) =>
  v == null ? '不可评估' : `¥${Number(v).toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`

const pct = (v: number) => `${v > 0 ? '+' : ''}${v}%`

export function AiOpsForecastSandboxPage() {
  const [baseline, setBaseline] = useState<ForecastBaselineItem | null>(null)
  const [scenario, setScenario] = useState<ForecastScenarioItem>(DEFAULT_SCENARIO)
  const [result, setResult] = useState<ForecastResultItem | null>(null)
  const [presets, setPresets] = useState<ForecastPresetItem[]>([])
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [days, setDays] = useState(28)

  const run = useCallback(
    async (nextScenario: ForecastScenarioItem, windowDays: number) => {
      setRunning(true)
      const res = await runForecastSandbox({ ...nextScenario, days: windowDays })
      setRunning(false)
      if (!res) {
        toast.error('沙盘计算失败，请稍后重试')
        return
      }
      setBaseline(res.baseline)
      setResult(res.result)
      setPresets(res.presets || [])
    },
    [],
  )

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    fetchForecastBaseline(days).then((res) => {
      if (cancelled) return
      setLoading(false)
      if (!res) {
        toast.error('加载预测基线失败')
        return
      }
      setBaseline(res.baseline)
      const initial = { ...res.defaultScenario, ...DEFAULT_SCENARIO, horizonDays: DEFAULT_SCENARIO.horizonDays }
      setScenario(initial)
      void run(initial, days)
    })
    return () => {
      cancelled = true
    }
  }, [days, run])

  const applyPreset = (preset: ForecastPresetItem) => {
    const next = { ...preset.scenario, horizonDays: scenario.horizonDays }
    setScenario(next)
    void run(next, days)
  }

  if (loading || !baseline) {
    return (
      <div className="flex min-h-screen flex-1 items-center justify-center bg-orbit-bg p-12">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-orbit-primary border-t-transparent" />
          <p className="text-[12.5px] font-medium text-(--text-muted)">正在加载近 {days} 天经营基线…</p>
        </div>
      </div>
    )
  }

  const gmvSeries = baseline.history.map((h) => ({ date: h.date, gmv: h.gmv }))

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-orbit-bg p-6 text-(--text-primary) lg:p-8">
      <div className="mx-auto max-w-350 space-y-6">
        <div className="flex flex-col justify-between gap-4 border-b border-orbit-border pb-5 md:flex-row md:items-end">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-orbit-accent-deep/40 bg-orbit-accent/35 px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em] text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
                <TrendingUp className="h-3 w-3" />
                预测沙盘 · 情景模拟
              </span>
              <span className="font-mono text-[11px] text-(--text-subtle)">
                基线 {baseline.activeDays}/{baseline.windowDays} 天 · {baseline.sessionCount} 场
              </span>
            </div>
            <h1 className="text-[26px] font-extrabold leading-none tracking-[-0.04em]">先算清楚，再决定加不加码</h1>
            <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-(--text-muted)">
              所有结果来自已完结场次的真实基线，弹性系数是显式假设；区间为 80% 置信带，数字仅供决策参考，不构成事实。
            </p>
          </div>
          <div className="flex items-center gap-2">
            {[14, 28, 56].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={cn(
                  'rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                  days === d
                    ? 'border-orbit-ink bg-orbit-ink text-orbit-snow dark:border-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink'
                    : 'border-orbit-border text-(--text-secondary) hover:bg-orbit-surface2',
                )}
              >
                近 {d} 天
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[360px_1fr]">
          {/* 情景参数 */}
          <section className="space-y-4 rounded-2xl border border-orbit-border bg-orbit-surface p-5">
            <h2 className="text-sm font-bold">情景参数</h2>
            <Slider label="投流预算" value={scenario.budgetDeltaPct} min={-50} max={100} step={5} suffix="%" onChange={(v) => setScenario((s) => ({ ...s, budgetDeltaPct: v }))} />
            <Slider label="转化率" value={scenario.conversionDeltaPct} min={-20} max={30} step={1} suffix="%" onChange={(v) => setScenario((s) => ({ ...s, conversionDeltaPct: v }))} />
            <Slider label="客单价" value={scenario.aovDeltaPct} min={-20} max={20} step={1} suffix="%" onChange={(v) => setScenario((s) => ({ ...s, aovDeltaPct: v }))} />
            <Slider label="加播场次" value={scenario.extraSessions} min={0} max={5} step={1} suffix=" 场" onChange={(v) => setScenario((s) => ({ ...s, extraSessions: v }))} />
            <Slider label="预算流量弹性" value={scenario.elasticity} min={0} max={1} step={0.1} suffix="" onChange={(v) => setScenario((s) => ({ ...s, elasticity: v }))} />
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-(--text-muted)">预测窗口</label>
              <div className="flex gap-2">
                {[7, 14, 30].map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setScenario((s) => ({ ...s, horizonDays: h }))}
                    className={cn(
                      'flex-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold',
                      scenario.horizonDays === h
                        ? 'border-orbit-accent-deep bg-orbit-accent/20 text-orbit-ink dark:text-orbit-accent'
                        : 'border-orbit-border text-(--text-secondary)',
                    )}
                  >
                    {h} 天
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void run(scenario, days)}
              disabled={running}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-orbit-ink px-4 py-2 text-xs font-bold text-orbit-snow transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-orbit-snow dark:text-orbit-ink"
            >
              {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              重新测算
            </button>
            <p className="text-[10.5px] leading-relaxed text-(--text-subtle)">
              弹性假设：{scenario.elasticity}，即预算每 +10% 带来约 +{Math.round(scenario.elasticity * 10)}% 流量。
            </p>
          </section>

          {/* 结果 */}
          <section className="space-y-4">
            {result?.gate === 'NOT_EVALUABLE' && (
              <div className="flex items-start gap-2 rounded-xl border border-orbit-warning/40 bg-orbit-warning/10 px-4 py-3">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-status-warning" />
                <div>
                  <p className="text-xs font-bold text-status-warning">样本不足，沙盘不出数</p>
                  <p className="text-[11.5px] text-(--text-muted)">{result.reasons.join('；')}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Kpi label={`预计 ${scenario.horizonDays} 天 GMV`} value={money(result?.projectedGmv)} accent />
              <Kpi label="投流后净贡献" value={money(result?.projectedNetContribution)} tone={(result?.projectedNetContribution ?? 0) >= 0 ? 'success' : 'danger'} />
              <Kpi label="预计投流消耗" value={money(result?.projectedAdSpend)} />
              <Kpi label="预计 ROAS" value={result?.projectedRoas == null ? '不可评估' : `${result.projectedRoas}x`} />
            </div>

            {result?.interval && (
              <div className="rounded-xl border border-orbit-border bg-orbit-surface px-4 py-3">
                <p className="text-[11px] font-semibold text-(--text-muted)">
                  80% 预测区间（GMV）
                </p>
                <p className="mt-1 font-mono text-[15px] font-bold">
                  {money(result.interval.lower)} ~ {money(result.interval.upper)}
                </p>
              </div>
            )}

            <TrendChart
              data={gmvSeries}
              xKey="date"
              series={[{ key: 'gmv', label: '日 GMV', variant: 'area' }]}
              title="基线：近 N 天日 GMV"
              subtitle="用于估计波动率与预测区间，不含模拟结果"
              timeWindow={`${baseline.history[0]?.date || ''} ~ ${baseline.history[baseline.history.length - 1]?.date || ''}`}
              state={gmvSeries.length === 0 ? 'empty' : 'ready'}
              caliber={[{ label: '口径', value: '仅已完结场次 · 支付 GMV' }]}
              height={220}
              unit="元"
            />
          </section>
        </div>

        {/* 预设方案对比 */}
        {presets.length > 0 && (
          <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold">预设方案对比</h2>
              <span className="text-[11px] text-(--text-subtle)">同基线、同预测窗口下的三个常见力度</span>
            </div>
            <div className="mb-4">
              <ComparisonBars
                title="预设方案 GMV / 净贡献对比"
                subtitle="同基线、同预测窗口下的三种力度"
                data={presets.map((p) => ({
                  name: p.label,
                  projectedGmv: p.result.projectedGmv ?? 0,
                  projectedNetContribution: p.result.projectedNetContribution ?? 0,
                }))}
                categoryKey="name"
                series={[
                  { key: 'projectedGmv', label: '预计 GMV' },
                  { key: 'projectedNetContribution', label: '净贡献' },
                ]}
                unit="元"
                height={220}
                caliber={[{ label: '口径', value: '预测值，仅供决策参考' }]}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {presets.map((preset) => {
                const r = preset.result
                return (
                  <button
                    key={preset.key}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="rounded-xl border border-orbit-border p-4 text-left transition-colors hover:bg-orbit-surface2/60"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-bold">{preset.label}</span>
                      <span className="font-mono text-[10.5px] text-(--text-subtle)">
                        预算 {pct(preset.scenario.budgetDeltaPct)}
                      </span>
                    </div>
                    <dl className="mt-2 space-y-1 text-[11.5px]">
                      <Row label="预计 GMV" value={money(r.projectedGmv)} />
                      <Row label="净贡献" value={money(r.projectedNetContribution)} />
                      <Row label="ROAS" value={r.projectedRoas == null ? '不可评估' : `${r.projectedRoas}x`} />
                    </dl>
                    <p className="mt-2 text-[10.5px] text-(--text-subtle)">点击套用该情景</p>
                  </button>
                )
              })}
            </div>
          </section>
        )}

        {/* 假设与口径 */}
        {result && (
          <section className="rounded-2xl border border-orbit-border bg-orbit-surface p-5">
            <h2 className="mb-3 text-sm font-bold">假设与口径</h2>
            <ul className="grid grid-cols-1 gap-2 text-[11.5px] text-(--text-muted) md:grid-cols-2">
              {result.assumptions.map((a) => (
                <li key={a.key} className="flex items-start justify-between gap-3 rounded-lg bg-orbit-surface2/50 px-3 py-2">
                  <span className="font-semibold text-(--text-secondary)">{a.label}</span>
                  <span className="text-right">{a.value}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  )
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  suffix: string
  onChange: (value: number) => void
}) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[11px]">
        <label className="font-semibold text-(--text-muted)">{label}</label>
        <span className="font-mono font-bold text-(--text-primary)">
          {typeof value === 'number' ? value : '—'}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-orbit-primary"
      />
    </div>
  )
}

function Kpi({ label, value, accent, tone }: { label: string; value: string; accent?: boolean; tone?: 'success' | 'danger' }) {
  return (
    <div className="rounded-xl border border-orbit-border bg-orbit-surface px-4 py-3">
      <p className="text-[10.5px] uppercase tracking-wider text-(--text-subtle)">{label}</p>
      <p
        className={cn(
          'metric-num mt-1 font-mono text-[17px] font-extrabold',
          accent && 'text-orbit-primary',
          tone === 'success' && 'text-status-success',
          tone === 'danger' && 'text-status-danger',
        )}
      >
        {value}
      </p>
    </div>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <dt className="text-(--text-muted)">{label}</dt>
      <dd className="font-mono font-semibold">{value}</dd>
    </div>
  )
}
