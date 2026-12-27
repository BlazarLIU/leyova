import { useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  Store, ShoppingCart, Users, Undo2, Wallet, Percent, TrendingUp,
  ArrowRight, AlertTriangle, Megaphone,
} from 'lucide-react'
import { Card, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { TrendChart, ShareChart } from '@/components/charts'
import { Button } from '@/components/ui/Button'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'
import { shanghaiToday } from '@/utils/date'

const fadeIn = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.4 } }

interface ShopDetail {
  shop: { id: number; shop_name: string; platform_code: string; auth_status: string }
  range: { from: string; to: string }
  trade: {
    gmv: number; payAmount: number; paidOrderCount: number; paidBuyerCount: number
    refundAmount: number; refundRate: number; avgOrderValue: number
  }
  traffic: { impressions: number; clicks: number; visitors: number; ctr: number }
  channels: Array<{ channel_name: string; gmv: number; orders: number }>
  daily: Array<{ biz_date: string; gmv: number; orders: number }>
}

function fmt(n: number): string {
  if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿'
  if (n >= 1e4) return (n / 1e4).toFixed(2) + ' 万'
  return n.toFixed(2)
}

export function ShopOverviewPage() {
  const { currentPlatform, currentShop } = usePlatform()
  const navigate = useNavigate()
  const [data, setData] = useState<ShopDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [days, setDays] = useState(30)

  const load = useCallback(async () => {
    if (!currentShop?.id) {
      setLoading(false)
      setData(null)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const to = shanghaiToday(0)
      const from = shanghaiToday(-(days - 1))
      const d = await api.get<ShopDetail>(`/omnichannel/shop/${currentShop.id}`, { from, to })
      setData(d)
    } catch (e: any) {
      setError(e?.message || '加载店铺数据失败')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [currentShop?.id, days])

  useEffect(() => { load() }, [load])

  const title = '店铺经营看板'

  return (
    <div className="space-y-6">
      <motion.div {...fadeIn}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-(--text-primary)">{title}</h1>
            <p className="mt-1 text-sm text-(--text-muted)">
              {currentShop ? `${currentShop.name} · ${currentPlatform?.platform_name || ''}` : '未选择店铺'}
            </p>
          </div>
          <div className="flex items-center gap-2">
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
        </div>
      </motion.div>

      {error && (
        <div className="rounded-lg border border-orbit-danger/30 bg-orbit-danger/10 p-3 text-sm text-status-danger">{error}</div>
      )}

      {!currentShop?.id ? (
        <Card>
          <CardBody>
            <div className="py-14 text-center">
              <Store className="mx-auto h-10 w-10 text-(--text-primary)" />
              <p className="mt-3 text-sm text-(--text-muted)">当前平台下暂无在营店铺</p>
              <p className="mt-1 text-xs text-(--text-primary)">请先在「多平台接入」中导入该平台的经营数据</p>
              <Button className="mt-4" onClick={() => navigate('/data/ingest')}>
                去导入数据 <ArrowRight className="ml-1 h-4 w-4" />
              </Button>
            </div>
          </CardBody>
        </Card>
      ) : loading ? (
        <div className="py-20 text-center text-sm text-(--text-muted)">加载中…</div>
      ) : data && (data.trade.gmv > 0 || data.daily.length > 0) ? (
        <>
          {/* 核心指标 */}
          <motion.div {...fadeIn} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard icon={ShoppingCart} label="成交金额" value={fmt(data.trade.gmv)} unit="元" />
            <MetricCard icon={Store} label="支付订单数" value={String(data.trade.paidOrderCount)} unit="单" />
            <MetricCard icon={Users} label="支付买家数" value={String(data.trade.paidBuyerCount)} unit="人" />
            <MetricCard icon={Wallet} label="客单价" value={fmt(data.trade.avgOrderValue)} unit="元" />
            <MetricCard icon={Undo2} label="退款金额" value={fmt(data.trade.refundAmount)} unit="元" warn={data.trade.refundRate > 10} />
            <MetricCard icon={Percent} label="退款率" value={data.trade.refundRate + '%'} warn={data.trade.refundRate > 10} />
            <MetricCard icon={TrendingUp} label="展现量" value={fmt(data.traffic.impressions)} unit="次" />
            <MetricCard icon={Megaphone} label="点击率" value={data.traffic.ctr + '%'} />
          </motion.div>

          {/* 日趋势与渠道结构 */}
          <motion.div {...fadeIn} className="grid gap-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <TrendChart
                title="成交趋势"
                subtitle="店铺日度 GMV 与订单数变化"
                data={data.daily}
                xKey="biz_date"
                series={[
                  { key: 'gmv', label: 'GMV' },
                  { key: 'orders', label: '订单数', variant: 'line' },
                ]}
                height={260}
                caliber={[{ label: '口径', value: '按日汇总 · 店铺成交' }]}
                timeWindow={`近 ${days} 天`}
              />
            </div>
            <ShareChart
              title="流量渠道结构"
              subtitle="各渠道成交金额占比"
              variant="stacked"
              unit="元"
              data={data.channels.map((c) => ({ name: c.channel_name, value: c.gmv }))}
              caliber={[{ label: '口径', value: '按渠道汇总 GMV' }]}
              timeWindow={`近 ${days} 天`}
            />
          </motion.div>
        </>
      ) : (
        <Card>
          <CardBody>
            <div className="py-14 text-center">
              <AlertTriangle className="mx-auto h-10 w-10 text-status-warning/60" />
              <p className="mt-3 text-sm text-(--text-muted)">该店铺在选定周期内暂无经营数据</p>
              <p className="mt-1 text-xs text-(--text-primary)">近 {days} 天��没有导入记录</p>
              <Button className="mt-4" onClick={() => navigate('/data/ingest')}>
                去导入数据 <ArrowRight className="ml-1 h-4 w-4" />
              </Button>
            </div>
          </CardBody>
        </Card>
      )}
    </div>
  )
}

function MetricCard({
  icon: Icon, label, value, unit, warn,
}: { icon: any; label: string; value: string; unit?: string; warn?: boolean }) {
  return (
    <div className="rounded-xl border border-orbit-border bg-orbit-surface2 p-3">
      <div className="flex items-center gap-1.5 text-xs text-(--text-muted)">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className="mt-1.5 flex items-baseline gap-1">
        <span className={cn('text-lg font-semibold', warn ? 'text-status-danger' : 'text-(--text-primary)')}>{value}</span>
        {unit && <span className="text-[11px] text-(--text-muted)">{unit}</span>}
        {warn && <Badge variant="danger">偏高</Badge>}
      </div>
    </div>
  )
}

