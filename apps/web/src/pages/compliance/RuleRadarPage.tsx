import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { shanghaiDateOf } from '@/utils/date'
import {
  Shield,
  AlertTriangle,
  RefreshCw,
  Search,
  ExternalLink,
  Plus,
  CheckCircle2,
  Calendar,
  Layers,
  ArrowRight,
  Sparkles,
  Archive,
  LayoutGrid,
  Table2,
} from 'lucide-react'
import { type ColumnDef } from '@tanstack/react-table'
import { api } from '../../services/api'
import { Badge } from '../../components/ui/Badge'
import { Button } from '../../components/ui/Button'
import { Card } from '../../components/ui/Card'
import { DataTable } from '../../components/ui/DataTable'
import { usePlatform } from '../../hooks/usePlatform'
import { useCopilotPageContext } from '../../contexts/CopilotContext'
import { RiskTimeline, ShareChart } from '../../components/charts'

interface RuleMediaAsset {
  url: string
  mimeType?: string
  width?: number
  height?: number
  durationSeconds?: number
}

interface RuleSnapshot {
  id: number
  platform_code: string
  platform_name: string
  external_id: string
  title: string
  category: string
  categories?: string[]
  source_url: string
  published_at: string | null
  effective_at: string | null
  expired_at?: string | null
  fetched_at: string
  fetch_method: string
  risk_level?: string | null
  ai_summary?: string | null
  media_assets?: RuleMediaAsset[]
  content_preview: string
}

interface RuleChange {
  id: number
  snapshot_id: number
  platform_code: string
  platform_name: string
  external_id: string
  change_type: 'new' | 'revised' | 'repealed'
  diff_summary: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  is_read: boolean
  read_at: string | null
  read_by_name: string | null
  rule_title: string
  rule_category: string
  source_url: string
  effective_at: string | null
  created_at: string
  risk_summary: string | null
}

interface ActivityReminder {
  id: number
  platform_code: string
  platform_name: string
  activity_name: string
  activity_type: string
  signup_deadline: string
  activity_start: string | null
  activity_end: string | null
  requirements: string
  status: 'pending' | 'reminded' | 'done' | 'expired'
}

export function RuleRadarPage() {
  const navigate = useNavigate()
  const { currentPlatform } = usePlatform()
  const [activeTab, setActiveTab] = useState<'changes' | 'rules' | 'reminders'>('changes')

  // Stats
  const [unreadCount, setUnreadCount] = useState(0)
  const [criticalUnreadCount, setCriticalUnreadCount] = useState(0)
  const [totalRules, setTotalRules] = useState(0)
  const [archiveStats, setArchiveStats] = useState<{
    active: number
    archived: number
    pendingPurge: number
    nextRetentionAt: string | null
  } | null>(null)

  // Data
  const [changes, setChanges] = useState<RuleChange[]>([])
  const [rules, setRules] = useState<RuleSnapshot[]>([])
  const [reminders, setReminders] = useState<ActivityReminder[]>([])

  // Filters
  const [selectedPlatform, setSelectedPlatform] = useState<string>(() => currentPlatform?.platform_code || 'all')
  const [selectedSeverity, setSelectedSeverity] = useState<string>('all')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  // Loading & Scanning states
  const [loading, setLoading] = useState(true)
  const [scanning, setScanning] = useState(false)
  const [scanMessage, setScanMessage] = useState<string | null>(null)

  // 分角色视图：按当前登录角色决定默认类目与是否可进入待审入库
  const [roleProfile, setRoleProfile] = useState<{ categories: string[]; canReview: boolean } | null>(null)
  const [roleView, setRoleView] = useState('all')
  const [changesViewMode, setChangesViewMode] = useState<'cards' | 'table'>('cards')

  useCopilotPageContext({
    domain: 'compliance',
    label: '平台规则与风控雷达',
    contextLabel: `合规雷达 · ${selectedPlatform === 'all' ? '全平台' : selectedPlatform}`,
    summary: `未读变更 ${unreadCount} 条（高危 ${criticalUnreadCount} 条），现行规则 ${totalRules} 条，筛选视图 ${activeTab}`,
    quickPrompts: ['总结最新高危与极高危平台规则变更', '当前有哪些即将生效的重点合规规则？'],
  })

  useEffect(() => {
    api.get<{ categories: string[]; canReview: boolean }>('/compliance/role-profile')
      .then((profile) => {
        setRoleProfile(profile)
        if (profile.categories.length > 0) setRoleView('mine')
      })
      .catch(() => undefined)
  }, [])

  // Manual entry modal
  const [showManualModal, setShowManualModal] = useState(false)
  const [manualForm, setManualForm] = useState({
    platformCode: currentPlatform?.platform_code || 'douyin',
    externalId: '',
    title: '',
    category: '平台招商与营销',
    sourceUrl: '',
    effectiveAt: '',
    contentText: '',
    severity: 'medium' as 'critical' | 'high' | 'medium' | 'low',
    operationalImpact: '',
  })
  const [manualSubmitting, setManualSubmitting] = useState(false)

  // 监听顶栏平台切换，联动刷新
  useEffect(() => {
    if (currentPlatform?.platform_code) {
      setSelectedPlatform(currentPlatform.platform_code)
      setManualForm((prev) => ({ ...prev, platformCode: currentPlatform.platform_code }))
    }
  }, [currentPlatform?.platform_code])

  // Fetch changes
  const fetchChanges = async () => {
    try {
      const params: Record<string, any> = { pageSize: 50 }
      if (selectedPlatform !== 'all') params.platformCode = selectedPlatform
      if (selectedSeverity !== 'all') params.severity = selectedSeverity
      if (unreadOnly) params.unreadOnly = 'true'
      if (roleView === 'mine') params.mineOnly = 'true'
      else if (roleView === 'script') params.categories = '直播,话术,行为,内容,主播'
      else if (roleView === 'ads') params.categories = '广告,素材,落地页,投放'
      else if (roleView === 'finance') params.categories = '结算,佣金,发票,退款,财务'

      const res = await api.get<{
        total: number
        unreadCount: number
        criticalUnreadCount: number
        items: RuleChange[]
      }>('/compliance/changes', params)

      setChanges(res.items || [])
      setUnreadCount(res.unreadCount || 0)
      setCriticalUnreadCount(res.criticalUnreadCount || 0)
    } catch (err) {
      console.error('Failed to load compliance changes:', err)
    }
  }

  // Fetch rules
  const fetchRules = async () => {
    try {
      const params: Record<string, any> = { pageSize: 50 }
      if (selectedPlatform !== 'all') params.platformCode = selectedPlatform
      if (searchQuery.trim()) params.search = searchQuery.trim()

      const res = await api.get<{
        total: number
        items: RuleSnapshot[]
      }>('/compliance/rules', params)

      setRules(res.items || [])
      setTotalRules(res.total || 0)
    } catch (err) {
      console.error('Failed to load rules:', err)
    }
  }

  // Fetch reminders
  const fetchReminders = async () => {
    try {
      const params: Record<string, any> = {}
      if (selectedPlatform !== 'all') params.platformCode = selectedPlatform
      const res = await api.get<ActivityReminder[]>('/compliance/reminders', params)
      setReminders(res || [])
    } catch (err) {
      console.error('Failed to load reminders:', err)
    }
  }

  const fetchArchiveStats = () =>
    api.get<{ active: number; archived: number; pendingPurge: number; nextRetentionAt: string | null }>(
      '/compliance/archive/stats',
    ).then(setArchiveStats).catch(() => undefined)

  const loadAll = async () => {
    setLoading(true)
    await Promise.all([fetchChanges(), fetchRules(), fetchReminders(), fetchArchiveStats()])
    setLoading(false)
  }

  useEffect(() => {
    loadAll()
  }, [selectedPlatform, selectedSeverity, unreadOnly, roleView])

  // Run on-demand scan
  const handleTriggerScan = async () => {
    setScanning(true)
    setScanMessage(null)
    try {
      const res = await api.post<{
        locked: boolean
        scannedCount: number
        newCount: number
        revisedCount: number
        durationMs: number
      }>('/compliance/scan', {})

      if (!res.locked) {
        setScanMessage('已有合规巡检任务正在后台执行中，请勿重复触发，稍后刷新即可查看最新结果。')
      } else {
        setScanMessage(
          `巡检完成（耗时 ${(res.durationMs / 1000).toFixed(1)}s）：扫描 ${res.scannedCount} 条规则，发现新规 ${res.newCount} 条，规则修订 ${res.revisedCount} 条。`
        )
      }
      await loadAll()
    } catch (err: any) {
      setScanMessage(`巡检失败: ${err.message || '网络异常'}`)
    } finally {
      setScanning(false)
    }
  }

  // Acknowledge change
  const handleAckChange = async (id: number) => {
    try {
      await api.post(`/compliance/changes/${id}/ack`, {})
      setChanges((prev) =>
        prev.map((c) => (c.id === id ? { ...c, is_read: true, read_at: new Date().toISOString() } : c))
      )
      setUnreadCount((prev) => Math.max(0, prev - 1))
    } catch (err) {
      console.error('Failed to ack change:', err)
    }
  }

  // Submit manual rule -> enters /compliance/inbox pending review queue
  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!manualForm.title.trim() || !manualForm.contentText.trim()) return

    setManualSubmitting(true)
    try {
      const created = await api.post<{ id: number; title: string }>('/compliance/inbox', {
        platformCode: manualForm.platformCode,
        externalId: manualForm.externalId || `MANUAL-${Date.now()}`,
        title: manualForm.title.trim(),
        sourceUrl: manualForm.sourceUrl.trim() || 'manual-entry',
        effectiveAt: manualForm.effectiveAt ? new Date(manualForm.effectiveAt).toISOString() : undefined,
        rawContent: manualForm.contentText.trim(),
        aiRiskLevel: manualForm.severity,
        aiCategories: manualForm.category ? [manualForm.category] : [],
        aiSummary: manualForm.operationalImpact.trim() || undefined,
      })

      setShowManualModal(false)
      setManualForm({
        platformCode: currentPlatform?.platform_code || 'douyin',
        externalId: '',
        title: '',
        category: '平台招商与营销',
        sourceUrl: '',
        effectiveAt: '',
        contentText: '',
        severity: 'medium',
        operationalImpact: '',
      })
      setScanMessage(`「${created.title || '手工新规'}」已提交至待审入库队列，请审核确认后进入正式规则库`)
      navigate('/compliance/inbox')
    } catch (err: any) {
      alert(`提交待审失败: ${err.message || '未知错误'}`)
    } finally {
      setManualSubmitting(false)
    }
  }

  const platforms = [
    { code: 'all', name: '全网平台' },
    { code: 'douyin', name: '抖音电商' },
    { code: 'kuaishou', name: '快手电商' },
    { code: 'wechat', name: '视频号小店' },
  ]

  const getSeverityBadge = (severity: string) => {
    switch (severity) {
      case 'critical':
        return <Badge variant="danger" dot>极高危阻断</Badge>
      case 'high':
        return <Badge variant="warning" dot>高危警示</Badge>
      case 'medium':
        return <Badge variant="info">中度合规</Badge>
      default:
        return <Badge variant="neutral">普通参考</Badge>
    }
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto p-6 max-w-400 w-full mx-auto space-y-6">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-orbit-border/50 pb-5">
        <div>
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-orbit-primary/10 border border-orbit-primary/20 text-orbit-primary">
              <Shield className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-orbit-text tracking-tight flex items-center gap-2">
                合规风控雷达
                <span className="text-xs px-2 py-0.5 rounded-full bg-orbit-primary/20 text-orbit-primary font-mono">
                  3x Patrol / Day
                </span>
              </h1>
              <p className="text-sm text-(--text-secondary) mt-1">
                每日 3 次 (09:30 / 13:00 / 18:30) 自动巡检抖音/快手公开规则页（首次需逐页渲染，约 1~3 分钟），后台专属规则与视频号规则支持人工录入与 AI 风险解读
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {roleProfile?.canReview && (
            <Button
              variant="outline"
              onClick={() => navigate('/compliance/inbox')}
              className="flex items-center gap-2"
            >
              <Shield className="w-4 h-4" />
              待审入库
            </Button>
          )}

          <Button
            variant="outline"
            onClick={() => setShowManualModal(true)}
            className="flex items-center gap-2"
          >
            <Plus className="w-4 h-4" />
            手工补录新规
          </Button>

          <Button
            variant="primary"
            onClick={handleTriggerScan}
            disabled={scanning}
            className="flex items-center gap-2 bg-linear-to-r from-orbit-primary to-orbit-primary-dark hover:from-orbit-primary hover:to-orbit-primary-dark text-white shadow-lg shadow-violet-500/20"
          >
            <RefreshCw className={`w-4 h-4 ${scanning ? 'animate-spin' : ''}`} />
            {scanning ? '正在巡检公开规则页...' : '立即执行巡检'}
          </Button>
        </div>
      </div>

      {/* Scan Message Alert */}
      {scanMessage && (
        <div className="p-4 rounded-xl bg-orbit-primary/30 border border-orbit-primary/30 text-orbit-primary text-sm flex items-center justify-between animate-fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-orbit-primary shrink-0" />
            <span>{scanMessage}</span>
          </div>
          <button
            onClick={() => setScanMessage(null)}
            className="text-xs text-orbit-primary hover:text-orbit-primary underline"
          >
            关闭
          </button>
        </div>
      )}

      {/* Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-5 bg-orbit-surface/80 border-orbit-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-(--text-secondary)">规则快照总量</span>
            <Layers className="w-4 h-4 text-orbit-primary" />
          </div>
          <div className="text-2xl font-bold text-orbit-text mt-2">{totalRules || rules.length}</div>
          <div className="text-xs text-(--text-muted) mt-1">覆盖主流电商平台规范</div>
        </Card>

        <Card className="p-5 bg-orbit-surface/80 border-orbit-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-(--text-secondary)">未读合规变更</span>
            <AlertTriangle className="w-4 h-4 text-status-warning" />
          </div>
          <div className="text-2xl font-bold text-status-warning mt-2">{unreadCount}</div>
          <div className="text-xs text-(--text-muted) mt-1">包含新发与修订差量事件</div>
        </Card>

        <Card className="p-5 bg-orbit-surface/80 border-orbit-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-(--text-secondary)">高危/阻断级预警</span>
            <Shield className="w-4 h-4 text-status-danger" />
          </div>
          <div className="text-2xl font-bold text-status-danger mt-2">{criticalUnreadCount}</div>
          <div className="text-xs text-(--text-muted) mt-1">涉及违禁词/限流/清退红线</div>
        </Card>

        <Card className="p-5 bg-orbit-surface/80 border-orbit-border">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-(--text-secondary)">临近大促报名</span>
            <Calendar className="w-4 h-4 text-status-success" />
          </div>
          <div className="text-2xl font-bold text-status-success mt-2">{reminders.length}</div>
          <div className="text-xs text-(--text-muted) mt-1">待申报活动与规则节点</div>
        </Card>
      </div>

      {/* 3 年留痕归档状态 */}
      {archiveStats && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-orbit-border bg-orbit-surface/60 px-4 py-2 text-[11.5px] text-(--text-muted)">
          <span className="inline-flex items-center gap-1.5 font-semibold text-(--text-secondary)">
            <Archive className="h-3.5 w-3.5" />
            3 年留痕归档
          </span>
          <span>活跃 {archiveStats.active} 条</span>
          <span>已归档 {archiveStats.archived} 条</span>
          <span className={archiveStats.pendingPurge > 0 ? 'text-status-danger font-semibold' : ''}>
            留痕到期可清理 {archiveStats.pendingPurge} 条
          </span>
          <span>
            最近到期：
            {archiveStats.nextRetentionAt
              ? shanghaiDateOf(new Date(archiveStats.nextRetentionAt))
              : '暂无'}
          </span>
        </div>
      )}

      {/* Tabs & Filters */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 border-b border-orbit-border pb-3">
        {/* Tabs */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab('changes')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === 'changes'
                ? 'bg-orbit-primary text-white shadow-sm'
                : 'text-(--text-secondary) hover:text-orbit-text hover:bg-orbit-surface'
            }`}
          >
            合规变更流 ({changes.length})
          </button>

          <button
            onClick={() => setActiveTab('rules')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === 'rules'
                ? 'bg-orbit-primary text-white shadow-sm'
                : 'text-(--text-secondary) hover:text-orbit-text hover:bg-orbit-surface'
            }`}
          >
            各平台规则库 ({rules.length})
          </button>

          <button
            onClick={() => setActiveTab('reminders')}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
              activeTab === 'reminders'
                ? 'bg-orbit-primary text-white shadow-sm'
                : 'text-(--text-secondary) hover:text-orbit-text hover:bg-orbit-surface'
            }`}
          >
            大促活动提醒 ({reminders.length})
          </button>
        </div>

        {/* Global Filters */}
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          {/* Platform select */}
          <select
            value={selectedPlatform}
            onChange={(e) => setSelectedPlatform(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg bg-orbit-surface border border-orbit-border text-orbit-text focus:outline-none focus:ring-1 focus:ring-orbit-primary/40"
          >
            {platforms.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </select>

          {activeTab === 'changes' && (
            <>
              <select
                value={selectedSeverity}
                onChange={(e) => setSelectedSeverity(e.target.value)}
                className="px-3 py-1.5 text-xs rounded-lg bg-orbit-surface border border-orbit-border text-orbit-text focus:outline-none focus:ring-1 focus:ring-orbit-primary/40"
              >
                <option value="all">全风险等级</option>
                <option value="critical">极高危 (Critical)</option>
                <option value="high">高危 (High)</option>
                <option value="medium">中度 (Medium)</option>
                <option value="low">低度 (Low)</option>
              </select>

              <label className="flex items-center gap-1.5 text-xs text-(--text-secondary) cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                  className="rounded border-orbit-border text-orbit-primary focus:ring-orbit-primary bg-orbit-surface"
                />
                仅看未读
              </label>

              <div className="inline-flex items-center rounded-lg border border-orbit-border bg-orbit-surface p-0.5">
                <button
                  type="button"
                  onClick={() => setChangesViewMode('cards')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    changesViewMode === 'cards'
                      ? 'bg-orbit-ink text-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink'
                      : 'text-(--text-muted) hover:text-(--text-primary)'
                  }`}
                >
                  <LayoutGrid className="h-3 w-3" />
                  卡片
                </button>
                <button
                  type="button"
                  onClick={() => setChangesViewMode('table')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                    changesViewMode === 'table'
                      ? 'bg-orbit-ink text-orbit-snow dark:bg-orbit-snow dark:text-orbit-ink'
                      : 'text-(--text-muted) hover:text-(--text-primary)'
                  }`}
                >
                  <Table2 className="h-3 w-3" />
                  表格
                </button>
              </div>
            </>
          )}

          {activeTab === 'rules' && (
            <div className="relative">
              <input
                type="text"
                placeholder="搜索规则标题或条款..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && fetchRules()}
                className="pl-8 pr-3 py-1.5 text-xs rounded-lg bg-orbit-surface border border-orbit-border text-orbit-text placeholder:text-(--text-subtle) focus:outline-none focus:ring-1 focus:ring-orbit-primary/40 w-48"
              />
              <Search className="w-3.5 h-3.5 text-(--text-muted) absolute left-2.5 top-2.5" />
            </div>
          )}
        </div>
      </div>

      {/* Main Tab Content */}
      {loading ? (
        <div className="py-20 text-center text-(--text-muted) flex flex-col items-center justify-center gap-3">
          <RefreshCw className="w-6 h-6 animate-spin text-orbit-primary" />
          <span>正在加载合规雷达数据...</span>
        </div>
      ) : (
        <>
          {/* Tab 1: Changes Stream */}
          {activeTab === 'changes' && (
            <div className="space-y-4">
              {changes.length === 0 ? (
                <div className="py-16 text-center text-(--text-muted) bg-orbit-surface/30 rounded-xl border border-orbit-border">
                  暂无匹配的合规规则变更记录
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                    <ShareChart
                      title="变更风险等级分布"
                      variant="stacked"
                      unit="条"
                      data={[
                        { name: '严重 critical', value: changes.filter((c) => c.severity === 'critical').length },
                        { name: '高 high', value: changes.filter((c) => c.severity === 'high').length },
                        { name: '中 medium', value: changes.filter((c) => c.severity === 'medium').length },
                        { name: '低 low', value: changes.filter((c) => c.severity === 'low').length },
                      ]}
                      caliber={[{ label: '口径', value: '当前筛选条件下的规则变更' }]}
                    />
                    <ShareChart
                      title="变更类型分布"
                      variant="stacked"
                      unit="条"
                      data={[
                        { name: '新增', value: changes.filter((c) => c.change_type === 'new').length },
                        { name: '修订', value: changes.filter((c) => c.change_type === 'revised').length },
                        { name: '废止', value: changes.filter((c) => c.change_type === 'repealed').length },
                      ]}
                      caliber={[{ label: '口径', value: '当前筛选条件下的规则变更' }]}
                    />
                  </div>
                  <RiskTimeline
                    items={changes.map((item) => ({
                      id: item.id,
                      date: item.effective_at || item.created_at,
                      title: item.rule_title,
                      severity: item.severity,
                      platform: item.platform_name || item.platform_code,
                      changeType: item.change_type,
                      isRead: item.is_read,
                    }))}
                    timeWindow={`当前筛选 ${changes.length} 条变更`}
                    onSelect={(id) => navigate(`/compliance/changes/${id}`)}
                  />
                  {changesViewMode === 'table' ? (
                    <DataTable
                      data={changes}
                      searchPlaceholder="筛选规则标题、摘要或平台..."
                      compact
                      facetedFilters={[
                        { id: 'platform', title: '平台', getValue: (c) => c.platform_name || c.platform_code },
                        { id: 'severity', title: '风险等级', getValue: (c) => c.severity },
                        { id: 'type', title: '变更类型', getValue: (c) => c.change_type },
                      ]}
                      onRowClick={(row) => navigate(`/compliance/changes/${row.id}`)}
                      columns={
                        [
                          {
                            accessorKey: 'platform_name',
                            header: '平台',
                            cell: ({ row }) => (
                              <span className="rounded bg-orbit-primary/12 px-2 py-0.5 text-[11px] font-semibold text-orbit-primary">
                                {row.original.platform_name || row.original.platform_code}
                              </span>
                            ),
                          },
                          {
                            accessorKey: 'severity',
                            header: '风险等级',
                            cell: ({ row }) => getSeverityBadge(row.original.severity),
                          },
                          {
                            accessorKey: 'rule_title',
                            header: '规则标题与变更摘要',
                            cell: ({ row }) => (
                              <div className="max-w-md">
                                <div className="flex items-center gap-1.5 font-semibold text-(--text-primary)">
                                  {!row.original.is_read && (
                                    <span className="h-1.5 w-1.5 rounded-full bg-orbit-danger shrink-0" />
                                  )}
                                  <span className="truncate">{row.original.rule_title}</span>
                                </div>
                                <p className="mt-0.5 line-clamp-1 text-[11px] text-(--text-muted)">
                                  {row.original.diff_summary}
                                </p>
                              </div>
                            ),
                          },
                          {
                            accessorKey: 'change_type',
                            header: '类型',
                            cell: ({ row }) => (
                              <span className="font-mono text-[11px]">
                                {row.original.change_type === 'new'
                                  ? '全新发布'
                                  : row.original.change_type === 'revised'
                                    ? '规则修订'
                                    : '废止'}
                              </span>
                            ),
                          },
                          {
                            accessorKey: 'created_at',
                            header: '捕获时间',
                            cell: ({ row }) => (
                              <span className="font-mono text-[11px]">
                                {new Date(row.original.created_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}
                              </span>
                            ),
                          },
                          {
                            id: 'actions',
                            header: '操作',
                            meta: { align: 'right' },
                            cell: ({ row }) => (
                              <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                {!row.original.is_read && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => handleAckChange(row.original.id)}
                                    className="text-[11px]"
                                  >
                                    已读
                                  </Button>
                                )}
                                <Button
                                  variant="primary"
                                  size="sm"
                                  onClick={() => navigate(`/compliance/changes/${row.original.id}`)}
                                  className="text-[11px]"
                                >
                                  详情
                                </Button>
                              </div>
                            ),
                          },
                        ] satisfies ColumnDef<RuleChange>[]
                      }
                    />
                  ) : (
                    changes.map((item) => (
                      <div
                        key={item.id}
                        className={`p-5 rounded-xl border border-l-4 transition-all ${
                          item.severity === 'critical' || item.severity === 'high'
                            ? 'border-l-orbit-danger'
                            : item.severity === 'medium'
                              ? 'border-l-orbit-warning'
                              : 'border-l-orbit-border2'
                        } ${
                          item.is_read
                            ? 'bg-orbit-surface/60 border-orbit-border/70 opacity-85 hover:opacity-100'
                            : 'bg-orbit-surface border-orbit-border shadow-[0_1px_3px_rgba(20,20,20,0.05)]'
                        }`}
                      >
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <span className="px-2 py-0.5 rounded text-xs font-semibold bg-orbit-primary/15 text-orbit-primary">
                              {item.platform_name || item.platform_code}
                            </span>
                            {getSeverityBadge(item.severity)}
                            <span className="text-xs px-2 py-0.5 rounded bg-orbit-surface2 text-(--text-secondary) font-mono">
                              {item.change_type === 'new' ? '全新发布' : item.change_type === 'revised' ? '规则修订' : '废止'}
                            </span>
                            <span className="text-xs text-(--text-muted)">
                              {new Date(item.created_at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
                            </span>
                            {!item.is_read && (
                              <span className="w-2 h-2 rounded-full bg-orbit-danger animate-pulse" title="未读变更" />
                            )}
                          </div>

                          <div className="flex items-center gap-2">
                            {!item.is_read && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleAckChange(item.id)}
                                className="text-xs text-(--text-muted) hover:text-status-success"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 mr-1" />
                                标记已读
                              </Button>
                            )}
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => navigate(`/compliance/changes/${item.id}`)}
                              className="text-xs flex items-center gap-1 bg-orbit-primary hover:bg-orbit-primary-dark text-white"
                            >
                              AI 风险评估详情
                              <ArrowRight className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        </div>

                        <div className="mt-3">
                          <h3 className="text-base font-semibold text-orbit-text flex items-center gap-2">
                            {item.rule_title}
                            {item.source_url && item.source_url.startsWith('http') && (
                              <a
                                href={item.source_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-(--text-muted) hover:text-orbit-primary inline-flex items-center"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            )}
                          </h3>
                          <p className="text-sm text-(--text-secondary) mt-1 leading-relaxed">{item.diff_summary}</p>
                        </div>

                        {item.risk_summary && (
                          <div className="mt-3 p-3 rounded-lg bg-orbit-primary/10 border border-orbit-primary/20 text-xs text-orbit-primary flex items-start gap-2">
                            <Sparkles className="w-4 h-4 text-orbit-primary shrink-0 mt-0.5" />
                            <div>
                              <strong className="text-orbit-primary">AI 预警摘要：</strong>
                              {item.risk_summary}
                            </div>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </>
              )}
            </div>
          )}

          {/* Tab 2: Rules Library */}
          {activeTab === 'rules' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { key: 'all', label: '全部规则', categories: [] as string[] },
                  { key: 'mine', label: '我负责的类目', categories: roleProfile?.categories || [] },
                  { key: 'script', label: '话术红线', categories: ['直播', '话术', '行为', '内容', '主播'] },
                  { key: 'ads', label: '投放素材', categories: ['广告', '素材', '落地页', '投放'] },
                  { key: 'finance', label: '财务结算', categories: ['结算', '佣金', '发票', '退款', '财务'] },
                ].map((view) => (
                  <button
                    key={view.key}
                    onClick={() => setRoleView(view.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      roleView === view.key
                        ? 'bg-orbit-primary/15 text-orbit-primary border border-orbit-primary/30'
                        : 'bg-orbit-surface border border-orbit-border text-(--text-secondary) hover:text-orbit-text'
                    }`}
                  >
                    {view.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {rules
                  .filter((rule) => {
                    const view = [
                      { key: 'all', categories: [] as string[] },
                      { key: 'mine', categories: roleProfile?.categories || [] },
                      { key: 'script', categories: ['直播', '话术', '行为', '内容', '主播'] },
                      { key: 'ads', categories: ['广告', '素材', '落地页', '投放'] },
                      { key: 'finance', categories: ['结算', '佣金', '发票', '退款', '财务'] },
                    ].find((item) => item.key === roleView)
                    if (!view || view.categories.length === 0) return true
                    const ruleCats = [rule.category, ...(rule.categories || [])].filter(Boolean)
                    return view.categories.some((keyword) => ruleCats.some((c) => c.includes(keyword)))
                  })
                  .map((rule) => {
                    const mediaList = Array.isArray(rule.media_assets) ? rule.media_assets : []
                    const images = mediaList.filter((m) => String(m.mimeType || '').startsWith('image/'))
                    const videos = mediaList.filter((m) => String(m.mimeType || '').startsWith('video/'))
                    return (
                  <Card key={rule.id} className="p-5 bg-orbit-surface border-orbit-border space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="px-2 py-0.5 rounded text-xs font-semibold bg-orbit-primary/15 text-orbit-primary">
                        {rule.platform_name || rule.platform_code}
                      </span>
                      <span className="text-xs text-(--text-muted) font-mono">
                        抓取方式: {rule.fetch_method}
                      </span>
                    </div>

                    <div>
                      <h4 className="text-sm font-semibold text-orbit-text">{rule.title}</h4>
                      <p className="text-xs text-(--text-muted) mt-1 font-mono">
                        编号: {rule.external_id} | 类别: {(rule.categories && rule.categories.length > 0 ? rule.categories : [rule.category]).join(' / ')}
                      </p>
                    </div>

                    {rule.ai_summary ? (
                      <p className="text-xs text-orbit-text bg-orbit-primary/5 p-2.5 rounded-lg border border-orbit-primary/20">
                        <strong className="text-orbit-primary">提炼摘要：</strong>
                        {rule.ai_summary}
                      </p>
                    ) : null}

                    <p className="text-xs text-(--text-secondary) bg-orbit-surface2/50 p-2.5 rounded-lg border border-orbit-border/40 line-clamp-3">
                      {rule.content_preview}...
                    </p>

                    {(images.length > 0 || videos.length > 0) && (
                      <div className="grid grid-cols-3 gap-2 pt-1">
                        {images.slice(0, 3).map((asset, idx) => (
                          <a
                            key={`rule-img-${idx}`}
                            href={asset.url}
                            target="_blank"
                            rel="noreferrer"
                            className="block rounded-lg overflow-hidden border border-orbit-border bg-orbit-surface2"
                          >
                            <img src={asset.url} alt={`规则原图 ${idx + 1}`} className="w-full h-20 object-cover" />
                          </a>
                        ))}
                        {videos.slice(0, 2).map((asset, idx) => (
                          <video
                            key={`rule-vid-${idx}`}
                            src={asset.url}
                            controls
                            preload="metadata"
                            className="w-full h-20 rounded-lg border border-orbit-border bg-black object-cover"
                          />
                        ))}
                      </div>
                    )}

                    <div className="flex items-center justify-between text-xs text-(--text-muted) pt-1">
                      <span>生效时间: {rule.effective_at ? new Date(rule.effective_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) : '即时'}</span>
                      {rule.source_url && rule.source_url.startsWith('http') && (
                        <a
                          href={rule.source_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-orbit-primary hover:text-orbit-primary flex items-center gap-1"
                        >
                          平台原文
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </Card>
                    )
                  })}
              </div>
            </div>
          )}

          {/* Tab 3: Reminders */}
          {activeTab === 'reminders' && (
            <div className="space-y-4">
              {reminders.map((rem) => {
                const deadline = new Date(rem.signup_deadline)
                const now = new Date()
                const daysDiff = Math.ceil((deadline.getTime() - now.getTime()) / (1000 * 3600 * 24))

                return (
                  <div
                    key={rem.id}
                    className="p-5 rounded-xl bg-orbit-surface border border-orbit-border flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-xs font-semibold bg-orbit-primary/15 text-orbit-primary">
                          {rem.platform_name || rem.platform_code}
                        </span>
                        <span className="text-xs px-2 py-0.5 rounded bg-orbit-success/15 text-status-success">
                          {rem.activity_type}
                        </span>
                        <h4 className="text-sm font-bold text-orbit-text">{rem.activity_name}</h4>
                      </div>
                      <p className="text-xs text-(--text-secondary)">{rem.requirements || '无特殊准入门槛要求'}</p>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <div className="text-xs text-(--text-muted)">报名截止倒计时</div>
                        <div className={`text-base font-bold ${daysDiff <= 3 ? 'text-status-danger' : 'text-status-success'}`}>
                          {daysDiff > 0 ? `剩余 ${daysDiff} 天` : '已截止'}
                        </div>
                      </div>
                      <Badge variant={rem.status === 'done' ? 'success' : 'warning'}>
                        {rem.status === 'done' ? '已申报' : '待组织申报'}
                      </Badge>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      {/* Manual Entry Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-orbit-surface border border-orbit-border rounded-2xl max-w-2xl w-full p-6 shadow-sm space-y-4 animate-scale-in max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-orbit-border pb-3">
              <h3 className="text-lg font-bold text-orbit-text flex items-center gap-2">
                <Plus className="w-5 h-5 text-orbit-primary" />
                手工补录平台合规新规（合规红线零爬虫兜底）
              </h3>
              <button
                onClick={() => setShowManualModal(false)}
                className="text-(--text-muted) hover:text-(--text-primary)"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleManualSubmit} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-(--text-secondary) mb-1">平台选择</label>
                  <select
                    value={manualForm.platformCode}
                    onChange={(e) => setManualForm({ ...manualForm, platformCode: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                  >
                    <option value="douyin">抖音电商</option>
                    <option value="kuaishou">快手电商</option>
                    <option value="wechat">视频号小店</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-(--text-secondary) mb-1">风险级别判定</label>
                  <select
                    value={manualForm.severity}
                    onChange={(e) => setManualForm({ ...manualForm, severity: e.target.value as any })}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                  >
                    <option value="critical">极高危 (阻断/扣分/封店)</option>
                    <option value="high">高危 (限流/下架/罚金)</option>
                    <option value="medium">中度 (考核/售后SLA)</option>
                    <option value="low">低度 (常规公示建议)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-(--text-secondary) mb-1">规则标题</label>
                <input
                  type="text"
                  required
                  placeholder="例如：关于抖音大促商品发货时效考核规范更新通知"
                  value={manualForm.title}
                  onChange={(e) => setManualForm({ ...manualForm, title: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-(--text-secondary) mb-1">规则外部编号 (选填)</label>
                  <input
                    type="text"
                    placeholder="DY-NOTICE-2026-X"
                    value={manualForm.externalId}
                    onChange={(e) => setManualForm({ ...manualForm, externalId: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-(--text-secondary) mb-1">预计生效日期</label>
                  <input
                    type="date"
                    value={manualForm.effectiveAt}
                    onChange={(e) => setManualForm({ ...manualForm, effectiveAt: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-(--text-secondary) mb-1">原文链接 / 来源</label>
                <input
                  type="text"
                  placeholder="https://fxg.jinritemai.com/..."
                  value={manualForm.sourceUrl}
                  onChange={(e) => setManualForm({ ...manualForm, sourceUrl: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-(--text-secondary) mb-1">规则正文条款 (全文或关键段落)</label>
                <textarea
                  required
                  rows={4}
                  placeholder="粘贴平台公告全文或关键条款，系统将自动计算 SHA-256 内容哈希防重..."
                  value={manualForm.contentText}
                  onChange={(e) => setManualForm({ ...manualForm, contentText: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-(--text-secondary) mb-1">运营影响与应对指导 (选填)</label>
                <input
                  type="text"
                  placeholder="对排班、选品价格管控或客服响应的指引..."
                  value={manualForm.operationalImpact}
                  onChange={(e) => setManualForm({ ...manualForm, operationalImpact: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg bg-orbit-surface2 border border-orbit-border text-(--text-primary)"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-orbit-border">
                <Button variant="ghost" type="button" onClick={() => setShowManualModal(false)}>
                  取消
                </Button>
                <Button variant="primary" type="submit" disabled={manualSubmitting}>
                  {manualSubmitting ? '提交中...' : '提交至待审队列'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
export default RuleRadarPage
