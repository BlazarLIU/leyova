import { useEffect, useState, useRef } from 'react'
import { motion } from 'framer-motion'
import type { ColumnDef } from '@tanstack/react-table'
import {
  Layers,
  RefreshCw,
  UploadCloud,
  FileCheck2,
  Check,
  X,
  Eye,
  ExternalLink,
  ShieldCheck,
  Key,
  Globe2,
  Lock,
  CheckCircle2,
} from 'lucide-react'
import { Card, CardHeader, CardBody } from '@/components/ui/Card'
import { Badge } from '@/components/ui/Badge'
import { FunnelChart, ComparisonBars } from '@/components/charts'
import { Button } from '@/components/ui/Button'
import { PageHeader } from '@/components/ui/PageHeader'
import { DataTable } from '@/components/ui/DataTable'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { usePlatform } from '@/hooks/usePlatform'
import { EntityAliasPanel } from '@/components/data/EntityAliasPanel'
import { useCopilotPageContext } from '@/contexts/CopilotContext'

const fadeIn = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.35 },
}

// ── 批次与数据成熟度状态机 Badge ──
function MaturityBadge({ status }: { status?: string }) {
  switch (status) {
    case 'FINAL':
      return <Badge variant="success" dot>FINAL 最终正式</Badge>
    case 'PROVISIONAL':
      return <Badge variant="info" dot>PROVISIONAL 暂定待核</Badge>
    case 'BLOCKED':
      return <Badge variant="danger" dot>BLOCKED 致命阻断</Badge>
    case 'PARTIAL':
      return <Badge variant="warning" dot>PARTIAL 部分发布</Badge>
    case 'SUPERSEDED':
      return <Badge variant="neutral">SUPERSEDED 已冲正</Badge>
    case 'PROCESSING':
    default:
      return <Badge variant="neutral" dot>PROCESSING 清洗中</Badge>
  }
}

// ── 严重等级 Badge ──
function SeverityBadge({ severity }: { severity?: string }) {
  switch (severity) {
    case 'P0':
      return <Badge variant="danger">P0 致命阻断</Badge>
    case 'P1':
      return <Badge variant="warning">P1 严重待审</Badge>
    case 'P2':
      return <Badge variant="info">P2 一般告警</Badge>
    default:
      return <Badge variant="neutral">P3 提示</Badge>
  }
}

// ── 成熟度状态中文文案（用于分面筛选）──
const MATURITY_LABELS: Record<string, string> = {
  FINAL: 'FINAL 最终正式',
  PROVISIONAL: 'PROVISIONAL 暂定待核',
  BLOCKED: 'BLOCKED 致命阻断',
  PARTIAL: 'PARTIAL 部分发布',
  SUPERSEDED: 'SUPERSEDED 已冲正',
  PROCESSING: 'PROCESSING 清洗中',
}

export interface QualityGateRule {
  ruleCode: string
  ruleName: string
  passed: boolean
  severity: 'warning' | 'error' | 'fatal'
  tolerance?: string
  actualMetric: any
  message: string
}

export interface BatchQualityReport {
  batchId: number
  batchNo: string
  totalRulesChecked: number
  passedCount: number
  failedCount: number
  isReadyForPublish: boolean
  results: QualityGateRule[]
}

export function DataQualityPage() {
  const { currentPlatform } = usePlatform()
  const [activeTab, setActiveTab] = useState<'batches' | 'workbench' | 'reconciliation' | 'platforms' | 'ingest' | 'aliases'>('batches')
  const [batches, setBatches] = useState<any[]>([])
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)

  // 8 条 SQL 质量门禁状态
  const [qualityReport, setQualityReport] = useState<BatchQualityReport | null>(null)
  const [runningGates, setRunningGates] = useState(false)
  const [jobNotice, setJobNotice] = useState<string | null>(null)

  // 审核工作台状态
  const [issues, setIssues] = useState<any[]>([])
  const [selectedIssue, setSelectedIssue] = useState<any | null>(null)
  const [fixedAmount, setFixedAmount] = useState<string>('')
  const [resolveReason, setResolveReason] = useState<string>('')
  const [submittingResolve, setSubmittingResolve] = useState(false)

  // 对账与发布状态
  const [controlRowCount, setControlRowCount] = useState<string>('1')
  const [controlAmount, setControlAmount] = useState<string>('399.00')
  const [reconResults, setReconResults] = useState<any[]>([])
  const [publishing, setPublishing] = useState(false)
  const [publishMessage, setPublishMessage] = useState<string | null>(null)

  // 核心电商平台 API 规范（抖音 / 快手 / 视频号）
  const [platformSpecs, setPlatformSpecs] = useState<any[]>([])

  // 手工上传与 API 触发
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploadPlatform, setUploadPlatform] = useState(() => currentPlatform?.platform_code || 'douyin')
  const [uploadStatusMsg, setUploadStatusMsg] = useState<string | null>(null)
  const [syncingApi, setSyncingApi] = useState(false)

  // 监听顶栏平台切换
  useEffect(() => {
    if (currentPlatform?.platform_code) {
      setUploadPlatform(currentPlatform.platform_code)
    }
  }, [currentPlatform?.platform_code])

  useCopilotPageContext({
    domain: 'data_quality',
    label: '数据导入与质量核验',
    contextLabel: `当前页签：${activeTab}`,
    summary: `近期数据批次 ${batches.length} 条，当前平台：${currentPlatform?.platform_name || '全平台'}`,
    quickPrompts: [
      '最近有哪些失败或阻断的数据导入批次？原因是什么？',
      '汇总各平台近期数据导入覆盖情况与行数',
      '为什么部分批次停留在待核或部分发布状态？',
    ],
  })

  // 刷新批次列表
  const fetchBatches = async () => {
    try {
      setLoading(true)
      const res: any = await api.get('/governance/batches')
      const list = Array.isArray(res?.data?.list) ? res.data.list : Array.isArray(res?.list) ? res.list : Array.isArray(res) ? res : []
      setBatches(list)
      if (list.length > 0 && !selectedBatchId) {
        setSelectedBatchId(list[0].id)
      }
    } catch (err: any) {
      console.error('Failed to fetch batches:', err)
      setBatches([])
    } finally {
      setLoading(false)
    }
  }

  // 刷新选定批次的异常列表 (四屏同显)
  const fetchIssues = async (batchId: number) => {
    try {
      const res: any = await api.get(`/governance/batches/${batchId}/issues`)
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []
      setIssues(list)
      if (list.length > 0) {
        setSelectedIssue(list[0])
        setFixedAmount(String(list[0].comparison?.cleaned?.fieldValue || ''))
      } else {
        setSelectedIssue(null)
      }
    } catch (err: any) {
      console.error('Failed to fetch issues:', err)
      setIssues([])
    }
  }

  // 获取核心电商平台规范
  const fetchPlatformSpecs = async () => {
    try {
      const res: any = await api.get('/governance/platforms/specs')
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : []
      setPlatformSpecs(list)
    } catch (err: any) {
      console.error('Failed to fetch platform specs:', err)
      setPlatformSpecs([])
    }
  }

  useEffect(() => {
    fetchBatches()
    fetchPlatformSpecs()
  }, [])

  useEffect(() => {
    if (selectedBatchId) {
      fetchIssues(selectedBatchId)
    }
  }, [selectedBatchId])

  // 处理审核确认
  const handleResolveIssue = async (decision: 'CONFIRM_FIX' | 'REJECT' | 'OVERRIDE_ALLOW') => {
    if (!selectedIssue) return
    try {
      setSubmittingResolve(true)
      await api.post(`/governance/issues/${selectedIssue.id}/resolve`, {
        decision,
        reason: resolveReason || '运营人工确认核实',
        fixedValues: fixedAmount ? { paidAmount: Number(fixedAmount) } : undefined,
      })

      // 重新执行独立质量校验
      await api.post(`/governance/batches/${selectedBatchId}/validate`, {})
      await fetchBatches()
      if (selectedBatchId) {
        await fetchIssues(selectedBatchId)
        // 若已有报告则自动重跑门禁
        if (qualityReport) {
          await handleRunQualityGates(selectedBatchId)
        }
      }
      setResolveReason('')
    } catch (err: any) {
      alert(`处理失败: ${err.message}`)
    } finally {
      setSubmittingResolve(false)
    }
  }

  // 执行 8 条 SQL 质量门禁集合断言（原地即时出报告，不跳转运维队列）
  const handleRunQualityGates = async (batchId: number) => {
    try {
      setRunningGates(true)
      setJobNotice(null)
      const res = await api.post<BatchQualityReport>(`/governance/batches/${batchId}/run-quality-gates`, {})
      setQualityReport(res)
      if (res) {
        setJobNotice(
          `✅ 批次 #${batchId} 质量门禁校验完成：通过 ${res.passedCount} 项，拦截 ${res.failedCount} 项（${res.isReadyForPublish ? '准入发布' : '需处理阻断项'}）`
        )
      }
      await fetchBatches()
    } catch (err: any) {
      alert(`运行质量门禁失败: ${err.message}`)
    } finally {
      setRunningGates(false)
    }
  }

  // 执行多层对账
  const handleReconcile = async () => {
    if (!selectedBatchId) return
    try {
      const res: any = await api.post(`/governance/batches/${selectedBatchId}/reconcile`, {
        expectedRowCount: controlRowCount ? parseInt(controlRowCount) : undefined,
        expectedTotalAmount: controlAmount ? parseFloat(controlAmount) : undefined,
      })
      setReconResults(res?.data ?? res ?? [])
      await fetchBatches()
    } catch (err: any) {
      alert(`对账失败: ${err.message}`)
    }
  }

  // 执行原子发布
  const handlePublish = async () => {
    if (!selectedBatchId) return
    try {
      setPublishing(true)
      setPublishMessage(null)
      const res: any = await api.post(`/governance/batches/${selectedBatchId}/publish`, {})
      setPublishMessage(`✅ 发布成功！已安全原子写入 ${res.data?.recordsPublished ?? 1} 条规范订单记录，状态推进为 FINAL！`)
      await fetchBatches()
    } catch (err: any) {
      setPublishMessage(`❌ ${err.message}`)
    } finally {
      setPublishing(false)
    }
  }

  // 触发 Client 1: 官方 API 同步
  const handleTriggerApiSync = async () => {
    try {
      setSyncingApi(true)
      setUploadStatusMsg(null)
      const res: any = await api.post('/governance/ingest/api', {
        platformCode: uploadPlatform,
        shopId: 1,
        datasetType: 'orders',
      })
      setUploadStatusMsg(`✅ 官方 API 增量拉取成功！批次号: ${res.data?.batchNo}，拉取行数: ${res.data?.recordsCount}`)
      await fetchBatches()
    } catch (err: any) {
      setUploadStatusMsg(`❌ 同步失败: ${err.message}`)
    } finally {
      setSyncingApi(false)
    }
  }

  // 触发 Client 2: 手动文件上传
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    const formData = new FormData()
    formData.append('file', file)
    formData.append('platformCode', uploadPlatform)
    formData.append('shopId', '1')
    formData.append('datasetType', 'orders')

    try {
      setUploadStatusMsg('⏳ 正在上传并计算 SHA-256 哈希、执行流式解析与独立校验...')
      const res: any = await fetch('/api/v1/governance/ingest/file', {
        method: 'POST',
        body: formData,
      }).then((r) => r.json())

      if (res.success) {
        setUploadStatusMsg(`✅ 文件导入成功！批次: ${res.data?.batchNo}，解析原始行数: ${res.data?.parsedRowsCount}`)
        await fetchBatches()
      } else {
        setUploadStatusMsg(`❌ ${res.message || '上传处理失败'}`)
      }
    } catch (err: any) {
      setUploadStatusMsg(`❌ 上传失败: ${err.message}`)
    }
  }

  const selectedBatch = batches.find((b) => b.id === selectedBatchId)

  // 批次列表列定义：全量数据交由 DataTable 做搜索 / 分面 / 排序 / 分页
  const batchColumns: ColumnDef<any>[] = [
    {
      accessorKey: 'batch_no',
      header: '批次号 / 时间',
      cell: ({ row }) => (
        <div className="min-w-45">
          <div className="font-mono text-xs font-semibold text-(--text-secondary)">{row.original.batch_no}</div>
          <div className="text-[10px] text-(--text-muted)">
            {row.original.created_at
              ? new Date(row.original.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
              : '—'}
          </div>
        </div>
      ),
    },
    {
      accessorKey: 'source_platform',
      header: '平台 / 店铺',
      cell: ({ row }) => (
        <div className="min-w-30">
          <span className="font-semibold uppercase text-(--text-secondary)">{row.original.source_platform}</span>
          <span className="ml-1.5 text-(--text-muted)">({row.original.shop_name || '默认店铺'})</span>
        </div>
      ),
    },
    {
      accessorKey: 'source_channel',
      header: '接入通道',
      cell: ({ getValue }) =>
        getValue() === 'api' ? (
          <span className="font-mono text-status-info">OpenAPI 增量</span>
        ) : (
          <span className="font-mono text-status-warning">报表手动上传</span>
        ),
    },
    {
      accessorKey: 'total_raw_rows',
      header: '原始行 (Raw)',
      meta: { align: 'right' },
      cell: ({ getValue }) => <span className="font-mono text-xs text-(--text-secondary)">{Number(getValue()) || 0}</span>,
    },
    {
      accessorKey: 'clean_candidate_rows',
      header: '候选行 (Clean)',
      meta: { align: 'right' },
      cell: ({ getValue }) => <span className="font-mono text-xs text-(--text-secondary)">{Number(getValue()) || 0}</span>,
    },
    {
      accessorKey: 'published_rows',
      header: '正式入库 (Pub)',
      meta: { align: 'right' },
      cell: ({ getValue }) => <span className="font-mono text-xs font-bold text-status-success">{Number(getValue()) || 0}</span>,
    },
    {
      id: 'issues',
      header: '质量问题 (P0/P1)',
      enableSorting: false,
      cell: ({ row }) => {
        const p0 = Number(row.original.open_p0_count || 0)
        const p1 = Number(row.original.open_p1_count || 0)
        if (p0 > 0) {
          return <span className="rounded bg-orbit-danger/20 px-2 py-0.5 font-bold text-status-danger">{p0} 致命 P0</span>
        }
        if (p1 > 0) {
          return <span className="rounded bg-orbit-warning/20 px-2 py-0.5 font-medium text-status-warning">{p1} 待审 P1</span>
        }
        return <span className="text-(--text-muted)">无异常</span>
      },
    },
    {
      accessorKey: 'status',
      header: '数据成熟度状态',
      cell: ({ getValue }) => <MaturityBadge status={String(getValue())} />,
    },
    {
      id: 'actions',
      header: '快捷操作',
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => {
        const b = row.original
        return (
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="primary"
              size="xs"
              onClick={(e) => {
                e.stopPropagation()
                setSelectedBatchId(b.id)
                setActiveTab('workbench')
                handleRunQualityGates(b.id)
              }}
            >
              门禁断言
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={(e) => {
                e.stopPropagation()
                setSelectedBatchId(b.id)
                setActiveTab('workbench')
              }}
            >
              审核工作台
            </Button>
            <Button
              variant="outline"
              size="xs"
              onClick={(e) => {
                e.stopPropagation()
                setSelectedBatchId(b.id)
                setActiveTab('reconciliation')
              }}
            >
              对账与发布
            </Button>
          </div>
        )
      },
    },
  ]

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-425">
      {/* 顶栏标题 */}
      <PageHeader
        title="数据清洗与质量校验治理中心"
        subtitle="严格遵循规范 V1.0 · 原始数据不覆盖 · 清洗与校验分离 · 规则优于 AI · 结果可追溯 · 入库有闸门"
        actions={
          <Button variant="secondary" size="sm" onClick={fetchBatches} disabled={loading}>
            <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin')} />
            刷新批次
          </Button>
        }
      />

      {/* 顶部 Tab 导航 */}
      <div className="flex border-b border-orbit-border space-x-2">
        <button
          onClick={() => setActiveTab('batches')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'batches'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <Layers className="w-4 h-4" />
          批次大盘与数据成熟度
        </button>
        <button
          onClick={() => setActiveTab('workbench')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'workbench'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <Eye className="w-4 h-4" />
          人工审核工作台 (四屏同显)
          {Number(selectedBatch?.open_p0_count || 0) > 0 && (
            <span className="px-1.5 py-0.5 text-xs bg-orbit-danger/20 text-status-danger rounded-full font-bold">
              {Number(selectedBatch?.open_p0_count || 0)} P0
            </span>
          )}
        </button>
        <button
          onClick={() => setActiveTab('reconciliation')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'reconciliation'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <FileCheck2 className="w-4 h-4" />
          对账中心与原子发布闸门
        </button>
        <button
          onClick={() => setActiveTab('platforms')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'platforms'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <Globe2 className="w-4 h-4" />
          平台 API 技术规范（抖/快/微）
        </button>
        <button
          onClick={() => setActiveTab('ingest')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'ingest'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <UploadCloud className="w-4 h-4" />
          双轨数据接入测试 (API / 手工文件)
        </button>
        <button
          onClick={() => setActiveTab('aliases')}
          className={cn(
            'px-4 py-2.5 text-sm font-medium border-b-2 transition-colors flex items-center gap-2',
            activeTab === 'aliases'
              ? 'border-orbit-primary text-orbit-primary'
              : 'border-transparent text-(--text-muted) hover:text-(--text-primary)'
          )}
        >
          <Key className="w-4 h-4" />
          实体别名与字段映射
        </button>
      </div>

      {/* ── TAB 1: 批次大盘与数据成熟度 ── */}
      {activeTab === 'batches' && (
        <motion.div {...fadeIn} className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
            <Card className="bg-orbit-surface p-4 border border-orbit-border">
              <p className="text-xs text-(--text-muted)">接入总批次数</p>
              <p className="text-2xl font-bold text-(--text-primary) mt-1">{batches.length}</p>
            </Card>
            <Card className="bg-orbit-surface p-4 border border-orbit-border">
              <p className="text-xs text-(--text-muted)">不可变原始行总数 (Raw)</p>
              <p className="text-2xl font-bold text-status-info mt-1">
                {batches.reduce((s, b) => s + (b.total_raw_rows || 0), 0).toLocaleString()}
              </p>
            </Card>
            <Card className="bg-orbit-surface p-4 border border-orbit-border">
              <p className="text-xs text-(--text-muted)">清洗候选总数 (Candidate)</p>
              <p className="text-2xl font-bold text-orbit-primary mt-1">
                {batches.reduce((s, b) => s + (b.clean_candidate_rows || 0), 0).toLocaleString()}
              </p>
            </Card>
            <Card className="bg-orbit-surface p-4 border border-orbit-border">
              <p className="text-xs text-(--text-muted)">正式入库发布总数 (Final)</p>
              <p className="text-2xl font-bold text-status-success mt-1">
                {batches.reduce((s, b) => s + (b.published_rows || 0), 0).toLocaleString()}
              </p>
            </Card>
            <Card className="bg-orbit-surface p-4 border border-orbit-border">
              <p className="text-xs text-(--text-muted)">待处理 P0/P1 异常阻断</p>
              <p className="text-2xl font-bold text-status-danger mt-1">
                {batches.reduce((s, b) => s + (Number(b.open_p0_count) || 0), 0)} 个
              </p>
            </Card>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <FunnelChart
              title="数据成熟度漏斗（Raw → Candidate → Final）"
              subtitle="原始行 → 清洗候选 → 正式入库"
              levels={[
                { name: '原始行 Raw', count: batches.reduce((s, b) => s + (Number(b.total_raw_rows) || 0), 0) },
                { name: '清洗候选 Clean', count: batches.reduce((s, b) => s + (Number(b.clean_candidate_rows) || 0), 0) },
                { name: '正式入库 Final', count: batches.reduce((s, b) => s + (Number(b.published_rows) || 0), 0) },
              ]}
              caliber={[{ label: '口径', value: '原始数据不覆盖 · 清洗与校验分离' }]}
              gateBlocked={batches.length === 0}
              gateMessage="暂无导入批次，无法计算数据成熟度漏斗。"
            />
            <ComparisonBars
              title="各批次入库量对比"
              subtitle="最近批次原始行与正式入库行"
              data={batches.slice(0, 10).map((b) => ({
                name: b.batch_no || `#${b.id}`,
                raw: Number(b.total_raw_rows) || 0,
                published: Number(b.published_rows) || 0,
              }))}
              categoryKey="name"
              series={[
                { key: 'raw', label: '原始行' },
                { key: 'published', label: '正式入库' },
              ]}
              height={260}
              caliber={[{ label: '口径', value: '按批次汇总行数' }]}
            />
          </div>

          <DataTable<any>
            data={batches}
            columns={batchColumns}
            searchPlaceholder="搜索批次号 / 平台 / 店铺..."
            defaultPageSize={10}
            emptyTitle="暂无导入批次"
            emptyDescription="通过「双轨数据接入」上传或同步一批原始数据"
            onRowClick={(b) => setSelectedBatchId(b.id)}
            getRowClassName={(b) => (selectedBatchId === b.id ? 'bg-orbit-primary/5' : '')}
            toolbarLeft={
              <span className="text-sm font-semibold text-(--text-secondary)">导入批次与数据成熟度状态机</span>
            }
            facetedFilters={[
              { id: 'platform', title: '平台', getValue: (b) => b.source_platform },
              { id: 'status', title: '成熟度', getValue: (b) => MATURITY_LABELS[b.status] ?? b.status },
            ]}
          />
        </motion.div>
      )}

      {/* ── TAB 2: 人工审核工作台 (Review Workbench · 四屏同显) ── */}
      {activeTab === 'workbench' && (
        <motion.div {...fadeIn} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between bg-orbit-surface p-4 rounded-xl border border-orbit-border gap-3">
            <div className="flex items-center gap-3">
              <span className="text-sm text-(--text-muted)">当前审核批次:</span>
              <select
                value={selectedBatchId || ''}
                onChange={(e) => setSelectedBatchId(Number(e.target.value))}
                className="bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-1.5 text-xs text-(--text-secondary)"
              >
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batch_no} ({b.source_platform} · {b.status})
                  </option>
                ))}
              </select>
              <span className="text-xs text-(--text-muted)">
                检出 <span className="font-bold text-status-danger">{issues.length}</span> 个待审核异常
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="xs"
                loading={runningGates}
                disabled={!selectedBatchId}
                onClick={() => selectedBatchId && handleRunQualityGates(selectedBatchId)}
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
              >
                即时执行 8 质量门禁断言
              </Button>
            </div>
          </div>

          {jobNotice && (
            <div className="p-3 bg-orbit-success/10 border border-orbit-success/30 rounded-xl text-xs text-status-success flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-status-success shrink-0" />
                <span>{jobNotice}</span>
              </div>
              <button
                onClick={() => setJobNotice(null)}
                className="text-(--text-muted) hover:text-(--text-primary) text-xs px-1"
              >
                ✕
              </button>
            </div>
          )}

          {qualityReport && (
            <Card className="border border-orbit-border bg-orbit-surface/90">
              <CardHeader className="flex flex-wrap items-center justify-between gap-3 border-b border-orbit-border pb-3">
                <div className="flex items-center gap-3">
                  <ShieldCheck className="w-5 h-5 text-status-success" />
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-(--text-primary)">
                        批次 {qualityReport.batchNo} · SQL 质量门禁全量断言报告
                      </span>
                      {qualityReport.isReadyForPublish ? (
                        <Badge variant="success">✅ 准入发布 (Ready For Publish)</Badge>
                      ) : (
                        <Badge variant="danger">❌ 阻断发布 (Gate Blocked)</Badge>
                      )}
                    </div>
                    <p className="text-xs text-(--text-muted) mt-0.5">
                      全规则集合式秒级 SQL 校验：通过 {qualityReport.passedCount} 项 / 拦截 {qualityReport.failedCount} 项 / 总计 8 门禁
                    </p>
                  </div>
                </div>
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setQualityReport(null)}
                >
                  收起报告
                </Button>
              </CardHeader>
              <CardBody className="p-4">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
                  {(qualityReport.results || []).map((r) => (
                    <div
                      key={r.ruleCode}
                      className={cn(
                        'p-3 rounded-lg border text-xs space-y-1.5 transition-colors',
                        r.passed
                          ? 'bg-orbit-success/5 border-orbit-success/20'
                          : r.severity === 'fatal'
                            ? 'bg-orbit-danger/10 border-orbit-danger/30'
                            : 'bg-orbit-warning/10 border-orbit-warning/30'
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-(--text-secondary)">{r.ruleName}</span>
                        {r.passed ? (
                          <Badge variant="success">通过</Badge>
                        ) : (
                          <Badge variant={r.severity === 'fatal' ? 'danger' : 'warning'}>
                            {r.severity.toUpperCase()}
                          </Badge>
                        )}
                      </div>
                      <p className="font-mono text-[11px] text-(--text-muted)">{r.ruleCode}</p>
                      <p className={cn('text-xs font-medium', r.passed ? 'text-(--text-secondary)' : 'text-status-danger')}>
                        {r.message}
                      </p>
                      {r.tolerance && (
                        <p className="text-[10px] text-(--text-muted)">容差基准: {r.tolerance}</p>
                      )}
                    </div>
                  ))}
                </div>
              </CardBody>
            </Card>
          )}

          <div className="grid grid-cols-12 gap-6">
            {/* 左侧异常列表 */}
            <div className="col-span-4 space-y-3">
              <Card>
                <CardHeader title="待处理质量问题队列" subtitle="点击查看四屏同显对比与规则证据" />
                <CardBody className="p-3 max-h-162.5 overflow-y-auto space-y-2">
                  {issues.length === 0 ? (
                    <div className="py-12 text-center text-(--text-muted) text-xs">
                      🎉 本批次暂无未处理质量异常，全部规则均已通过！
                    </div>
                  ) : (
                    issues.map((item) => (
                      <div
                        key={item.id}
                        onClick={() => {
                          setSelectedIssue(item)
                          setFixedAmount(String(item.comparison?.cleaned?.fieldValue || ''))
                        }}
                        className={cn(
                          'p-3 rounded-lg border text-xs cursor-pointer transition-colors space-y-1.5',
                          selectedIssue?.id === item.id
                            ? 'bg-orbit-primary/10 border-orbit-primary text-(--text-primary)'
                            : 'bg-orbit-surface2/50 border-orbit-border hover:border-orbit-border2 text-(--text-secondary)'
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-(--text-secondary)">{item.ruleId}</span>
                          <SeverityBadge severity={item.severity} />
                        </div>
                        <p className="text-(--text-secondary) font-medium line-clamp-2">{item.issueMessage}</p>
                        <div className="flex items-center justify-between text-[11px] text-(--text-muted) font-mono">
                          <span>键: {item.sourceBusinessKey || '单条记录'}</span>
                          <span>{item.status}</span>
                        </div>
                      </div>
                    ))
                  )}
                </CardBody>
              </Card>
            </div>

            {/* 右侧四屏同显区域 */}
            <div className="col-span-8 space-y-4">
              {selectedIssue ? (
                <>
                  <div className="grid grid-cols-2 gap-4">
                    {/* 屏幕 1: 原始数据 (Raw) */}
                    <Card className="border border-orbit-border">
                      <CardHeader title="1. 原始文件/报文值 (Raw)" subtitle={`第 ${selectedIssue.comparison?.raw?.rowNo || 1} 行`} />
                      <CardBody className="p-4 bg-orbit-surface2/40 rounded-b-xl space-y-2 font-mono text-xs">
                        <div className="text-(--text-muted)">原始字段值:</div>
                        <div className="p-2.5 bg-orbit-surface rounded border border-orbit-border text-status-warning break-all">
                          {selectedIssue.comparison?.raw?.fieldValue || '空值 (NULL)'}
                        </div>
                        <div className="text-(--text-muted) mt-2">完整原始行 JSON:</div>
                        <pre className="p-2 bg-orbit-surface rounded border border-orbit-border text-[11px] text-(--text-muted) max-h-36 overflow-auto">
                          {JSON.stringify(selectedIssue.comparison?.raw?.payload, null, 2)}
                        </pre>
                      </CardBody>
                    </Card>

                    {/* 屏幕 2: 清洗候选 (Clean Candidate) */}
                    <Card className="border border-orbit-border">
                      <CardHeader title="2. 清洗标准化候选 (Clean)" subtitle={selectedIssue.comparison?.cleaned?.status} />
                      <CardBody className="p-4 bg-orbit-surface2/40 rounded-b-xl space-y-2 font-mono text-xs">
                        <div className="text-(--text-muted)">清洗输出值:</div>
                        <div className="p-2.5 bg-orbit-surface rounded border border-orbit-border text-status-info break-all">
                          {selectedIssue.comparison?.cleaned?.fieldValue ?? '隔离'}
                        </div>
                        <div className="text-(--text-muted) mt-2">隔离原因:</div>
                        <div className="p-2 bg-orbit-danger/10 rounded border border-orbit-danger/20 text-status-danger text-[11px]">
                          {selectedIssue.comparison?.cleaned?.quarantineReason || '触发独立校验规则阻断'}
                        </div>
                      </CardBody>
                    </Card>

                    {/* 屏幕 3: 关联主档候选 (Master Sku / Entity) */}
                    <Card className="border border-orbit-border">
                      <CardHeader title="3. 主数据实体解析 (Entity Resolver)" subtitle="内部商品 / SKU 映射" />
                      <CardBody className="p-4 bg-orbit-surface2/40 rounded-b-xl space-y-2 text-xs">
                        <div className="flex justify-between py-1 border-b border-orbit-border/50">
                          <span className="text-(--text-muted)">平台外部 SKU:</span>
                          <span className="font-mono text-(--text-secondary)">
                            {selectedIssue.comparison?.cleaned?.payload?._platform_sku_id || '未知'}
                          </span>
                        </div>
                        <div className="flex justify-between py-1 border-b border-orbit-border/50">
                          <span className="text-(--text-muted)">内部系统关联主键:</span>
                          <span className="font-mono text-status-success">
                            {selectedIssue.comparison?.cleaned?.payload?._internal_sku_id || '未关联 (需人工映射)'}
                          </span>
                        </div>
                        <div className="p-2 bg-orbit-surface rounded text-[11px] text-(--text-muted)">
                          提示: 若该 SKU 为平台新品，请确认内部关联编码，审核确认后将自动登记至主数据别名库。
                        </div>
                      </CardBody>
                    </Card>

                    {/* 屏幕 4: 校验失败规则证据 (Rule Evidence) */}
                    <Card className="border border-orbit-border">
                      <CardHeader title="4. 失败规则与断言证据 (Rule Evidence)" subtitle={selectedIssue.ruleId} />
                      <CardBody className="p-4 bg-orbit-surface2/40 rounded-b-xl space-y-2 text-xs">
                        <div className="flex items-center gap-2">
                          <SeverityBadge severity={selectedIssue.severity} />
                          <span className="font-mono font-bold text-(--text-secondary)">{selectedIssue.ruleId}</span>
                        </div>
                        <div className="p-2.5 bg-orbit-danger/10 rounded border border-orbit-danger/20 text-status-danger text-xs font-medium">
                          {selectedIssue.issueMessage}
                        </div>
                        <div className="text-(--text-muted) text-[11px]">
                          阻断级别: <span className="text-(--text-secondary) font-bold">{selectedIssue.scope} 级</span> (严禁作为 FINAL 写入正式事实表)
                        </div>
                      </CardBody>
                    </Card>
                  </div>

                  {/* 决策操作区 */}
                  <Card className="border-t-2 border-t-orbit-primary">
                    <CardBody className="p-5 space-y-4">
                      <h4 className="text-sm font-bold text-(--text-secondary) flex items-center gap-2">
                        <Key className="w-4 h-4 text-orbit-primary" />
                        人工审核决策操作台
                      </h4>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label className="text-xs text-(--text-muted) mb-1 block">纠正实付金额 (元):</label>
                          <input
                            value={fixedAmount}
                            onChange={(e) => setFixedAmount(e.target.value)}
                            className="w-full px-3 py-2 bg-orbit-surface2 border border-orbit-border rounded-lg text-xs text-(--text-primary) font-mono outline-none focus:border-orbit-primary"
                            placeholder="如需修改请输入正确金额..."
                          />
                        </div>
                        <div>
                          <label className="text-xs text-(--text-muted) mb-1 block">审核处置原因 (审计必填):</label>
                          <input
                            value={resolveReason}
                            onChange={(e) => setResolveReason(e.target.value)}
                            className="w-full px-3 py-2 bg-orbit-surface2 border border-orbit-border rounded-lg text-xs text-(--text-primary) outline-none focus:border-orbit-primary"
                            placeholder="请输入核实依据，如: 平台后台核对确认为真实数据..."
                          />
                        </div>
                      </div>

                      <div className="flex justify-end gap-3 pt-2">
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={submittingResolve}
                          onClick={() => handleResolveIssue('REJECT')}
                        >
                          <X className="w-4 h-4" />
                          驳回并永久隔离
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={submittingResolve}
                          onClick={() => handleResolveIssue('CONFIRM_FIX')}
                        >
                          <Check className="w-4 h-4" />
                          确认修复并触发重新校验
                        </Button>
                      </div>
                    </CardBody>
                  </Card>
                </>
              ) : (
                <div className="py-24 text-center text-(--text-muted) border border-dashed border-orbit-border rounded-xl">
                  请在左侧选择需要审查的质量异常项
                </div>
              )}
            </div>
          </div>
        </motion.div>
      )}

      {/* ── TAB 3: 对账中心与原子发布闸门 ── */}
      {activeTab === 'reconciliation' && (
        <motion.div {...fadeIn} className="space-y-6">
          <Card>
            <CardHeader
              title="多层对账中心 (Reconciliation Center)"
              subtitle="核对文件层行数、记录层主键数、金额控制总额及分组汇总"
            />
            <CardBody className="p-6 space-y-6">
              <div className="grid grid-cols-3 gap-6 bg-orbit-surface2/40 p-4 rounded-xl border border-orbit-border">
                <div>
                  <label className="text-xs text-(--text-muted) mb-1 block">选择核对批次:</label>
                  <select
                    value={selectedBatchId || ''}
                    onChange={(e) => setSelectedBatchId(Number(e.target.value))}
                    className="w-full bg-orbit-surface border border-orbit-border rounded-lg px-3 py-2 text-xs text-(--text-secondary)"
                  >
                    {batches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.batch_no} ({b.source_platform})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs text-(--text-muted) mb-1 block">平台控制总行数 (Expected Rows):</label>
                  <input
                    value={controlRowCount}
                    onChange={(e) => setControlRowCount(e.target.value)}
                    className="w-full bg-orbit-surface border border-orbit-border rounded-lg px-3 py-2 text-xs text-(--text-secondary) font-mono"
                    placeholder="输入平台报表声明的总行数"
                  />
                </div>
                <div>
                  <label className="text-xs text-(--text-muted) mb-1 block">平台控制总金额 (Expected Amount 元):</label>
                  <input
                    value={controlAmount}
                    onChange={(e) => setControlAmount(e.target.value)}
                    className="w-full bg-orbit-surface border border-orbit-border rounded-lg px-3 py-2 text-xs text-(--text-secondary) font-mono"
                    placeholder="输入平台对账单总金额"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3">
                <Button variant="secondary" size="md" onClick={handleReconcile}>
                  <FileCheck2 className="w-4 h-4" />
                  执行多层对账计算
                </Button>
              </div>

              {/* 对账结果展示 */}
              {reconResults.length > 0 && (
                <div className="border border-orbit-border rounded-xl overflow-hidden">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-orbit-surface2/60 text-(--text-muted) border-b border-orbit-border">
                        <th className="py-2.5 px-4">对账层级</th>
                        <th className="py-2.5 px-4">指标代码</th>
                        <th className="py-2.5 px-4">来源控制基准数</th>
                        <th className="py-2.5 px-4">系统计算实际数</th>
                        <th className="py-2.5 px-4">差额</th>
                        <th className="py-2.5 px-4">对账判定状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-orbit-border font-mono">
                      {reconResults.map((r, i) => (
                        <tr key={i} className="hover:bg-orbit-surface2/30">
                          <td className="py-3 px-4 uppercase">{r.reconcileLevel}</td>
                          <td className="py-3 px-4 font-bold text-(--text-secondary)">{r.metricCode}</td>
                          <td className="py-3 px-4 text-status-info">{r.sourceControlValue}</td>
                          <td className="py-3 px-4 text-(--text-secondary)">{r.systemCalculatedValue}</td>
                          <td className="py-3 px-4 text-status-warning">{r.difference}</td>
                          <td className="py-3 px-4">
                            {r.status === 'MATCHED' ? (
                              <Badge variant="success">MATCHED 完全匹配</Badge>
                            ) : (
                              <Badge variant="danger">MISMATCH_BLOCKED 差额阻断</Badge>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardBody>
          </Card>

          {/* 原子发布闸门卡片 */}
          <Card className="border-t-4 border-t-emerald-500">
            <CardHeader
              title="正式业务层原子发布闸门 (Publishing Gate)"
              subtitle="严格检查校验阻断规则与对账状态；单事务幂等写入规范事实表，支持余额归底分摊与反向冲正"
            />
            <CardBody className="p-6 space-y-4">
              <div className="flex items-center justify-between p-4 bg-orbit-surface2/40 rounded-xl border border-orbit-border">
                <div>
                  <h4 className="text-sm font-bold text-(--text-secondary)">
                    发布目标: 规范事实表 (canonical_orders / canonical_order_items)
                  </h4>
                  <p className="text-xs text-(--text-muted) mt-1">
                    当前批次成熟度: <MaturityBadge status={selectedBatch?.status || 'PROCESSING'} />
                    {Number(selectedBatch?.open_p0_count || 0) > 0 && (
                      <span className="text-status-danger ml-2 font-bold">
                        (⚠️ 存在 {Number(selectedBatch.open_p0_count)} 个未解决的 P0 致命错误，发布闸门将拒绝放行！)
                      </span>
                    )}
                  </p>
                </div>
                <Button
                  variant="primary"
                  size="lg"
                  disabled={publishing || Number(selectedBatch?.open_p0_count || 0) > 0}
                  onClick={handlePublish}
                >
                  <Lock className="w-4 h-4" />
                  {publishing ? '正在原子发布...' : '满足闸门，正式原子发布'}
                </Button>
              </div>

              {publishMessage && (
                <div
                  className={cn(
                    'p-3.5 rounded-lg text-xs font-mono',
                    publishMessage.startsWith('✅')
                      ? 'bg-orbit-success/10 border border-orbit-success/20 text-status-success'
                      : 'bg-orbit-danger/10 border border-orbit-danger/20 text-status-danger'
                  )}
                >
                  {publishMessage}
                </div>
              )}
            </CardBody>
          </Card>
        </motion.div>
      )}

      {/* ── TAB 4: 核心电商平台 API 技术规范 ── */}
      {activeTab === 'platforms' && (
        <motion.div {...fadeIn} className="space-y-6">
          <Card>
            <CardHeader
              title="核心主流电商平台官方 API 技术规范中枢"
              subtitle="严格查阅官方开放平台协议，已落地抖音、快手、视频号认证、签名、限流、订单/售后/投放标准适配器"
            />
            <CardBody className="p-6">
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
                {platformSpecs.map((spec) => (
                  <div
                    key={spec.platformCode}
                    className="p-5 bg-orbit-surface2/40 rounded-xl border border-orbit-border hover:border-orbit-primary/50 transition-colors space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-base font-bold text-(--text-primary)">{spec.platformName}</span>
                      <Badge variant="info">{spec.platformCode}</Badge>
                    </div>

                    <div className="space-y-1.5 text-xs font-mono">
                      <div className="text-(--text-muted)">官方 API 网关:</div>
                      <div className="p-2 bg-orbit-surface rounded border border-orbit-border text-status-info break-all">
                        {spec.gatewayUrl}
                      </div>
                    </div>

                    <div className="pt-2 flex justify-between items-center text-xs">
                      <a
                        href={spec.docUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-orbit-primary hover:underline flex items-center gap-1"
                      >
                        官方开发文档
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                      <span className="text-status-success font-semibold">适配器已就绪</span>
                    </div>
                  </div>
                ))}
              </div>
            </CardBody>
          </Card>
        </motion.div>
      )}

      {/* ── TAB 5: 双轨数据接入测试 ── */}
      {activeTab === 'ingest' && (
        <motion.div {...fadeIn} className="space-y-6">
          <div className="grid grid-cols-2 gap-6">
            {/* 客户类型 1 */}
            <Card className="border border-orbit-border">
              <CardHeader
                title="客户类型 1: 官方 OpenAPI 增量同步"
                subtitle="拥有平台开发者资质或授权 Token 的商家，自动调度拉取原始报文"
              />
              <CardBody className="p-6 space-y-4">
                <div>
                  <label className="text-xs text-(--text-muted) mb-1 block">选择同步平台:</label>
                  <select
                    value={uploadPlatform}
                    onChange={(e) => setUploadPlatform(e.target.value)}
                    className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-2 text-xs text-(--text-secondary)"
                  >
                    <option value="douyin">抖音电商 (抖店开放平台)</option>
                    <option value="kuaishou">快手电商 (快手开放平台)</option>
                    <option value="wechat">微信视频号 (微信小店开放平台)</option>
                  </select>
                </div>
                <div className="p-3 bg-orbit-surface rounded border border-orbit-border text-xs text-(--text-muted)">
                  工作机制：系统读取店铺配置的凭证，调用对应平台的 PlatformAdapter 拉取增量订单与退款事件，API 原始 JSON 完整写入不可变原始层 `raw_records`，并自动触发清洗与独立质量校验。
                </div>
                <Button
                  variant="primary"
                  className="w-full"
                  disabled={syncingApi}
                  onClick={handleTriggerApiSync}
                >
                  <RefreshCw className={cn('w-4 h-4', syncingApi && 'animate-spin')} />
                  {syncingApi ? '正在调用 API 拉取...' : '触发 OpenAPI 增量同步'}
                </Button>
              </CardBody>
            </Card>

            {/* 客户类型 2 */}
            <Card className="border border-orbit-border">
              <CardHeader
                title="客户类型 2: 手动导出报表文件上传"
                subtitle="无 API 开发权限的中小商家，受控上传 Excel / CSV 报表"
              />
              <CardBody className="p-6 space-y-4">
                <div>
                  <label className="text-xs text-(--text-muted) mb-1 block">选择导入所属平台:</label>
                  <select
                    value={uploadPlatform}
                    onChange={(e) => setUploadPlatform(e.target.value)}
                    className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-2 text-xs text-(--text-secondary)"
                  >
                    <option value="douyin">抖音订单导出模板</option>
                    <option value="kuaishou">快手小店导出模板</option>
                    <option value="wechat">视频号小店导出模板</option>
                  </select>
                </div>

                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={handleFileUpload}
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                />

                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="border-2 border-dashed border-orbit-border hover:border-orbit-primary/60 rounded-xl p-8 text-center cursor-pointer transition-colors bg-orbit-surface2/30"
                >
                  <UploadCloud className="w-10 h-10 text-(--text-muted) mx-auto mb-2" />
                  <p className="text-xs font-medium text-(--text-secondary)">点击或拖拽上传 Excel / CSV 报表</p>
                  <p className="text-[11px] text-(--text-muted) mt-1">自动 SHA-256 哈希去重 · 防公式注入转义 · 逐行不可变留痕</p>
                </div>
              </CardBody>
            </Card>
          </div>

          {uploadStatusMsg && (
            <div
              className={cn(
                'p-4 rounded-xl text-xs font-mono',
                uploadStatusMsg.startsWith('✅')
                  ? 'bg-orbit-success/10 border border-orbit-success/20 text-status-success'
                  : uploadStatusMsg.startsWith('⏳')
                    ? 'bg-orbit-info/10 border border-orbit-info/20 text-status-info'
                    : 'bg-orbit-danger/10 border border-orbit-danger/20 text-status-danger'
              )}
            >
              {uploadStatusMsg}
            </div>
          )}
        </motion.div>
      )}

      {/* ── TAB 6: 实体别名与字段映射 ── */}
      {activeTab === 'aliases' && (
        <motion.div {...fadeIn}>
          <EntityAliasPanel />
        </motion.div>
      )}
    </div>
  )
}
