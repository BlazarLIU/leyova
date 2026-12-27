import { useState, useEffect, useCallback } from 'react'
import { type ColumnDef } from '@tanstack/react-table'
import { TrendingUp, RefreshCw, Plus, ShieldCheck, AlertTriangle, Clock } from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { DataTable } from '@/components/ui/DataTable'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { api } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { usePlatform } from '@/hooks/usePlatform'
import { useCopilotPageContext } from '@/contexts/CopilotContext'
import { TrendChart, WaterfallChart } from '@/components/charts'
import { shanghaiToday } from '@/utils/date'

interface NetRoiOverview {
  range: { from: string; to: string }
  costMasked: boolean
  summary: {
    total_ad_spend: number
    total_attributed_gross_gmv: number
    total_attributed_settled_gmv: number
    total_refund_reserve: number
    pay_roi: number
    net_roi: number
    total_impressions: number
    total_clicks: number
    avg_cpc: number
    total_attributed_orders: number
    total_platform_fee: number | null
  }
  dualTimeline: Array<{
    id: number
    platform_code: string
    platform_name: string
    shop_id: number
    shop_name: string
    order_date: string
    settle_date: string
    settlement_cycle_days: number
    gross_gmv: string
    settled_gmv: string
    refund_deducted: string
    reserve_held: string
    ad_spend: string
    pay_roi: number
    net_roi: number
    platform_fee: number | null
    settlement_status: string
    note: string
  }>
  byTool: Array<{
    ad_tool_code: string
    ad_tool_name: string
    platform_code: string
    default_attribution_hours: number | null
    impression_window_hours: number
    supported_windows: string
    settlement_cycle_days: number
    ad_spend: string
    attributed_gross_gmv: string
    attributed_settled_gmv: string
    refund_reserve_amount: string
    pay_roi: number
    net_roi: number
  }>
}

interface AttributionTool {
  code: string
  name: string
  platform_code: string
  platform_name: string
  default_attribution_hours: number | null
  impression_window_hours: number
  supported_windows: string
  settlement_cycle_days: number
  is_verified: boolean
  description: string
}

interface ShopOption {
  id: number
  platform_code: string
  shop_name: string
}

const WRITE_ROLES = ['super_admin', 'ops_director', 'ad_buyer']

const statusVariant: Record<string, 'success' | 'warning' | 'info' | 'danger'> = {
  settled: 'success',
  partial: 'info',
  pending: 'warning',
  frozen: 'danger',
}

export function NetRoiPage() {
  const { hasRole } = useAuth()
  const { currentPlatform } = usePlatform()
  const canWrite = hasRole(WRITE_ROLES)

  const [platform, setPlatform] = useState(() => currentPlatform?.platform_code || '')
  const [overview, setOverview] = useState<NetRoiOverview | null>(null)
  const [tools, setTools] = useState<AttributionTool[]>([])
  const [shops, setShops] = useState<ShopOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showAddSpend, setShowAddSpend] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({
    platformCode: currentPlatform?.platform_code || 'douyin',
    shopId: '',
    bizDate: shanghaiToday(0),
    adToolCode: 'qianchuan',
    adSpend: '',
    attributedGrossGmv: '',
    attributedSettledGmv: '',
    refundReserveAmount: '',
    impressions: '',
    clicks: '',
    attributedOrders: '',
  })

  // 监听顶栏平台切换
  useEffect(() => {
    if (currentPlatform?.platform_code) {
      setPlatform(currentPlatform.platform_code)
      setForm((prev) => ({ ...prev, platformCode: currentPlatform.platform_code }))
    }
  }, [currentPlatform?.platform_code])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [ov, win, sh] = await Promise.all([
        api.get<NetRoiOverview>('/net-roi/overview', platform ? { platform } : undefined),
        api.get<AttributionTool[]>('/net-roi/attribution-windows'),
        api.get<ShopOption[]>('/omnichannel/shops').catch(() => []),
      ])
      setOverview(ov)
      setTools(Array.isArray(win) ? win : [])
      setShops(Array.isArray(sh) ? sh : [])
    } catch (err: any) {
      setError(err?.message || '加载 T+7 净成交 ROI 数据失败')
    } finally {
      setLoading(false)
    }
  }, [platform])

  useEffect(() => {
    load()
  }, [load])

  useCopilotPageContext({
    domain: 'net-roi',
    label: 'T+7 净成交 ROI 归因台',
    contextLabel: `平台 ${platform || '全平台'} 净ROI`,
    summary: overview
      ? `总消耗 ¥${(overview.summary.total_ad_spend ?? 0).toLocaleString()} · 支付ROI ${overview.summary.pay_roi != null ? overview.summary.pay_roi.toFixed(2) : '—'} · 净ROI ${overview.summary.net_roi != null ? overview.summary.net_roi.toFixed(2) : '—'} · 退款保证金 ¥${(overview.summary.total_refund_reserve ?? 0).toLocaleString()}`
      : undefined,
    quickPrompts: ['对比支付 ROI 与 T+7 净 ROI 的差异来源', '近7天各投放渠道净利贡献如何？'],
    onActionSuccess: () => void load(),
  })

  const filteredTools = tools.filter((t) => t.platform_code === form.platformCode)
  const filteredShops = shops.filter((s) => s.platform_code === form.platformCode)

  const submitSpend = async () => {
    if (!form.shopId || !form.adToolCode || !form.adSpend) return
    setSaving(true)
    try {
      await api.post('/net-roi/ad-spend', {
        platformCode: form.platformCode,
        shopId: Number(form.shopId),
        bizDate: form.bizDate,
        adToolCode: form.adToolCode,
        adSpend: Number(form.adSpend),
        attributedGrossGmv: Number(form.attributedGrossGmv || 0),
        attributedSettledGmv: Number(form.attributedSettledGmv || 0),
        refundReserveAmount: Number(form.refundReserveAmount || 0),
        impressions: Number(form.impressions || 0),
        clicks: Number(form.clicks || 0),
        attributedOrders: Number(form.attributedOrders || 0),
      })
      setShowAddSpend(false)
      await load()
    } catch (err: any) {
      setError(err?.message || '保存投流消耗失败')
    } finally {
      setSaving(false)
    }
  }

  const summary = overview?.summary
  const platformFee = summary?.total_platform_fee ?? null
  const netContribution =
    summary
      ? summary.total_attributed_gross_gmv -
        summary.total_refund_reserve -
        (platformFee ?? 0) -
        summary.total_ad_spend
      : null
  const roiTrendData = overview
    ? [...overview.dualTimeline]
        .sort((a, b) => String(a.order_date || '').localeCompare(String(b.order_date || '')))
        .map((row) => ({ date: row.order_date, payRoi: row.pay_roi, netRoi: row.net_roi }))
    : []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-(--text-primary) flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-status-ai" />
            全域投流与 T+7 净成交 ROI 双时间线
          </h1>
          <p className="text-xs text-(--text-muted) mt-1">
            同步对比 T+0 消耗支付 ROI（千川/万相台/精准通/聚光）与 T+N 回款周期核销净成交 ROI
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            className="h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-xs text-(--text-secondary)"
          >
            <option value="">全部平台</option>
            <option value="douyin">抖音</option>
            <option value="kuaishou">快手</option>
            <option value="wechat">视频号</option>
          </select>
          <Button size="sm" variant="secondary" onClick={load} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </Button>
          {canWrite && (
            <Button size="sm" variant="primary" onClick={() => setShowAddSpend((v) => !v)}>
              <Plus className="w-3.5 h-3.5" />
              录入投流日耗
            </Button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-orbit-danger/40 bg-orbit-danger/10 px-4 py-3 text-xs text-status-danger flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" />
            {error}
          </span>
          <Button size="sm" variant="secondary" onClick={load}>重试</Button>
        </div>
      )}

      {showAddSpend && canWrite && (
        <Card>
          <CardHeader title="录入投流消耗与归因结算口径" />
          <CardBody>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div>
                <label className="text-(--text-muted) block mb-1">平台</label>
                <select
                  value={form.platformCode}
                  onChange={(e) => {
                    const p = e.target.value
                    const firstTool = tools.find((t) => t.platform_code === p)?.code || ''
                    const firstShop = shops.find((s) => s.platform_code === p)?.id
                    setForm({ ...form, platformCode: p, adToolCode: firstTool, shopId: firstShop ? String(firstShop) : '' })
                  }}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                >
                  {['douyin', 'kuaishou', 'wechat'].map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">店铺</label>
                <select
                  value={form.shopId}
                  onChange={(e) => setForm({ ...form, shopId: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                >
                  <option value="">选择店铺</option>
                  {filteredShops.map((s) => (
                    <option key={s.id} value={s.id}>{s.shop_name} (#{s.id})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">投流工具</label>
                <select
                  value={form.adToolCode}
                  onChange={(e) => setForm({ ...form, adToolCode: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                >
                  {filteredTools.map((t) => (
                    <option key={t.code} value={t.code}>{t.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">消耗日期</label>
                <input
                  type="date"
                  value={form.bizDate}
                  onChange={(e) => setForm({ ...form, bizDate: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                />
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">消耗金额 (元)</label>
                <input
                  type="number"
                  value={form.adSpend}
                  onChange={(e) => setForm({ ...form, adSpend: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                  placeholder="例如 12000"
                />
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">T+0 归因支付 GMV</label>
                <input
                  type="number"
                  value={form.attributedGrossGmv}
                  onChange={(e) => setForm({ ...form, attributedGrossGmv: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                />
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">T+N 预估/已结算净 GMV</label>
                <input
                  type="number"
                  value={form.attributedSettledGmv}
                  onChange={(e) => setForm({ ...form, attributedSettledGmv: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                />
              </div>
              <div>
                <label className="text-(--text-muted) block mb-1">退款减扣预备金</label>
                <input
                  type="number"
                  value={form.refundReserveAmount}
                  onChange={(e) => setForm({ ...form, refundReserveAmount: e.target.value })}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 text-(--text-secondary)"
                />
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={() => setShowAddSpend(false)}>取消</Button>
              <Button size="sm" variant="primary" onClick={submitSpend} disabled={saving}>
                {saving ? '保存中...' : '保存消耗'}
              </Button>
            </div>
          </CardBody>
        </Card>
      )}

      {overview && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            <Card><CardBody>
              <div className="text-xs text-(--text-muted)">总投流消耗</div>
              <div className="text-xl font-bold text-(--text-primary) mt-1 tabular-nums">¥{overview.summary.total_ad_spend.toLocaleString()}</div>
            </CardBody></Card>
            <Card><CardBody>
              <div className="text-xs text-(--text-muted)">T+0 归因支付 GMV</div>
              <div className="text-xl font-bold text-status-ai mt-1 tabular-nums">¥{overview.summary.total_attributed_gross_gmv.toLocaleString()}</div>
              <div className="text-[11px] text-(--text-muted) mt-0.5">支付 ROI {overview.summary.pay_roi != null ? `${overview.summary.pay_roi}x` : '—'}</div>
            </CardBody></Card>
            <Card><CardBody>
              <div className="text-xs text-(--text-muted)">T+N 结算净 GMV</div>
              <div className="text-xl font-bold text-status-success mt-1 tabular-nums">¥{overview.summary.total_attributed_settled_gmv.toLocaleString()}</div>
              <div className="text-[11px] text-status-success mt-0.5">净成交 ROI {overview.summary.net_roi != null ? `${overview.summary.net_roi}x` : '—'}</div>
            </CardBody></Card>
            <Card><CardBody>
              <div className="text-xs text-(--text-muted)">退款/预留核减</div>
              <div className="text-xl font-bold text-status-warning mt-1 tabular-nums">¥{overview.summary.total_refund_reserve.toLocaleString()}</div>
            </CardBody></Card>
            <Card><CardBody>
              <div className="text-xs text-(--text-muted)">平均点击成本 (CPC)</div>
              <div className="text-xl font-bold text-(--text-secondary) mt-1 tabular-nums">¥{overview.summary.avg_cpc != null ? overview.summary.avg_cpc.toFixed(2) : '—'}</div>
            </CardBody></Card>
          </div>

          {/* 首屏经营图形：投流后净贡献瀑布 + 支付/净 ROI 双线 */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <WaterfallChart
              items={
                summary
                  ? [
                      { item: 'T+0 归因支付 GMV', amount: summary.total_attributed_gross_gmv, isCost: false },
                      { item: '退款 / 预留核减', amount: summary.total_refund_reserve, isCost: true },
                      ...(platformFee != null
                        ? [{ item: '平台扣点', amount: platformFee, isCost: true }]
                        : []),
                      { item: '投流消耗', amount: summary.total_ad_spend, isCost: true },
                    ]
                  : []
              }
              netProfit={netContribution}
              netLabel="投流后净贡献（未扣货品成本）"
              title="投流净贡献瀑布"
              subtitle="支付 GMV 逐层扣减退款、平台扣点与投流消耗，避免只看支付 ROI"
              timeWindow={`${overview.range.from} ~ ${overview.range.to}`}
              caliber={[
                { label: '口径', value: '归因窗口内支付 GMV' },
                { label: '扣点', value: platformFee == null ? '未接入（不补零）' : '已接入' },
              ]}
            />
            <TrendChart
              data={roiTrendData}
              xKey="date"
              series={[
                { key: 'payRoi', label: '支付 ROI', variant: 'area' },
                { key: 'netRoi', label: '净成交 ROI', variant: 'line' },
              ]}
              title="支付 ROI vs 净成交 ROI"
              subtitle="T+0 支付口径与 T+N 结算口径逐日对照"
              state={roiTrendData.length === 0 ? 'empty' : 'ready'}
              timeWindow={`${overview.range.from} ~ ${overview.range.to}`}
              caliber={[{ label: '口径', value: '净 ROI = 归因结算净 GMV / 投流消耗' }]}
              height={260}
              unit="x"
            />
          </div>

          <div className="space-y-2">
            <div>
              <h2 className="text-sm font-bold text-(--text-primary)">T+0 下单 vs T+N 账期回款双时间线</h2>
              <p className="text-xs text-(--text-muted)">
                按订单日与平台官方结算日对照，消除只看支付 ROI 造成的虚假盈利幻觉
              </p>
            </div>
            <DataTable
              data={overview.dualTimeline}
              searchPlaceholder="筛选平台、店铺或日期..."
              compact
              facetedFilters={[
                {
                  id: 'platform',
                  title: '平台',
                  getValue: (r) => r.platform_name,
                },
                {
                  id: 'status',
                  title: '结算状态',
                  getValue: (r) => r.settlement_status,
                },
              ]}
              columns={
                [
                  {
                    id: 'shop',
                    accessorFn: (r) => `${r.platform_name} · ${r.shop_name}`,
                    header: '平台/店铺',
                    cell: ({ row }) => (
                      <span className="font-medium text-(--text-primary)">
                        {row.original.platform_name} · {row.original.shop_name}
                      </span>
                    ),
                  },
                  {
                    accessorKey: 'order_date',
                    header: 'T+0 下单日',
                    cell: ({ row }) => <span className="font-mono">{String(row.original.order_date).slice(0, 10)}</span>,
                  },
                  {
                    accessorKey: 'settle_date',
                    header: 'T+N 结算日',
                    cell: ({ row }) => (
                      <span className="font-mono text-status-ai">
                        {String(row.original.settle_date).slice(0, 10)}{' '}
                        <span className="text-(--text-muted)">(T+{row.original.settlement_cycle_days})</span>
                      </span>
                    ),
                  },
                  {
                    id: 'gross_gmv',
                    accessorFn: (r) => Number(r.gross_gmv),
                    header: '支付 GMV',
                    meta: { align: 'right' },
                    cell: ({ row }) => `¥${Number(row.original.gross_gmv).toLocaleString()}`,
                  },
                  {
                    id: 'refund_deducted',
                    accessorFn: (r) => Number(r.refund_deducted),
                    header: '核减退款',
                    meta: { align: 'right' },
                    cell: ({ row }) => (
                      <span className="text-status-warning">-¥{Number(row.original.refund_deducted).toLocaleString()}</span>
                    ),
                  },
                  {
                    id: 'settled_gmv',
                    accessorFn: (r) => Number(r.settled_gmv),
                    header: '净结算 GMV',
                    meta: { align: 'right' },
                    cell: ({ row }) => (
                      <span className="font-medium text-status-success">
                        ¥{Number(row.original.settled_gmv).toLocaleString()}
                      </span>
                    ),
                  },
                  {
                    id: 'ad_spend',
                    accessorFn: (r) => Number(r.ad_spend),
                    header: '消耗',
                    meta: { align: 'right' },
                    cell: ({ row }) => `¥${Number(row.original.ad_spend).toLocaleString()}`,
                  },
                  {
                    accessorKey: 'net_roi',
                    header: '支付 vs 净 ROI',
                    meta: { align: 'right' },
                    cell: ({ row }) => (
                      <span>
                        <span className="text-(--text-muted)">{row.original.pay_roi != null ? `${row.original.pay_roi}x` : '—'}</span>
                        <span className="mx-1 text-(--text-primary)">→</span>
                        <span className="font-semibold text-status-success">{row.original.net_roi != null ? `${row.original.net_roi}x` : '—'}</span>
                      </span>
                    ),
                  },
                  {
                    accessorKey: 'settlement_status',
                    header: '结算状态',
                    cell: ({ row }) => (
                      <Badge variant={statusVariant[row.original.settlement_status] || 'neutral'}>
                        {row.original.settlement_status}
                      </Badge>
                    ),
                  },
                ] satisfies ColumnDef<NetRoiOverview['dualTimeline'][number]>[]
              }
            />
          </div>
        </>
      )}

      <div className="space-y-2">
        <div>
          <h2 className="text-sm font-bold text-(--text-primary)">各平台官方归因窗口与账期校准字典</h2>
          <p className="text-xs text-(--text-muted)">
            对应各平台官方投流工具 2026 年标准点击/曝光归因窗口及默认净成交回款周期
          </p>
        </div>
        <DataTable
          data={tools}
          searchPlaceholder="搜索平台或投流工具..."
          compact
          facetedFilters={[
            {
              id: 'verified',
              title: '校准状态',
              getValue: (t) => (t.is_verified ? '已核验' : '待校准'),
            },
          ]}
          columns={
            [
              {
                id: 'platform',
                accessorFn: (t) => t.platform_name || t.platform_code,
                header: '平台',
              },
              {
                accessorKey: 'name',
                header: '投流工具',
                cell: ({ row }) => (
                  <span className="font-medium text-(--text-primary)">
                    {row.original.name}{' '}
                    <span className="font-mono text-(--text-muted)">({row.original.code})</span>
                  </span>
                ),
              },
              {
                accessorKey: 'default_attribution_hours',
                header: '点击窗口',
                meta: { align: 'right' },
                cell: ({ row }) => (
                  <span className="text-status-ai">
                    {row.original.default_attribution_hours ? `${row.original.default_attribution_hours}h` : '自定义'}
                  </span>
                ),
              },
              {
                accessorKey: 'impression_window_hours',
                header: '曝光窗口',
                meta: { align: 'right' },
                cell: ({ row }) => `${row.original.impression_window_hours}h`,
              },
              {
                accessorKey: 'supported_windows',
                header: '支持周期',
              },
              {
                accessorKey: 'settlement_cycle_days',
                header: '结算账期',
                meta: { align: 'right' },
                cell: ({ row }) => (
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3 text-(--text-muted)" />T+{row.original.settlement_cycle_days}
                  </span>
                ),
              },
              {
                id: 'is_verified',
                accessorFn: (t) => (t.is_verified ? '已核验' : '待校准'),
                header: '官方校准',
                cell: ({ row }) =>
                  row.original.is_verified ? (
                    <Badge variant="success">
                      <ShieldCheck className="mr-0.5 inline h-3 w-3" />
                      已核验
                    </Badge>
                  ) : (
                    <Badge variant="warning">待校准</Badge>
                  ),
              },
            ] satisfies ColumnDef<AttributionTool>[]
          }
        />
      </div>
    </div>
  )
}
