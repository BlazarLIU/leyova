import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import { type ColumnDef } from '@tanstack/react-table'
import { DollarSign, Percent, TrendingUp, BarChart3, Package, ClipboardList, FileText, Calendar } from 'lucide-react'
import { StatCard } from '@/components/ui/StatCard'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { DataTable } from '@/components/ui/DataTable'
import { PerformanceLeaderboard } from '@/components/overview/PerformanceLeaderboard'
import { TrendChart, FunnelChart, ComparisonBars, type FunnelLevel } from '@/components/charts'
import { api } from '@/services/api'
import { useCopilotPageContext } from '@/contexts/CopilotContext'
import type { StatCardData } from '@/types'
import { shanghaiToday } from '@/utils/date'

const defaultStats = (): StatCardData[] => [
  { id: 'gmv', label: '总GMV', value: '—', change: null, icon: DollarSign, color: 'primary', sparkData: [] },
  { id: 'refund-rate', label: '退款率', value: '—', change: null, icon: Percent, color: 'warning', sparkData: [] },
  { id: 'roi', label: 'ROI', value: '—', change: null, icon: TrendingUp, color: 'success', sparkData: [] },
  { id: 'ad-roi', label: '广告ROI', value: '—', change: null, icon: BarChart3, color: 'accent', sparkData: [] },
]

const fadeIn = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.4 },
}



interface TrendItem {
  day: string
  value: number
}

interface TrafficSource {
  name: string
  value: number
  color: string
}

interface TopProduct {
  rank: number
  name: string
  sales: number
  gmv: string
  ctr: number
  refundRate: string
}

const trafficColors = [
  'bg-orbit-primary',
  'bg-orbit-success',
  'bg-orbit-success',
  'bg-orbit-warning',
]

export function CockpitPage() {
  const [cockpitStats, setCockpitStats] = useState<StatCardData[]>(defaultStats())
  const [gmvTrendData, setGmvTrendData] = useState<TrendItem[]>([])
  const [trafficSources, setTrafficSources] = useState<TrafficSource[]>([])
  const [funnelLevels, setFunnelLevels] = useState<FunnelLevel[]>([])
  const [topProducts, setTopProducts] = useState<TopProduct[]>([])
  const [selectedDate, setSelectedDate] = useState(shanghaiToday(0))
  const [patrolContent, setPatrolContent] = useState<string | null>(null)
  const [patrolGeneratedAt, setPatrolGeneratedAt] = useState<string | null>(null)
  const [dailyReportContent, setDailyReportContent] = useState<string | null>(null)
  const [dailyReportGeneratedAt, setDailyReportGeneratedAt] = useState<string | null>(null)

  useCopilotPageContext({
    domain: 'overview',
    label: '全盘经营驾驶舱',
    date: selectedDate,
    contextLabel: `${selectedDate} 全盘大盘`,
    summary: `GMV ${cockpitStats[0]?.value || '—'} · 退款率 ${cockpitStats[1]?.value || '—'} · ROI ${cockpitStats[2]?.value || '—'} · Top商品 ${topProducts.length} 条`,
    quickPrompts: ['总结今天各直播间 GMV 与 ROI 表现', '哪些商品退款率或 ROI 出现异常？'],
  })

  useEffect(() => {
    api.get<Record<string, any>>('/api/v1/overview/cockpit')
      .then(data => {
        if (!data) return

        // Update stat cards from summary
        if (data.summary) {
          const s = data.summary
          setCockpitStats(prev => prev.map(c => {
            switch (c.id) {
              case 'gmv':
                return { ...c, value: s.total_gmv ? `¥${(s.total_gmv / 10000).toFixed(1)}万` : '—' }
              case 'refund-rate':
                return { ...c, value: s.refund_rate != null ? `${s.refund_rate}%` : '—' }
              case 'roi':
                return { ...c, value: s.roi ? s.roi.toFixed(2) : '—' }
              case 'ad-roi':
                return { ...c, value: s.ad_roi != null ? s.ad_roi.toFixed(2) : '—' }
              default:
                return c
            }
          }))
        }

        // Update GMV trend
        if (Array.isArray(data.gmv_trend) && data.gmv_trend.length > 0) {
          setGmvTrendData(data.gmv_trend.map((t: any) => ({
            day: t.date,
            value: Math.round(t.gmv / 10000),
          })))
        }

        // Update traffic sources
        if (Array.isArray(data.traffic_sources) && data.traffic_sources.length > 0) {
          setTrafficSources(data.traffic_sources.map((t: any, i: number) => ({
            name: t.source,
            value: t.value,
            color: trafficColors[i % trafficColors.length],
          })))
        }

        // Update conversion funnel
        if (Array.isArray(data.funnel)) {
          setFunnelLevels(data.funnel)
        }

        // Update top products
        if (Array.isArray(data.top_products) && data.top_products.length > 0) {
          setTopProducts(data.top_products.map((p: any) => ({
            rank: p.rank,
            name: p.name,
            sales: p.sales,
            gmv: `¥${(Number(p.gmv || 0) / 10000).toFixed(1)}万`,
            ctr: p.ctr ?? 0,
            refundRate: p.refundRate ?? `${((p.refund_rate ?? 0)).toFixed(1)}%`,
          })))
        }
      })
      .catch((err) => { console.error('[驾驶舱] 加载失败', err) })
  }, [])

  // ── 按日期获取巡检摘要 & 经营日报 ──
  useEffect(() => {
    api.get<{ content: string | null; generatedAt: string | null }>('/api/v1/overview/patrol-summary', { date: selectedDate })
      .then(data => {
        setPatrolContent(data?.content ?? null)
        setPatrolGeneratedAt(data?.generatedAt ?? null)
      })
      .catch(() => {
        setPatrolContent(null)
        setPatrolGeneratedAt(null)
      })

    api.get<{ content: string | null; generatedAt: string | null }>('/api/v1/overview/daily-report', { date: selectedDate })
      .then(data => {
        setDailyReportContent(data?.content ?? null)
        setDailyReportGeneratedAt(data?.generatedAt ?? null)
      })
      .catch(() => {
        setDailyReportContent(null)
        setDailyReportGeneratedAt(null)
      })
  }, [selectedDate])

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-[1600px]">
      {/* Page header */}
      <motion.div {...fadeIn}>
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold text-[var(--text-primary)]">
                经营驾驶舱
              </h1>
            </div>
            <p className="text-[var(--text-muted)] text-xs mt-1">
              全平台全渠道店铺核心经营数据、真实净利与流量转化总览
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-[var(--text-muted)]" />
            <input
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-1.5 text-sm text-[var(--text-secondary)] outline-none focus:border-orbit-primary/50 transition-colors"
            />
          </div>
        </div>
      </motion.div>

      {/* StatCards */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.1 }}
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        {cockpitStats.map((stat, i) => (
          <StatCard key={stat.id} data={stat} index={i} />
        ))}
      </motion.div>

      {/* Chart cards (Bento 可视化层：趋势 + 转化漏斗 + 流量结构 + 货盘贡献) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <TrendChart
          title="近 7 日 GMV 趋势"
          subtitle="已完成直播场次日成交额走势"
          data={gmvTrendData}
          xKey="day"
          series={[{ key: 'value', label: '成交 GMV', variant: 'area' }]}
          unit="万"
          height={220}
          caliber={[{ label: '口径', value: '已完成场次支付口径 GMV（万元）' }]}
          emptyMessage="近 7 日暂无已完成场次数据"
        />

        <ComparisonBars
          title="流量渠道结构对比"
          subtitle="各渠道曝光/观看占比分布"
          data={trafficSources}
          categoryKey="name"
          layout="vertical"
          series={[{ key: 'value', label: '流量占比', fillOpacity: 0.9 }]}
          unit="%"
          height={220}
          caliber={[{ label: '口径', value: '近 30 日已完成场次渠道观看占比' }]}
          emptyMessage="暂无渠道流量明细"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <FunnelChart
          title="全渠道直播转化漏斗"
          subtitle="曝光 → 观看 → 商品曝光 → 商品点击 → 成交"
          levels={funnelLevels}
          caliber={[{ label: '口径', value: '近 30 日已完成场次汇总，缺失环节不补零' }]}
          gateMessage="当前暂无完整的曝光/观看/点击链路数据，漏斗不做补零估算。"
        />

        <ComparisonBars
          title="货盘 GMV 贡献 Top 10"
          subtitle="近 30 日核心商品支付贡献分布"
          data={topProducts.slice(0, 10).map((p) => ({
            name: p.name.length > 12 ? `${p.name.slice(0, 12)}…` : p.name,
            gmvWan: Number(p.gmv.replace(/[¥万,]/g, '')) || 0,
            sales: p.sales,
          }))}
          categoryKey="name"
          layout="vertical"
          categoryWidth={112}
          series={[{ key: 'gmvWan', label: '商品 GMV' }]}
          unit="万"
          height={260}
          caliber={[{ label: '口径', value: '近 30 日已完成场次商品支付成交额（万元）' }]}
          emptyMessage="暂无商品成交排行数据"
        />
      </div>

      {/* Top Products Table (Kiranism DataTable) */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.45 }}
      >
        <DataTable
          data={topProducts}
          searchPlaceholder="筛选热销商品..."
          defaultPageSize={10}
          compact
          toolbarLeft={
            <div className="mr-2">
              <h3 className="text-sm font-bold text-[var(--text-primary)]">热销商品 Top10</h3>
              <p className="text-[11px] text-[var(--text-muted)]">支持排序、检索与列显示控制</p>
            </div>
          }
          emptyTitle="暂无热销商品数据"
          emptyDescription="完成场次数据同步后将在此展示商品贡献明细"
          columns={
            [
              {
                accessorKey: 'rank',
                header: '排名',
                cell: ({ row }) => {
                  const i = row.original.rank - 1
                  return (
                    <span
                      className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                        i === 0
                          ? 'bg-orbit-warning/20 text-status-warning'
                          : i === 1
                            ? 'bg-[var(--border2)] text-[var(--text-secondary)]'
                            : i === 2
                              ? 'bg-orbit-warning/20 text-status-warning'
                              : 'bg-orbit-surface3 text-[var(--text-muted)]'
                      }`}
                    >
                      {row.original.rank}
                    </span>
                  )
                },
              },
              {
                accessorKey: 'name',
                header: '商品名称',
                cell: ({ row }) => (
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 text-[var(--text-muted)]" />
                    <span className="font-medium text-[var(--text-primary)]">{row.original.name}</span>
                  </div>
                ),
              },
              {
                accessorKey: 'sales',
                header: '销量',
                meta: { align: 'right' },
                cell: ({ row }) => <span className="tabular-nums">{row.original.sales.toLocaleString()}</span>,
              },
              {
                accessorKey: 'gmv',
                header: 'GMV',
                meta: { align: 'right' },
                cell: ({ row }) => (
                  <span className="font-semibold text-status-success tabular-nums">{row.original.gmv}</span>
                ),
              },
              {
                accessorKey: 'ctr',
                header: '点击率CTR',
                meta: { align: 'right' },
                cell: ({ row }) => <span className="tabular-nums">{row.original.ctr.toFixed(2)}</span>,
              },
              {
                accessorKey: 'refundRate',
                header: '退款率',
                meta: { align: 'right' },
                cell: ({ row }) => <span className="tabular-nums">{row.original.refundRate}</span>,
              },
            ] satisfies ColumnDef<TopProduct>[]
          }
        />
      </motion.div>

      {/* 竞品对标：业绩排行榜 (主播GMV / 项目 双维度) */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.45 }}
      >
        <PerformanceLeaderboard />
      </motion.div>

      {/* ── 巡检摘要 & 经营日报 ── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Patrol Summary */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.55 }}
        >
          <Card>
            <CardHeader
              title={
                <div className="flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-orbit-primary-light" />
                  <span>巡检摘要</span>
                </div>
              }
              subtitle={patrolGeneratedAt ? `生成于 ${new Date(patrolGeneratedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : `${selectedDate} 暂无数据`}
            />
            <CardBody>
              {patrolContent ? (
                <pre className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap font-sans">
                  {patrolContent}
                </pre>
              ) : (
                <div className="flex items-center justify-center py-12 text-[var(--text-muted)]">
                  <div className="text-center">
                    <ClipboardList className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p className="text-sm">{selectedDate === shanghaiToday(0) ? '今日巡检摘要尚未生成（每小时自动巡检）' : '该日期暂无巡检摘要'}</p>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        </motion.div>

        {/* Daily Report */}
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.65 }}
        >
          <Card>
            <CardHeader
              title={
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-status-success" />
                  <span>leyova 直播电商经营日报</span>
                </div>
              }
              subtitle={dailyReportGeneratedAt ? `生成于 ${new Date(dailyReportGeneratedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}` : `${selectedDate} 暂无数据`}
            />
            <CardBody>
              {dailyReportContent ? (
                <pre className="text-sm text-[var(--text-secondary)] leading-relaxed whitespace-pre-wrap font-sans">
                  {dailyReportContent}
                </pre>
              ) : (
                <div className="flex items-center justify-center py-12 text-[var(--text-muted)]">
                  <div className="text-center">
                    <FileText className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p className="text-sm">{selectedDate === shanghaiToday(0) ? '今日经营日报尚未生成（每日 01:15 自动生成）' : '该日期暂无经营日报'}</p>
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        </motion.div>
      </div>
    </div>
  )
}