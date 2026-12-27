import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { type ColumnDef } from '@tanstack/react-table'
import { ArrowLeft, X } from 'lucide-react'
import { PageHeader } from '@/components/ui/PageHeader'
import { DataTable } from '@/components/ui/DataTable'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ShareChart, ComparisonBars } from '@/components/charts'
import { api } from '../../services/api'

interface RecommendationRecord {
  id: number
  recommendation_no: string
  category_code: string
  category_name: string
  platform_code: string | null
  shop_name: string | null
  city: string
  strategy: string
  status: string
  created_at: string
  item_count: number
}

export const SelectionHistoryPage: React.FC = () => {
  const navigate = useNavigate()
  const [list, setList] = useState<RecommendationRecord[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [selectedStatus, setSelectedStatus] = useState<string>('')
  const [activeDetail, setActiveDetail] = useState<any | null>(null)

  const loadData = async () => {
    setLoading(true)
    try {
      const res = await api.get<{ items: RecommendationRecord[]; total: number }>(
        '/selection/recommendations',
        {
          status: selectedStatus || undefined,
          page: 1,
          pageSize: 20,
        },
      )
      if (res) {
        setList(res.items || [])
        setTotal(res.total || 0)
      }
    } catch (err) {
      console.error('Failed to load history', err)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadData()
  }, [selectedStatus])

  const viewDetail = async (id: number) => {
    try {
      const res = await api.get<any>(`/selection/recommendations/${id}`)
      if (res) {
        setActiveDetail(res)
      }
    } catch (err) {
      console.error('Failed to load detail', err)
    }
  }

  return (
    <div className="flex-1 bg-orbit-bg text-(--text-primary) min-h-0 p-6 lg:p-8 space-y-6">
      <PageHeader
        title="AI 选品推荐历史复盘看板"
        subtitle="冻结每次选品当下的气温、趋势与因子权重，保障算法决策全链路可审计、可追溯"
        badge={
          <Badge variant="primary">共 {total} 次推演</Badge>
        }
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={() => navigate('/ai/selection')}>
              <ArrowLeft className="w-3.5 h-3.5" />
              返回选品台
            </Button>
            {['', 'draft', 'adopted'].map((st) => (
              <button
                key={st}
                onClick={() => setSelectedStatus(st)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                  selectedStatus === st
                    ? 'bg-orbit-ink text-orbit-snow shadow-sm dark:bg-orbit-snow dark:text-orbit-ink'
                    : 'border border-orbit-border bg-orbit-surface text-(--text-secondary) hover:bg-orbit-surface2'
                }`}
              >
                {st === '' ? '全部状态' : st === 'adopted' ? '已采纳' : '草稿建议'}
              </button>
            ))}
          </div>
        }
      />

      {list.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="选品策略分布"
            variant="stacked"
            unit="次"
            data={[
              { name: '气象主导', value: list.filter((r) => r.strategy === 'weather_led').length },
              { name: '趋势主导', value: list.filter((r) => r.strategy !== 'weather_led').length },
            ]}
            caliber={[{ label: '口径', value: '当前页选品推演按生成策略统计' }]}
          />
          <ComparisonBars
            title="推荐商品数 Top 10 推演"
            subtitle="按推荐商品数量排序"
            data={[...list]
              .sort((a, b) => b.item_count - a.item_count)
              .slice(0, 10)
              .map((r) => ({ name: r.recommendation_no, item_count: r.item_count }))}
            categoryKey="name"
            series={[{ key: 'item_count', label: '推荐商品数' }]}
            height={240}
            caliber={[{ label: '口径', value: '单次选品推演推荐商品数' }]}
          />
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-orbit-border bg-orbit-surface p-12 text-center text-sm text-(--text-muted)">
          正在加载选品历史记录...
        </div>
      ) : (
        <DataTable
          data={list}
          searchPlaceholder="搜索推演单号、类目或城市..."
          compact
          facetedFilters={[
            { id: 'strategy', title: '生成策略', getValue: (r) => (r.strategy === 'weather_led' ? '气象主导' : '趋势主导') },
            { id: 'status', title: '状态', getValue: (r) => (r.status === 'adopted' ? '已采纳' : '草稿') },
          ]}
          emptyTitle="暂无选品推荐记录"
          emptyDescription="前往 AI 选品台生成选品建议后，可在此追溯算法因子与转化表现"
          columns={
            [
              {
                accessorKey: 'recommendation_no',
                header: '推演单号',
                cell: ({ row }) => (
                  <span className="font-mono font-semibold text-(--text-primary)">
                    {row.original.recommendation_no}
                  </span>
                ),
              },
              {
                accessorKey: 'category_name',
                header: '类目',
                cell: ({ row }) => <span className="font-medium">{row.original.category_name}</span>,
              },
              {
                accessorKey: 'city',
                header: '目标城市',
              },
              {
                id: 'strategy',
                accessorFn: (r) => (r.strategy === 'weather_led' ? '气象主导' : '趋势主导'),
                header: '生成策略',
                cell: ({ row }) => (
                  <Badge variant={row.original.strategy === 'weather_led' ? 'danger' : 'info'}>
                    {row.original.strategy === 'weather_led' ? '气象主导' : '趋势主导'}
                  </Badge>
                ),
              },
              {
                accessorKey: 'item_count',
                header: '推荐商品数',
                meta: { align: 'right' },
                cell: ({ row }) => `${row.original.item_count} 款`,
              },
              {
                id: 'status',
                accessorFn: (r) => (r.status === 'adopted' ? '已采纳' : '草稿'),
                header: '采纳状态',
                cell: ({ row }) => (
                  <Badge variant={row.original.status === 'adopted' ? 'success' : 'neutral'} dot>
                    {row.original.status === 'adopted' ? '已采纳' : '草稿'}
                  </Badge>
                ),
              },
              {
                accessorKey: 'created_at',
                header: '运行时间',
                cell: ({ row }) => (
                  <span className="font-mono text-[11px] text-(--text-muted)">
                    {new Date(row.original.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
                  </span>
                ),
              },
              {
                id: 'actions',
                header: '操作',
                meta: { align: 'right' },
                cell: ({ row }) => (
                  <div className="inline-flex items-center gap-1.5">
                    <Button variant="secondary" size="sm" onClick={() => viewDetail(row.original.id)}>
                      明细与证据
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => navigate('/ops/session-products')}>
                      排品承接
                    </Button>
                  </div>
                ),
              },
            ] satisfies ColumnDef<RecommendationRecord>[]
          }
        />
      )}

      {/* 明细弹窗 */}
      {activeDetail && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-orbit-surface rounded-xl max-w-3xl w-full max-h-[85vh] overflow-y-auto p-6 shadow-sm border border-orbit-border dark:border-orbit-border space-y-4">
            <div className="flex items-center justify-between border-b border-orbit-border dark:border-orbit-border pb-3">
              <div>
                <h3 className="font-bold text-(--text-primary) dark:text-(--text-primary) flex items-center gap-2">
                  选品建议详情 · {activeDetail.recommendation_no}
                </h3>
                <p className="text-xs text-(--text-muted) mt-0.5">
                  类目: {activeDetail.category_name} · 城市: {activeDetail.city} · 策略: {activeDetail.strategy}
                </p>
              </div>
              <button
                onClick={() => setActiveDetail(null)}
                className="p-1 rounded-lg hover:bg-orbit-surface2 text-(--text-muted)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 推荐 SKU 明细 */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold text-(--text-muted) uppercase">推荐货盘列表</h4>
              <div className="space-y-2">
                {activeDetail.items?.map((it: any) => (
                  <div
                    key={it.id}
                    className="p-3 bg-orbit-surface2 dark:bg-orbit-surface rounded-lg border border-orbit-border dark:border-orbit-border flex items-center justify-between gap-4 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-orbit-primary/15 text-orbit-primary text-[10px] font-bold flex items-center justify-center">
                          {it.rank_no}
                        </span>
                        <span className="font-semibold text-(--text-primary) dark:text-(--text-primary)">
                          {it.suggested_name}
                        </span>
                      </div>
                      <p className="text-(--text-muted) mt-1 pl-7">{it.reason}</p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-bold text-status-danger dark:text-status-danger">
                        ¥{parseFloat(it.suggested_price).toFixed(2)}
                      </div>
                      <div className="text-[11px] text-status-success font-semibold">
                        评分: {it.match_score}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end pt-3 border-t border-orbit-border dark:border-orbit-border">
              <button
                onClick={() => setActiveDetail(null)}
                className="px-4 py-2 border border-orbit-border dark:border-orbit-border rounded-lg text-xs font-medium text-(--text-primary)"
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
