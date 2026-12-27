import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import { Video, RefreshCw, AlertTriangle, TrendingUp } from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { TrendChart, FunnelChart } from '@/components/charts'
import { Button } from '@/components/ui/Button'
import { api } from '@/services/api'
import { shanghaiToday } from '@/utils/date'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

interface Video {
  videoName: string; sessionCount: number; impressions: number; entries: number; clickRate: number; lastPost: string | null
}
interface Trend { date: string; videoEntries: number; liveGmv: number }
interface Data {
  range: { from: string; to: string }
  summary: {
    videoCount: number; totalImpressions: number; totalEntries: number
    entryRate: number; liveGmv: number; gmvPerEntry: number
  }
  videos: Video[]
  trend: Trend[]
  note: string
}

/** 抖音专属：短视频引流 → 直播承接（三池结构） */
export function DouyinShortVideoFunnelPage() {
  const [data, setData] = useState<Data | null>(null)
  const [days, setDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    try {
      const to = shanghaiToday(0)
      const from = shanghaiToday(-days)
      setData(await api.get<Data>(`/insights/douyin/short-video-funnel?from=${from}&to=${to}`))
    } catch (e: any) {
      setErr(e?.message || '加载失败')
    } finally { setLoading(false) }
  }, [days])

  useEffect(() => { load() }, [load])

  if (loading) return <Spinner />

  return (
    <div className="p-6 space-y-4 max-w-400 mx-auto">
      <motion.div {...fadeIn} className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-(--text-primary) flex items-center gap-2">
            <Video className="w-6 h-6 text-orbit-primary" /> 抖音 · 短视频引流 → 直播承接
          </h1>
          <p className="text-(--text-muted) text-xs mt-1">
            抖音三池结构：短视频负责蓄水，直播负责收割。本页回答「短视频到底带来了多少直播观众、又换回多少 GMV」
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select value={days} onChange={e => setDays(Number(e.target.value))}
            className="text-xs bg-orbit-bg border border-orbit-border rounded px-2 py-1.5 text-(--text-secondary)">
            <option value={7}>近 7 天</option><option value={30}>近 30 天</option><option value={90}>近 90 天</option>
          </select>
          <Button variant="secondary" onClick={load}><RefreshCw className="w-4 h-4" /></Button>
        </div>
      </motion.div>

      {err && <ErrBar text={err} />}

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <Stat label="引流短视频数" value={data?.summary.videoCount ?? 0} />
        <Stat label="曝光人次" value={fmt(data?.summary.totalImpressions)} />
        <Stat label="进直播人数" value={fmt(data?.summary.totalEntries)} />
        <Stat label="进房率" value={`${data?.summary.entryRate ?? 0}%`} />
        <Stat label="每进房贡献 GMV" value={`¥${data?.summary.gmvPerEntry ?? 0}`} highlight />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <TrendChart
          title="引流 → 承接趋势"
          subtitle="短视频引流进房与直播 GMV 的日度变化"
          data={data?.trend || []}
          xKey="date"
          series={[
            { key: 'videoEntries', label: '短视频引流进房' },
            { key: 'liveGmv', label: '直播 GMV', variant: 'line' },
          ]}
          height={260}
          caliber={[{ label: '口径', value: '按日汇总 · 引流进房与直播成交' }]}
          timeWindow={data?.range ? `${data.range.from} ~ ${data.range.to}` : undefined}
          actions={<Badge variant="info">直播 GMV ¥{fmt(data?.summary.liveGmv)}</Badge>}
        />
        <FunnelChart
          title="短视频引流漏斗"
          subtitle="曝光 → 进直播"
          levels={[
            { name: '曝光人次', count: data?.summary.totalImpressions ?? 0 },
            { name: '进直播人数', count: data?.summary.totalEntries ?? 0, conversionRate: data?.summary.entryRate ?? null },
          ]}
          timeWindow={data?.range ? `${data.range.from} ~ ${data.range.to}` : undefined}
          caliber={[{ label: '口径', value: '曝光人次 → 进直播人数' }]}
          gateBlocked={(data?.summary.totalImpressions ?? 0) <= 0}
          gateMessage="所选区间暂无短视频曝光链路数据，漏斗不做补零估算。"
        />
      </div>

      <Card>
        <CardHeader>
          <span className="text-sm font-semibold text-(--text-secondary) flex items-center gap-1.5"><TrendingUp className="w-4 h-4" /> 引流 → 承接明细</span>
        </CardHeader>
        <CardBody className="p-0">
          <div className="overflow-x-auto max-h-85">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-orbit-surface border-b border-orbit-border">
                <tr className="text-(--text-muted)">
                  <th className="text-left px-4 py-2">日期</th>
                  <th className="text-right px-3 py-2">短视频引流进房</th>
                  <th className="text-right px-4 py-2">直播 GMV</th>
                </tr>
              </thead>
              <tbody>
                {(data?.trend || []).map(t => (
                  <tr key={t.date} className="border-b border-orbit-border/40">
                    <td className="px-4 py-1.5 text-(--text-secondary)">{t.date}</td>
                    <td className="px-3 py-1.5 text-right text-(--text-secondary)">{fmt(t.videoEntries)}</td>
                    <td className="px-4 py-1.5 text-right text-(--text-secondary)">¥{fmt(t.liveGmv)}</td>
                  </tr>
                ))}
                {(data?.trend || []).length === 0 && <Empty colSpan={3} />}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader><span className="text-sm font-semibold text-(--text-secondary)">短视频引流明细（Top 50）</span></CardHeader>
        <CardBody className="p-0">
          <div className="overflow-x-auto max-h-105">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-orbit-surface border-b border-orbit-border">
                <tr className="text-(--text-muted)">
                  <th className="text-left px-4 py-2">视频</th>
                  <th className="text-right px-3 py-2">关联场次</th>
                  <th className="text-right px-3 py-2">曝光</th>
                  <th className="text-right px-3 py-2">进房</th>
                  <th className="text-right px-4 py-2">点击率</th>
                </tr>
              </thead>
              <tbody>
                {(data?.videos || []).map((v, i) => (
                  <tr key={`${v.videoName}-${i}`} className="border-b border-orbit-border/40">
                    <td className="px-4 py-1.5 text-(--text-secondary) truncate max-w-80">{v.videoName || '(未命名)'}</td>
                    <td className="px-3 py-1.5 text-right text-(--text-muted)">{v.sessionCount}</td>
                    <td className="px-3 py-1.5 text-right text-(--text-secondary)">{fmt(v.impressions)}</td>
                    <td className="px-3 py-1.5 text-right text-(--text-secondary)">{fmt(v.entries)}</td>
                    <td className="px-4 py-1.5 text-right text-(--text-secondary)">{v.clickRate}%</td>
                  </tr>
                ))}
                {(data?.videos || []).length === 0 && <Empty colSpan={5} />}
              </tbody>
            </table>
          </div>
        </CardBody>
      </Card>

      <p className="text-[11px] text-(--text-muted)">{data?.note}</p>
    </div>
  )
}

const fmt = (n: number | null | undefined) => (n == null ? '—' : Number(n).toLocaleString('zh-CN'))

function Stat({ label, value, highlight }: { label: string; value: React.ReactNode; highlight?: boolean }) {
  return (
    <Card><CardBody>
      <div className="text-[11px] text-(--text-muted)">{label}</div>
      <div className={`text-lg font-semibold mt-0.5 tabular-nums ${highlight ? 'text-orbit-primary' : 'text-(--text-primary)'}`}>{value}</div>
    </CardBody></Card>
  )
}
function Spinner() {
  return <div className="flex-1 flex items-center justify-center p-8"><div className="w-5 h-5 border-2 border-orbit-primary border-t-transparent rounded-full animate-spin" /></div>
}
function ErrBar({ text }: { text: string }) {
  return <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/10 px-3 py-2 text-xs text-status-danger flex items-center gap-2"><AlertTriangle className="w-4 h-4" />{text}</div>
}
function Empty({ colSpan }: { colSpan: number }) {
  return <tr><td colSpan={colSpan} className="px-4 py-6 text-center text-(--text-muted)">暂无数据</td></tr>
}

export default DouyinShortVideoFunnelPage
