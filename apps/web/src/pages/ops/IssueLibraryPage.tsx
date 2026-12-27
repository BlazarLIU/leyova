import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { api } from '@/services/api'
import { motion } from 'framer-motion'
import { HelpCircle, AlertTriangle, ShoppingBag, Truck, RefreshCw, MessageCircle, Activity, Users, Radio, X, Eye } from 'lucide-react'
import { Card, CardBody } from '@/components/ui/Card'
import { ShareChart, ComparisonBars } from '@/components/charts'
import { Badge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { DataTable } from '@/components/ui/DataTable'
import { cn } from '@/utils/cn'

type IssueCategory = '全部' | '商品问题' | '物流问题' | '售后问题' | '话术问题'

interface IssueItem {
  id: string
  title: string
  category: Exclude<IssueCategory, '全部'>
  solution: string
  occurrenceCount: number
  detailedSolution?: string
}

interface AutoTag {
  id: string
  type: 'anchor' | 'channel'
  title: string
  category: string
  severity: 'high' | 'medium' | 'low'
  targetName: string
  metric: string
  value: string
  threshold: string
  date: string | null
}

// 默认空数据 - 从 API 获取后填充

const categoryIcons: Record<string, React.ComponentType<{ className?: string }>> = {
  '商品问题': ShoppingBag,
  '物流问题': Truck,
  '售后问题': RefreshCw,
  '话术问题': MessageCircle,
}

const categoryColors: Record<string, string> = {
  '商品问题': 'bg-orbit-danger/15 text-status-danger',
  '物流问题': 'bg-orbit-warning/15 text-status-warning',
  '售后问题': 'bg-orbit-info/15 text-orbit-info',
  '话术问题': 'bg-orbit-primary/15 text-orbit-primary',
}

const severityConfig = {
  high: { label: '严重', color: 'bg-orbit-danger/15 text-status-danger border-orbit-danger/20', icon: AlertTriangle },
  medium: { label: '中等', color: 'bg-orbit-warning/15 text-status-warning border-orbit-warning/20', icon: Activity },
  low: { label: '轻微', color: 'bg-orbit-info/15 text-orbit-info border-orbit-info/20', icon: Activity },
}

const typeConfig = {
  anchor: { label: '主播', icon: Users, color: 'text-status-ai' },
  channel: { label: '渠道', icon: Radio, color: 'text-orbit-primary' },
}

export function IssueLibraryPage() {
  const [issues, setIssues] = useState<IssueItem[]>([])
  const [autoTags, setAutoTags] = useState<AutoTag[]>([])
  const [selectedIssue, setSelectedIssue] = useState<IssueItem | null>(null)
  const [converting, setConverting] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  const reload = useCallback(() => {
    // 一次取全量，搜索 / 分类筛选 / 排序交由 DataTable 承担
    api.get<{ issues: IssueItem[]; autoTags: AutoTag[] }>('/api/ops/issue-library')
      .then((res) => {
        setIssues(res.issues && res.issues.length > 0 ? res.issues : [])
        setAutoTags(res.autoTags ?? [])
      })
      .catch(() => {
        setIssues([])
      })
  }, [])

  useEffect(() => { reload() }, [reload])

  // 「自动检测一键转问题」：把检测到的异常固化为可追踪的问题条目
  const convertTagToIssue = async (tag: AutoTag) => {
    setConverting(tag.id)
    try {
      const res = await api.post<{ id: number; occurrenceCount: number; merged: boolean }>('/api/ops/issue-library', {
        title: tag.title,
        category: '其他',
        solution: `针对「${tag.metric} ${tag.value}（阈值 ${tag.threshold}）」制定改进措施并跟进`,
        detailedSolution: `自动检测来源：${tag.type === 'anchor' ? '主播' : '渠道'}维度 · ${tag.targetName}\n指标：${tag.metric}\n实测：${tag.value}\n阈值：${tag.threshold}\n严重度：${tag.severity === 'high' ? '严重' : tag.severity === 'medium' ? '中等' : '轻微'}`,
      })
      setToast(res.merged
        ? `已合并到既有问题（累计 ${res.occurrenceCount} 次）`
        : '已转为问题条目，可指派改进任务')
      reload()
    } catch (e: any) {
      setToast(e?.message || '转换失败')
    } finally {
      setConverting(null)
      setTimeout(() => setToast(''), 3000)
    }
  }

  const columns = useMemo<ColumnDef<IssueItem>[]>(
    () => [
      {
        accessorKey: 'category',
        header: '类别',
        cell: ({ getValue }) => {
          const cat = String(getValue())
          const Icon = categoryIcons[cat]
          return (
            <span className={cn('inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10.5px] font-medium', categoryColors[cat])}>
              {Icon && <Icon className="h-3 w-3" />}
              {cat}
            </span>
          )
        },
      },
      {
        accessorKey: 'title',
        header: '问题',
        cell: ({ row }) => (
          <div className="min-w-50 max-w-95">
            <p className="text-[13px] font-semibold text-(--text-primary)">{row.original.title}</p>
            <p className="mt-0.5 line-clamp-1 text-[11.5px] text-(--text-muted)">{row.original.solution}</p>
          </div>
        ),
      },
      {
        accessorKey: 'solution',
        header: '应对方案',
        cell: ({ row }) => (
          <p className="line-clamp-2 min-w-45 max-w-90 text-[11.5px] leading-relaxed text-(--text-muted)">
            {row.original.detailedSolution || row.original.solution}
          </p>
        ),
      },
      {
        accessorKey: 'occurrenceCount',
        header: '发生次数',
        meta: { align: 'right' },
        cell: ({ getValue }) => (
          <span className="font-mono text-xs font-semibold text-(--text-secondary)">{Number(getValue()) || 0}</span>
        ),
      },
      {
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => (
          <Button variant="ghost" size="xs" onClick={() => setSelectedIssue(row.original)}>
            <Eye className="mr-1 h-3.5 w-3.5" />
            详情
          </Button>
        ),
      },
    ],
    []
  )

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-400">
      <PageHeader title="问题库" subtitle="常见问题应对与自动数据异常检测" />

      {/* 转换结果提示 */}
      {toast && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="rounded-lg border border-orbit-success/30 bg-orbit-success/10 px-3 py-2 text-xs text-status-success"
        >
          {toast}
        </motion.div>
      )}

      {/* Auto-detected issue tags */}
      {issues.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="问题分类分布"
            variant="stacked"
            unit="条"
            data={['商品问题', '物流问题', '售后问题', '话术问题'].map((cat) => ({
              name: cat,
              value: issues.filter((i) => i.category === cat).length,
            }))}
            caliber={[{ label: '口径', value: '问题库条目按类别统计' }]}
          />
          <ComparisonBars
            title="高频问题 Top 10"
            subtitle="按累计出现次数排序"
            data={[...issues]
              .sort((a, b) => b.occurrenceCount - a.occurrenceCount)
              .slice(0, 10)
              .map((i) => ({ name: i.title, occurrenceCount: i.occurrenceCount }))}
            categoryKey="name"
            series={[{ key: 'occurrenceCount', label: '出现次数' }]}
            height={240}
            caliber={[{ label: '口径', value: '问题库累计出现次数' }]}
          />
        </div>
      )}

      {autoTags.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.1 }}
        >
          <Card>
            <CardBody>
              <div className="flex items-center gap-2 mb-4">
                <Activity className="w-4 h-4 text-status-warning" />
                <h2 className="text-sm font-semibold text-(--text-secondary)">自动检测数据异常</h2>
                <span className="text-[10px] text-(--text-muted) bg-orbit-surface2 px-1.5 py-0.5 rounded-full border border-orbit-border">
                  {autoTags.length} 项
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {autoTags.map((tag, i) => {
                  const sev = severityConfig[tag.severity]
                  const typeInfo = typeConfig[tag.type]
                  const SevIcon = sev.icon
                  const TypeIcon = typeInfo.icon
                  return (
                    <motion.div
                      key={tag.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.3, delay: i * 0.03 }}
                      className={cn(
                        'rounded-lg border p-3.5',
                        sev.color,
                        'bg-orbit-surface2/30'
                      )}
                    >
                      <div className="flex items-start justify-between mb-2">
                        <div className="flex items-center gap-1.5">
                          <TypeIcon className={cn('w-3.5 h-3.5', typeInfo.color)} />
                          <span className={cn('text-[10px] font-medium', typeInfo.color)}>{typeInfo.label}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <SevIcon className="w-3 h-3" />
                          <span className="text-[10px] font-medium">{sev.label}</span>
                        </div>
                      </div>
                      <p className="text-sm font-medium text-(--text-secondary) mb-2">{tag.title}</p>
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-(--text-muted)">
                          {tag.metric}: <span className="text-(--text-secondary) font-medium">{tag.value}</span>
                        </span>
                        <span className="text-(--text-primary)">
                          阈值: {tag.threshold}
                        </span>
                      </div>
                      {tag.date && (
                        <p className="text-[10px] text-(--text-primary) mt-2">
                          最近检测: {tag.date}
                        </p>
                      )}
                      <button
                        onClick={() => convertTagToIssue(tag)}
                        disabled={converting === tag.id}
                        className="mt-2.5 w-full px-2 py-1.5 rounded text-[11px] font-medium bg-orbit-primary/15 text-status-brand border border-orbit-primary/30 hover:bg-orbit-primary/25 disabled:opacity-50 transition-colors"
                      >
                        {converting === tag.id ? '转换中…' : '转为问题条目'}
                      </button>
                    </motion.div>
                  )
                })}
              </div>
            </CardBody>
          </Card>
        </motion.div>
      )}

      {/* 问题清单：统一 DataTable（搜索 / 分类分面 / 排序 / 列显隐 / 分页） */}
      <DataTable<IssueItem>
        data={issues}
        columns={columns}
        searchPlaceholder="搜索问题标题或解决方案..."
        defaultPageSize={20}
        emptyTitle="暂无问题记录"
        emptyDescription="未找到匹配的问题，试试调整搜索或分类筛选"
        emptyIcon={<HelpCircle className="h-10 w-10" />}
        facetedFilters={[
          { id: 'category', title: '类别', getValue: (i) => i.category },
        ]}
      />

      {/* 问题详情弹窗 */}
      {selectedIssue && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          onClick={() => setSelectedIssue(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-orbit-border bg-orbit-surface shadow-sm"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-orbit-border px-5 py-4">
              <div className="min-w-0">
                <div className="mb-1.5 flex items-center gap-2">
                  <Badge variant="neutral">{selectedIssue.category}</Badge>
                  <span className="text-[11px] text-(--text-muted)">
                    发生 {selectedIssue.occurrenceCount} 次
                  </span>
                </div>
                <h3 className="text-sm font-semibold text-(--text-primary)">{selectedIssue.title}</h3>
              </div>
              <button
                onClick={() => setSelectedIssue(null)}
                className="rounded-lg p-1.5 text-(--text-muted) transition-colors hover:bg-(--hover-bg) hover:text-(--text-primary)"
                aria-label="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-4 overflow-y-auto p-5">
              <div>
                <p className="mb-1.5 text-[11px] font-medium text-(--text-muted)">应对方案</p>
                <p className="text-[12.5px] leading-relaxed text-(--text-secondary)">{selectedIssue.solution}</p>
              </div>
              {selectedIssue.detailedSolution && (
                <div className="rounded-xl border border-orbit-primary/10 bg-orbit-primary/5 p-3.5">
                  <p className="mb-1.5 text-[11px] font-medium text-status-brand">详细应对步骤</p>
                  <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-(--text-muted)">
                    {selectedIssue.detailedSolution}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}