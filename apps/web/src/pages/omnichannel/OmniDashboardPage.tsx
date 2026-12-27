import { useEffect, useState, useCallback } from 'react'
import { motion } from 'framer-motion'
import {
  TrendingUp, TrendingDown, Store, ShoppingCart, Users, Undo2, Wallet, Percent, AlertTriangle,
} from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { TrendChart, ShareChart, ComparisonBars } from '@/components/charts'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'
import { shanghaiToday } from '@/utils/date'

const fadeIn = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.4 },
}

interface OverviewResp {
  range: { from: string; to: string }
  current: {
    gmv: number; payAmount: number; paidOrderCount: number; paidBuyerCount: number
    refundAmount: number; refundRate: number; netSales: number; avgOrderValue: number
  }
  previous: { gmv: number; payAmount: number; paidOrderCount: number; paidBuyerCount: number; refundAmount: number }
  growth: Record<string, number | null>
}

interface CaliberCheck {
  comparable: boolean
  reason?: string
  suggestion?: string
  platforms: Array<{ platformCode: string; amountType: string; amountTypeName: string; displayNote: string }>
}

interface PlatformRow {
  platform_code: string; platform_name: string; category: string
  gmv: number; pay_amount: number; paid_order_count: number; paid_buyer_count: number
  refund_amount: number; refund_rate: number; avg_order_value: number
  shop_count: number; gmv_share: number
}

interface ShopRow {
  shop_id: number; shop_name: string; platform_code: string; platform_name: string
  gmv: number; paid_order_count: number; refund_amount: number; refund_rate: number
}

interface TrendRow {
  biz_date: string; gmv: number; pay_amount: number; paid_order_count: number; refund_amount: number
}

const CATEGORY_LABEL: Record<string, string> = { live: '直播', shelf: '货架', content: '内容' }

function fmtMoney(n: number): string {
  if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿'
  if (n >= 1e4) return (n / 1e4).toFixed(2) + ' 万'
  return n.toFixed(2)
}

function Growth({ value }: { value: number | null | undefined }) {
  if (value === null || value === undefined) {
    return <span className="text-xs text-(--text-muted)">—</span>
  }
  const up = value >= 0
  return (
    <span className={cn('flex items-center gap-0.5 text-xs font-medium', up ? 'text-status-success' : 'text-status-danger')}>
      {up ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
      {up ? '+' : ''}{value.toFixed(2)}%
    </span>
  )
}

export function OmniDashboardPage() {
  const { currentPlatform, currentShop } = usePlatform()
  const [overview, setOverview] = useState<OverviewResp | null>(null)
  const [platforms, setPlatforms] = useState<PlatformRow[]>([])
  const [shops, setShops] = useState<ShopRow[]>([])
  const [trend, setTrend] = useState<TrendRow[]>([])
  const [caliber, setCaliber] = useState<CaliberCheck | null>(null)
  const [days, setDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const to = shanghaiToday(0)
      const from = shanghaiToday(-(days - 1))

      // 按当前选择的平台过滤；「全部平台」时不传 platform
      const pfCode = currentPlatform && currentPlatform.platform_code !== '__all__'
        ? currentPlatform.platform_code
        : undefined
      const shopId = currentShop?.id

      const [ov, pf, sh, tr] = await Promise.all([
        api.get<OverviewResp>('/omnichannel/overview', { from, to, platform: pfCode, shopId }),
        api.get<{ platforms: PlatformRow[] }>('/omnichannel/platforms', { from, to }),
        api.get<ShopRow[]>('/omnichannel/shops', { from, to, platform: pfCode, limit: 10 }),
        api.get<TrendRow[]>('/omnichannel/trend', { from, to, platform: pfCode, shopId }),
      ])
      setOverview(ov)
      setPlatforms(pf.platforms || [])
      setCaliber((pf as any).caliberCheck || null)
      setShops(sh || [])
      setTrend(tr || [])
    } catch (e: any) {
      setError(e?.message || '加载失败')
    } finally {
      setLoading(false)
    }
  }, [days, currentPlatform?.platform_code, currentShop?.id])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-6">
      <motion.div {...fadeIn}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-(--text-primary)">全渠道经营大盘</h1>
            <p className="mt-1 text-sm text-(--text-muted)">
              跨平台经营汇总 · 当前视图 {currentPlatform?.platform_name || '全部平台'}
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-orbit-border p-0.5">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={cn(
                  'rounded px-3 py-1.5 text-xs transition',
                  days === d ? 'bg-orbit-success/20 text-status-ai' : 'text-(--text-muted) hover:text-(--text-primary)',
                )}
              >
                近 {d} 天
              </button>
            ))}
          </div>
        </div>
      </motion.div>

      {error && (
        <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/10 p-3 text-sm text-status-danger">{error}</div>
      )}

      {/* 口径可比性警告：跨平台 GMV 加总在口径不同时是错的 */}
      {caliber && !caliber.comparable && (
        <div className="flex items-start gap-2 rounded-lg border border-orbit-warning/30 bg-orbit-warning/10 p-3 text-xs text-status-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <div className="min-w-0">
            <span className="font-medium">各平台口径不一致，上方「总 GMV」仅供参考，不可直接对外引用</span>
            <p className="mt-1 text-status-warning/80">{caliber.reason}</p>
            {caliber.suggestion && (
              <p className="mt-1 text-status-warning/70">调整建议：{caliber.suggestion}</p>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {caliber.platforms.map((p) => (
                <span key={p.platformCode} className="rounded bg-orbit-warning/15 px-1.5 py-0.5 text-[10px]">
                  {p.platformCode}: {p.amountTypeName}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <div className="py-20 text-center text-sm text-(--text-muted)">加载中…</div>
      ) : (
        <>
          {/* 核心指标 */}
          <motion.div {...fadeIn} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              icon={ShoppingCart} label="GMV" value={fmtMoney(overview?.current.gmv || 0)}
              growth={overview?.growth.gmv}
            />
            <MetricCard
              icon={Store} label="支付订单数" value={String(overview?.current.paidOrderCount || 0)}
              growth={overview?.growth.paidOrderCount}
            />
            <MetricCard
              icon={Users} label="支付买家数" value={String(overview?.current.paidBuyerCount || 0)}
              growth={overview?.growth.paidBuyerCount}
            />
            <MetricCard
              icon={Undo2} label="退款金额" value={fmtMoney(overview?.current.refundAmount || 0)}
              growth={overview?.growth.refundAmount}
            />
            <MetricCard icon={Wallet} label="净销售额" value={fmtMoney(overview?.current.netSales || 0)} />
            <MetricCard icon={Percent} label="退款率" value={(overview?.current.refundRate || 0) + '%'} />
            <MetricCard icon={ShoppingCart} label="客单价" value={fmtMoney(overview?.current.avgOrderValue || 0)} />
            <MetricCard icon={Store} label="在营店铺" value={String(platforms.reduce((s, p) => s + p.shop_count, 0))} />
          </motion.div>

          {/* 趋势与结构 */}
          <motion.div {...fadeIn} className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <TrendChart
                title="GMV 日趋势"
                subtitle="支付 GMV 与支付金额的日度变化"
                data={trend}
                xKey="biz_date"
                series={[
                  { key: 'gmv', label: 'GMV' },
                  { key: 'pay_amount', label: '支付金额', variant: 'line' },
                ]}
                unit="元"
                height={260}
                caliber={[{ label: '口径', value: '按日汇总 · 跨平台口径以页面提示为准' }]}
                timeWindow={`近 ${days} 天`}
              />
            </div>
            <ShareChart
              title="平台 GMV 占比"
              subtitle="当前筛选周期内各平台 GMV 构成"
              variant="stacked"
              unit="元"
              data={platforms.map((p) => ({ name: p.platform_name, value: p.gmv }))}
              caliber={[{ label: '口径', value: '平台 GMV 汇总' }]}
              timeWindow={`近 ${days} 天`}
            />
          </motion.div>

          <motion.div {...fadeIn}>
            <ComparisonBars
              title="平台退款率对比"
              subtitle="退款率超过 10% 视为风险阈值"
              data={platforms}
              categoryKey="platform_name"
              series={[{ key: 'refund_rate', label: '退款率', cellColors: platforms.map((p) => (p.refund_rate > 10 ? '#E0A008' : '#4FD64B')) }]}
              unit="%"
              height={220}
              caliber={[{ label: '口径', value: '退款金额 / 支付金额' }]}
              timeWindow={`近 ${days} 天`}
            />
          </motion.div>

          {/* 平台对比 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>平台经营对比 <span className="text-xs font-normal text-(--text-muted)">（始终展示全部已启用平台，用于横向对比）</span></CardHeader>
              <CardBody>
                {platforms.length === 0 ? (
                  <EmptyHint />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-orbit-border text-left text-xs text-(--text-muted)">
                          <th className="py-2 pr-3">平台</th>
                          <th className="py-2 pr-3">类型</th>
                          <th className="py-2 pr-3 text-right">GMV</th>
                          <th className="py-2 pr-3 text-right">占比</th>
                          <th className="py-2 pr-3 text-right">订单</th>
                          <th className="py-2 pr-3 text-right">买家</th>
                          <th className="py-2 pr-3 text-right">退款率</th>
                          <th className="py-2 pr-3 text-right">客单价</th>
                          <th className="py-2 text-right">店铺</th>
                        </tr>
                      </thead>
                      <tbody>
                        {platforms.map((p) => (
                          <tr key={p.platform_code} className="border-b border-orbit-border text-(--text-secondary) hover:bg-orbit-surface2/70">
                            <td className="py-2 pr-3 font-medium text-(--text-secondary)">{p.platform_name}</td>
                            <td className="py-2 pr-3">
                              <Badge variant={p.category === 'live' ? 'info' : p.category === 'shelf' ? 'success' : 'warning'}>
                                {CATEGORY_LABEL[p.category] || p.category}
                              </Badge>
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">{fmtMoney(p.gmv)}</td>
                            <td className="py-2 pr-3 text-right">
                              <span className="text-status-ai">{p.gmv_share.toFixed(1)}%</span>
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">{p.paid_order_count}</td>
                            <td className="py-2 pr-3 text-right font-mono">{p.paid_buyer_count}</td>
                            <td className={cn('py-2 pr-3 text-right font-mono', p.refund_rate > 10 ? 'text-status-danger' : 'text-(--text-secondary)')}>
                              {p.refund_rate}%
                            </td>
                            <td className="py-2 pr-3 text-right font-mono">{fmtMoney(p.avg_order_value)}</td>
                            <td className="py-2 text-right">{p.shop_count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardBody>
            </Card>
          </motion.div>

          {/* 店铺排行 */}
          <motion.div {...fadeIn}>
            <Card>
              <CardHeader>店铺 GMV 排行 TOP 10</CardHeader>
              <CardBody>
                {shops.length === 0 ? (
                  <EmptyHint />
                ) : (
                  <div className="space-y-2">
                    {shops.map((s, i) => {
                      const max = shops[0]?.gmv || 1
                      return (
                        <div key={s.shop_id} className="flex items-center gap-3">
                          <span className="w-5 text-xs text-(--text-muted)">{i + 1}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <span className="truncate text-sm text-(--text-secondary)">{s.shop_name}</span>
                              <span className="shrink-0 font-mono text-xs text-(--text-muted)">{fmtMoney(s.gmv)}</span>
                            </div>
                            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-orbit-surface3">
                              <div
                                className="h-full rounded-full bg-linear-to-r from-orbit-success to-orbit-success"
                                style={{ width: `${Math.max((s.gmv / max) * 100, 1)}%` }}
                              />
                            </div>
                          </div>
                          <Badge variant="neutral">{s.platform_name}</Badge>
                        </div>
                      )
                    })}
                  </div>
                )}
              </CardBody>
            </Card>
          </motion.div>
        </>
      )}
    </div>
  )
}

function MetricCard({
  icon: Icon, label, value, growth,
}: {
  icon: any; label: string; value: string; growth?: number | null
}) {
  return (
    <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3">
      <div className="flex items-center gap-1.5 text-xs text-(--text-muted)">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className="mt-1.5 flex items-baseline justify-between">
        <span className="text-lg font-semibold text-(--text-primary)">{value}</span>
        {growth !== undefined && <Growth value={growth} />}
      </div>
    </div>
  )
}

function EmptyHint() {
  return (
    <div className="py-10 text-center text-xs text-(--text-muted)">
      暂无数据 · 请先通过「数据管理 → 多平台接入」导入各平台经营数据
    </div>
  )
}
