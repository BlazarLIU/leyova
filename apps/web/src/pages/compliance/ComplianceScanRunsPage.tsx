/**
 * ComplianceScanRunsPage — 巡检健康与游标监控（P1）
 */

import { useCallback, useEffect, useState } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Loader2, RefreshCw } from 'lucide-react'
import { api } from '@/services/api'
import { cn } from '@/utils/cn'
import { ProgressChart, ShareChart } from '@/components/charts'

interface ScanRunItem {
  id: number
  platformCode: string
  status: 'running' | 'success' | 'failed'
  fetchedCount: number
  newCount: number
  changedCount: number
  skippedCount: number
  cursor: string
  error: string
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
}

interface ScanRunsResponse {
  items: ScanRunItem[]
  health: { todayRuns: number; failedPlatforms: number; lastSuccessAt: string | null }
}

const PLATFORM_LABEL: Record<string, string> = {
  douyin: '抖音',
  kuaishou: '快手',
  wechat: '视频号',
}

const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '—')

export function ComplianceScanRunsPage() {
  const [data, setData] = useState<ScanRunsResponse | null>(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await api.get<ScanRunsResponse>('/compliance/scan-runs', { limit: 100 }).catch(() => null)
    setLoading(false)
    if (res) setData(res)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="flex-1 min-h-0 overflow-y-auto bg-orbit-bg p-6 text-(--text-primary) lg:p-8">
      <div className="mx-auto max-w-350 space-y-6">
        <div className="flex flex-col justify-between gap-4 border-b border-orbit-border pb-5 md:flex-row md:items-end">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-[4px] border border-orbit-accent-deep/40 bg-orbit-accent/35 px-2 py-0.5 text-[10.5px] font-bold tracking-[0.04em] text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
                <Activity className="h-3 w-3" />
                合规巡检 · 游标监控
              </span>
            </div>
            <h1 className="text-[26px] font-extrabold leading-none tracking-[-0.04em]">巡检健康</h1>
            <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-(--text-muted)">
              每次抓取只进暂存箱；这里监控各平台巡检是否成功、命中多少条、是否出现失败与积压。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-orbit-border bg-orbit-surface2 px-3.5 py-2 text-xs font-semibold text-(--text-secondary) transition-colors hover:border-orbit-primary/50 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            刷新
          </button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Stat label="今日巡检次数" value={String(data?.health.todayRuns ?? 0)} />
          <Stat
            label="近 24h 失败平台"
            value={String(data?.health.failedPlatforms ?? 0)}
            tone={(data?.health.failedPlatforms ?? 0) > 0 ? 'danger' : 'success'}
          />
          <Stat label="最近成功时间" value={time(data?.health.lastSuccessAt ?? null)} />
        </div>

        {data?.items?.length ? (
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
            <ProgressChart
              title="巡检成功率"
              subtitle="成功次数 / 总巡检次数"
              items={[
                {
                  label: '成功巡检',
                  value: data.items.filter((r) => r.status === 'success').length,
                  max: data.items.length,
                  display: `${data.items.filter((r) => r.status === 'success').length} / ${data.items.length} 次`,
                  tone: data.items.some((r) => r.status === 'failed') ? 'warning' : 'success',
                },
              ]}
              caliber={[{ label: '口径', value: '按巡检记录状态统计' }]}
            />
            <ShareChart
              title="巡检状态分布"
              variant="stacked"
              unit="次"
              data={[
                { name: '成功', value: data.items.filter((r) => r.status === 'success').length },
                { name: '失败', value: data.items.filter((r) => r.status === 'failed').length },
                { name: '进行中', value: data.items.filter((r) => r.status === 'running').length },
              ]}
              caliber={[{ label: '口径', value: '按巡检记录状态统计' }]}
            />
          </div>
        ) : null}

        <div className="overflow-hidden rounded-2xl border border-orbit-border bg-orbit-surface">
          <div className="grid grid-cols-[1.1fr_0.8fr_0.7fr_0.7fr_0.7fr_0.7fr_1.1fr] gap-3 border-b border-orbit-border px-4 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider text-(--text-subtle)">
            <span>平台</span>
            <span>状态</span>
            <span>抓取</span>
            <span>新增</span>
            <span>变更</span>
            <span>耗时</span>
            <span>开始时间</span>
          </div>
          {data?.items.length ? (
            data.items.map((run) => (
              <div
                key={run.id}
                className="grid grid-cols-[1.1fr_0.8fr_0.7fr_0.7fr_0.7fr_0.7fr_1.1fr] items-center gap-3 border-b border-(--border)/60 px-4 py-2.5 text-[11.5px] last:border-b-0"
              >
                <span className="font-semibold">{PLATFORM_LABEL[run.platformCode] || run.platformCode}</span>
                <StatusBadge status={run.status} />
                <span className="font-mono">{run.fetchedCount}</span>
                <span className="font-mono">{run.newCount}</span>
                <span className="font-mono">{run.changedCount}</span>
                <span className="font-mono">
                  {run.durationMs == null ? '—' : `${(run.durationMs / 1000).toFixed(1)}s`}
                </span>
                <span className="font-mono text-(--text-muted)">{time(run.startedAt)}</span>
                {run.error && (
                  <p className="col-span-7 -mt-1 rounded bg-status-danger/10 px-2 py-1 text-[10.5px] text-status-danger">
                    {run.error}
                  </p>
                )}
              </div>
            ))
          ) : (
            <div className="px-4 py-10 text-center text-xs text-(--text-muted)">
              {loading ? '加载中…' : '暂无巡检记录。下一次定时巡检或手动触发后会出现在这里。'}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'success' | 'danger' }) {
  return (
    <div className="rounded-xl border border-orbit-border bg-orbit-surface px-4 py-3">
      <p className="text-[10.5px] uppercase tracking-wider text-(--text-subtle)">{label}</p>
      <p
        className={cn(
          'metric-num mt-1 font-mono text-[17px] font-extrabold',
          tone === 'success' && 'text-status-success',
          tone === 'danger' && 'text-status-danger',
        )}
      >
        {value}
      </p>
    </div>
  )
}

function StatusBadge({ status }: { status: ScanRunItem['status'] }) {
  if (status === 'success') {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded border border-orbit-success/30 bg-orbit-success/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-status-success">
        <CheckCircle2 className="h-3 w-3" />
        成功
      </span>
    )
  }
  if (status === 'failed') {
    return (
      <span className="inline-flex w-fit items-center gap-1 rounded border border-status-danger/30 bg-status-danger/10 px-1.5 py-0.5 text-[10.5px] font-semibold text-status-danger">
        <AlertTriangle className="h-3 w-3" />
        失败
      </span>
    )
  }
  return (
    <span className="inline-flex w-fit items-center gap-1 rounded border border-orbit-border bg-orbit-surface2 px-1.5 py-0.5 text-[10.5px] font-semibold text-(--text-secondary)">
      <Loader2 className="h-3 w-3 animate-spin" />
      运行中
    </span>
  )
}
