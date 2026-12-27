import { useState, useEffect } from 'react'
import { motion } from 'framer-motion'
import {
  DollarSign, ShoppingCart, Radio, Users,
  LayoutDashboard, Activity, ClipboardPlus,
  Sparkles, CheckCircle2, AlertTriangle, RefreshCw, Clock,
  ArrowUpRight, ArrowRight, Inbox,
  type LucideIcon,
} from 'lucide-react'
import { StatCard } from '@/components/ui/StatCard'
import { AnimatedNumber } from '@/components/ui/AnimatedNumber'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { RadarChart } from '@/components/charts'
import { api } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { useCopilot, useCopilotPageContext } from '@/contexts/CopilotContext'
import type { StatCardData } from '@/types'

const defaultStats = (): StatCardData[] => [
  { id: 'today-gmv', label: '今日 GMV', value: '—', change: 0, changeLabel: '较昨日', icon: DollarSign, color: 'primary', sparkData: [] },
  { id: 'today-orders', label: '今日订单', value: '—', change: 0, changeLabel: '较昨日', icon: ShoppingCart, color: 'accent', sparkData: [] },
  { id: 'live-rooms', label: '直播中', value: '—', change: 0, changeLabel: '较昨日', icon: Radio, color: 'success', sparkData: [] },
  { id: 'online-users', label: '在线用户', value: '—', change: 0, changeLabel: '较昨日', icon: Users, color: 'warning', sparkData: [] },
]

const fadeIn = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.4, ease: [0.22, 1, 0.36, 1] as const },
}

const quickEntries = [
  { label: '经营驾驶舱', code: '01', icon: LayoutDashboard, href: '/overview/cockpit' },
  { label: '实时监控', code: '02', icon: Activity, href: '/overview/live-monitor' },
  { label: '直播登记', code: '03', icon: ClipboardPlus, href: '/live/registration' },
  { label: 'AI 助手', code: '04', icon: Sparkles, href: '/ai/chat', ai: true },
]

const activityTypeIcons: Record<string, LucideIcon> = {
  livestream_start: CheckCircle2,
  order_placed: RefreshCw,
  gmv_milestone: CheckCircle2,
  ad_launched: Clock,
  viewer_peak: AlertTriangle,
  default: CheckCircle2,
}

const activityTypeMap: Record<string, 'success' | 'info' | 'warning'> = {
  livestream_start: 'info',
  order_placed: 'success',
  gmv_milestone: 'success',
  ad_launched: 'info',
  viewer_peak: 'warning',
  default: 'info',
}

/**
 * 经营五维「相对常态」雷达：每个维度用当日真实值 ÷ 近 30 日均值 × 100。
 * 只用 /overview/analytics 已返回的真实字段，不引入任何人工评分。
 */
type GoalBlock = {
  targetDate: string | null
  gmvTarget: number | null
  ordersTarget: number | null
}
type OverviewTargets = {
  date: string
  targetSet: boolean
  today: (GoalBlock & {
    actualGmv: number | null
    actualOrders: number | null
    gmvProgressPct: number | null
    ordersProgressPct: number | null
  }) | null
  latest: GoalBlock | null
}

export function buildConsistencyRadar(rows: Array<Record<string, any>>) {
  if (!Array.isArray(rows) || rows.length < 2) return null
  const pick = (row: Record<string, any>) => {
    const gmv = Number(row.gmv) || 0
    const orders = Number(row.orders) || 0
    return {
      gmv,
      orders,
      rooms: Number(row.active_rooms) || 0,
      viewers: Number(row.online_viewers) || 0,
      aov: orders > 0 ? gmv / orders : 0,
    }
  }
  const dims = [
    { key: 'gmv', label: 'GMV', unit: '元' },
    { key: 'orders', label: '订单', unit: '单' },
    { key: 'rooms', label: '直播场次', unit: '场' },
    { key: 'viewers', label: '在线观众', unit: '人' },
    { key: 'aov', label: '客单价', unit: '元' },
  ] as const
  const points = rows.map(pick)
  const latest = pick(rows[0])
  const data = dims.map((dim) => {
    const base = points.reduce((sum, p) => sum + p[dim.key], 0) / points.length
    const index = base > 0 ? Number(((latest[dim.key] / base) * 100).toFixed(1)) : 0
    return {
      dim: dim.label,
      index,
      value: Number(latest[dim.key].toFixed(2)),
      base: Number(base.toFixed(2)),
      unit: dim.unit,
    }
  })
  const topIndex = Math.max(...data.map((d) => d.index), 100)
  return {
    data,
    // 低于常态 90% 视为风险信号（展示口径，非人为评分）
    risks: data.filter((d) => d.index > 0 && d.index < 90),
    domain: [0, Math.max(120, Math.ceil(topIndex / 50) * 50)] as [number, number],
    days: rows.length,
  }
}

export function HomePage() {
  const { hasModule } = useAuth()
  const canReadAiApprovals = hasModule('ai')
  const [stats, setStats] = useState<StatCardData[]>(defaultStats())
  const [activities, setActivities] = useState<any[]>([])
  // AI 作战待办数：当前账号待审批的 AI 写操作（真实数量，无数据源时显示 —）
  const [aiTodoCount, setAiTodoCount] = useState<number | null>(null)
  // 近 30 天真实序列：用于五维「相对常态」雷达
  const [radarRows, setRadarRows] = useState<Array<Record<string, any>>>([])
  // 今日目标（biz_targets 真实数据；未设置时为 null，不编造）
  const [targets, setTargets] = useState<OverviewTargets | null>(null)
  const { setOpen: setOpenCopilot } = useCopilot()

  useCopilotPageContext({
    domain: 'overview',
    label: '品牌运营中枢首页',
    contextLabel: '今日大盘概览',
    summary: `今日 GMV ${stats[0]?.value || '—'} · 订单 ${stats[1]?.value || '—'} · 直播中 ${stats[2]?.value || '—'} · 在线观众 ${stats[3]?.value || '—'}`,
    quickPrompts: ['总结今日大盘 GMV、订单与在播表现', '查询最新待办与合规高危提醒'],
  })

  useEffect(() => {
    api.get<Record<string, any>>('/api/v1/overview/stats')
      .then(data => {
        if (!data) return
        setStats(prev => prev.map(s => {
          switch (s.id) {
            case 'today-gmv':
              return { ...s, value: `¥${((data.today_gmv ?? 0) / 10000).toFixed(1)}万`, change: data.growth_rate ?? 0 }
            case 'today-orders':
              return { ...s, value: (data.today_orders ?? 0).toLocaleString(), change: data.growth_rate ?? 0 }
            case 'live-rooms':
              return { ...s, value: `${data.active_livestreams ?? 0}个` }
            case 'online-users':
              return { ...s, value: (data.online_viewers ?? 0).toLocaleString(), change: -(data.growth_rate ?? 0) }
            default:
              return s
          }
        }))
      })
      .catch((err) => { console.error('[首页] 加载失败', err) })

    api.get<Record<string, any>[]>('/api/v1/overview/activities')
      .then(data => {
        if (Array.isArray(data) && data.length > 0) {
          setActivities(data.map(a => ({
            id: String(a.id),
            text: a.title,
            time: a.time ?? '刚刚',
            type: activityTypeMap[a.type] ?? activityTypeMap.default,
            icon: activityTypeIcons[a.type] ?? activityTypeIcons.default,
          })))
        }
      })
      .catch((err) => { console.error('[首页] 动态加载失败', err) })

    // 近 14 天真实趋势序列 → Bento KPI 卡 sparkline（SaaSLu 非对称 Bento 数据带）
    api.get<Array<Record<string, any>>>('/api/v1/overview/analytics')
      .then(rows => {
        if (!Array.isArray(rows) || rows.length === 0) return
        setRadarRows(rows)
        const series = rows.slice(0, 14).reverse()
        setStats(prev => prev.map(s => {
          switch (s.id) {
            case 'today-gmv':
              return { ...s, sparkData: series.map(r => ({ value: Number(r.gmv) || 0 })) }
            case 'today-orders':
              return { ...s, sparkData: series.map(r => ({ value: Number(r.orders) || 0 })) }
            case 'live-rooms':
              return { ...s, sparkData: series.map(r => ({ value: Number(r.active_rooms) || 0 })) }
            case 'online-users':
              return { ...s, sparkData: series.map(r => ({ value: Number(r.online_viewers) || 0 })) }
            default:
              return s
          }
        }))
      })
      .catch((err) => { console.error('[首页] 趋势序列加载失败', err) })

    // AI 作战待办数（真实接口：当前账号待审批的 AI 写操作）
    if (canReadAiApprovals) {
      api.get<Array<unknown>>('/api/v1/ai/pending-approvals')
        .then(rows => setAiTodoCount(Array.isArray(rows) ? rows.length : 0))
        .catch(() => setAiTodoCount(null))
    } else {
      setAiTodoCount(null)
    }

    // 今日目标（biz_targets 真实日目标 + 同日实际完成率）
    api.get<OverviewTargets>('/api/v1/overview/targets')
      .then(data => setTargets(data || null))
      .catch((err) => { console.error('[首页] 目标加载失败', err); setTargets(null) })
  }, [canReadAiApprovals])

  const today = new Date().toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  })

  const gmv = stats.find(s => s.id === 'today-gmv')
  const orders = stats.find(s => s.id === 'today-orders')
  const radar = buildConsistencyRadar(radarRows)
  const todayGoal = targets?.today ?? null
  const gmvProgressPct = todayGoal?.gmvProgressPct ?? null
  // 业务数据日可能滞后于日历日（报表 T+1），据实标注，避免把「昨日目标」说成「今日目标」
  const shanghaiToday = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' })
  const isCalendarToday = !targets || targets.date === shanghaiToday

  return (
    <div className="max-w-400 flex-1 space-y-4 overflow-y-auto p-4 lg:p-6">
      {/* ── 顶部：左大块（Hero + 关键风险雷达）+ 右列经营/AI 卡 ──────────── */}
      <motion.section {...fadeIn} className="grid gap-4 lg:grid-cols-[1.62fr_1fr]">
        {/* 左侧大块：橙红 Hero + 关键风险雷达概览 */}
        <div className="grid gap-4">
        {/* Orange Red Hero */}
        <div className="relative flex min-h-62 flex-col justify-between overflow-hidden rounded-[20px] bg-orbit-primary p-6 lg:p-8 brand-grain">
          <div className="pointer-events-none absolute inset-0 brand-grid opacity-14" />
          <div className="relative z-10">
            <p className="display-eyebrow text-white/60">{today}</p>
            <h1 className="mt-4 text-4xl font-extrabold leading-[0.98] tracking-[-0.045em] text-white sm:text-[44px]">
              今日经营
              <br />
              全景
            </h1>
            <p className="mt-4 max-w-sm text-[12.5px] leading-relaxed text-white/70">
              经营数据、场次复盘与 AI 洞察已就绪，以下指标取自当前店铺的一致口径。
            </p>

            {/* 实时目标：来自 biz_targets 的日目标 + 同日实际完成率（无目标时不编造） */}
            <div className="mt-5 max-w-39/50 sm:max-w-sm">
              {todayGoal && todayGoal.gmvTarget ? (
                <>
                  <div className="flex items-baseline justify-between gap-3 text-[11px] text-white/70">
                    <span>
                      GMV 目标 ¥{(todayGoal.gmvTarget / 10000).toFixed(1)}万
                    </span>
                    <span className="metric-num font-bold text-white">
                      {gmvProgressPct === null ? '待更新' : `${gmvProgressPct}%`}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/20">
                    <div
                      className="h-full rounded-full bg-orbit-accent transition-[width] duration-700"
                      style={{ width: `${Math.min(100, Math.max(0, gmvProgressPct ?? 0))}%` }}
                    />
                  </div>
                  {todayGoal.actualGmv === null ? (
                    <p className="mt-1 text-[10.5px] text-white/50">当日实际数据尚未入库，完成率待更新</p>
                  ) : !isCalendarToday ? (
                    <p className="mt-1 text-[10.5px] text-white/50">数据日 {targets?.date?.slice(5)}</p>
                  ) : null}
                </>
              ) : targets ? (
                <p className="text-[11px] leading-relaxed text-white/60">
                  {targets.latest && targets.latest.gmvTarget
                    ? `当日目标未设置 · 最近目标 ${targets.latest.targetDate?.slice(5) ?? ''} ¥${(targets.latest.gmvTarget / 10000).toFixed(1)}万`
                    : '当日目标未设置'}
                </p>
              ) : null}
            </div>
          </div>

          {/* 荧光绿大箭头 —— 跳转经营驾驶舱 */}
          <a
            href="/overview/cockpit"
            aria-label="进入经营驾驶舱"
            className="absolute bottom-4 right-4 z-10 flex h-21.5 w-21.5 items-center justify-center rounded-full bg-orbit-accent text-orbit-ink transition-transform duration-200 hover:-translate-y-0.5 hover:scale-103 lg:bottom-6 lg:right-6 lg:h-26 lg:w-26"
          >
            <ArrowUpRight className="h-11 w-11 lg:h-13 lg:w-13" strokeWidth={2.4} />
          </a>
        </div>

        {/* 关键风险雷达概览（真实数据；低于常态 90% 标为风险） */}
        {radar && (
          <RadarChart
            title={`关键风险雷达 · 相对近 ${radar.days} 日常态`}
            subtitle={`100 表示与近 ${radar.days} 日均值持平；低于 90 的维度为风险信号`}
            data={radar.data}
            angleKey="dim"
            series={[{ key: 'index', label: '当日 / 均值 ×100' }]}
            domain={radar.domain}
            timeWindow={`近 ${radar.days} 天`}
            caliber={[{ label: '指数口径', value: `当日真实值 ÷ 近 ${radar.days} 日均值 × 100` }]}
            height={260}
            actions={
              radar.risks.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {radar.risks.map((risk) => (
                    <span
                      key={risk.dim}
                      className="inline-flex items-center gap-1 rounded-sm border border-status-warning/40 bg-status-warning/10 px-1.5 py-0.5 text-[10.5px] font-bold text-status-warning"
                    >
                      {risk.dim} {risk.index}
                    </span>
                  ))}
                </div>
              ) : undefined
            }
          />
        )}
        </div>

        {/* 右列：经营卡 + AI 洞察卡 */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 lg:grid-rows-[1fr_auto]">
          <div className="flex flex-col justify-between rounded-[20px] border border-orbit-border bg-orbit-surface p-5">
            <div className="flex items-start justify-between">
              <p className="text-[11px] font-bold uppercase tracking-widest text-(--text-muted)">
                今日 GMV
              </p>
              <span className="rounded-sm bg-orbit-primary/10 px-1.5 py-0.5 text-[10.5px] font-bold text-orbit-primary dark:text-orbit-primary-light">
                {gmv && gmv.change != null && gmv.change !== 0 ? `${gmv.change > 0 ? '+' : ''}${gmv.change}%` : '—'}
              </span>
            </div>
            <p className="metric-num mt-3 text-[32px] leading-none text-(--text-primary)">
              <AnimatedNumber value={gmv?.value ?? '—'} />
            </p>
            <div className="mt-3 flex items-center justify-between border-t border-orbit-border pt-3">
              <span className="text-[11.5px] text-(--text-muted)">今日订单</span>
              <span className="metric-num text-[13px] text-(--text-primary)">
                <AnimatedNumber value={orders?.value ?? '—'} />
              </span>
            </div>
          </div>

          {/* AI 作战待办卡：真实待审批数 + 一键问 AI（打开全局副驾浮窗，⌘J 同源） */}
          <button
            type="button"
            onClick={() => setOpenCopilot(true)}
            title="一键唤起 AI 副驾（快捷键 ⌘J）"
            className="group flex flex-col justify-between rounded-[20px] bg-orbit-accent p-5 text-left transition-colors hover:bg-orbit-accent-light"
          >
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-widest text-orbit-ink/70">
                <Sparkles className="h-3.5 w-3.5" />
                AI 作战待办
              </span>
              <ArrowUpRight className="h-4 w-4 text-orbit-ink/60 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
            </div>
            <div className="mt-4">
              <p className="metric-num text-3xl leading-none text-orbit-ink">
                {aiTodoCount === null ? '—' : aiTodoCount}
              </p>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-orbit-ink/60">
                待审批 AI 写操作 · 点击一键问 AI
              </p>
            </div>
          </button>
        </div>
      </motion.section>

      {/* ── 黑色 AI 状态条 ──────────────────────────────────────────────── */}
      <motion.div
        {...fadeIn}
        className="flex flex-col gap-3 rounded-[16px] border border-orbit-ink bg-orbit-ink px-5 py-4 dark:border-orbit-border2 dark:bg-orbit-surface2 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-center gap-3">
          <span className="relative flex h-2 w-2 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-orbit-accent opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-orbit-accent" />
          </span>
          <p className="text-[12.5px] text-white/80">
            <span className="font-semibold text-white">AI 运营系统在线</span>
            <span className="mx-2 text-white/25">|</span>
            经营诊断与受控执行通道已就绪
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a
            href="/ai-ops/cockpit"
            className="inline-flex items-center gap-1.5 rounded-full bg-orbit-accent px-3.5 py-1.5 text-[11.5px] font-bold text-orbit-ink transition-colors hover:bg-orbit-accent-light"
          >
            今日作战单
            <ArrowRight className="h-3 w-3" />
          </a>
          <button
            type="button"
            onClick={() => setOpenCopilot(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/15 px-3.5 py-1.5 text-[11.5px] font-semibold text-white/75 transition-colors hover:border-white/35 hover:text-white"
          >
            一键问 AI
            <kbd className="rounded-[4px] bg-white/10 px-1 font-sans text-[9.5px] font-semibold">⌘J</kbd>
          </button>
        </div>
      </motion.div>

      {/* ── KPI grid ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat, i) => (
          <StatCard key={stat.id} data={stat} index={i} />
        ))}
      </div>

      {/* ── Quick entries + activity feed ───────────────────────────────── */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.35 }}
          className="xl:col-span-2"
        >
          <Card>
            <CardHeader title="快捷入口" subtitle="快速访问核心作战模块" />
            <CardBody>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {quickEntries.map((entry) => {
                  const Icon = entry.icon
                  return (
                    <a
                      key={entry.label}
                      href={entry.href}
                      className="group relative flex flex-col justify-between gap-6 rounded-xl border border-orbit-border bg-orbit-surface p-4 transition-colors hover:border-orbit-ink/25 dark:hover:border-white/25"
                    >
                      <div className="flex items-start justify-between">
                        <div
                          className={
                            entry.ai
                              ? 'flex h-8 w-8 items-center justify-center rounded-[9px] bg-orbit-accent text-orbit-ink'
                              : 'flex h-8 w-8 items-center justify-center rounded-[9px] bg-orbit-surface3 text-(--text-primary) transition-colors group-hover:bg-orbit-primary group-hover:text-white'
                          }
                        >
                          <Icon className="h-4 w-4" />
                        </div>
                        <span className="metric-num text-[10px] text-(--text-subtle)">{entry.code}</span>
                      </div>
                      <span className="text-[12.5px] font-semibold text-(--text-primary)">{entry.label}</span>
                    </a>
                  )
                })}
              </div>
            </CardBody>
          </Card>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.45 }}
        >
          <Card className="h-full">
            <CardHeader title="最新动态" subtitle="系统实时业务流" />
            <CardBody>
              {activities.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-9 text-center">
                  <Inbox className="h-6 w-6 text-(--text-subtle)" />
                  <p className="mt-2.5 text-xs text-(--text-muted)">暂无动态</p>
                  <p className="mt-0.5 text-[10.5px] text-(--text-subtle)">产生业务操作后将在此展示</p>
                </div>
              ) : (
                <div>
                  {activities.map((item, i) => {
                    const Icon = item.icon
                    return (
                      <div
                        key={item.id}
                        className={`flex items-start gap-3 py-3 ${i < activities.length - 1 ? 'border-b border-orbit-border' : ''}`}
                      >
                        <div
                          className={[
                            'mt-0.5 shrink-0 rounded-[7px] p-1.5',
                            item.type === 'success' ? 'bg-orbit-success/10 text-status-success' : '',
                            item.type === 'info' ? 'bg-orbit-primary/10 text-status-brand' : '',
                            item.type === 'warning' ? 'bg-orbit-warning/12 text-status-warning' : '',
                          ].join(' ')}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] leading-relaxed text-(--text-secondary)">{item.text}</p>
                          <p className="mt-0.5 text-[10.5px] text-(--text-subtle)">{item.time}</p>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardBody>
          </Card>
        </motion.div>
      </div>
    </div>
  )
}
