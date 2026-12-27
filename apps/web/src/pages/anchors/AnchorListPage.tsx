import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'framer-motion'
import { Search, Plus, Users, DollarSign, Eye, ExternalLink, Edit, Target, TrendingUp, Star } from 'lucide-react'
import { Card, CardBody } from '@/components/ui/Card'
import { ComparisonBars, ShareChart } from '@/components/charts'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Avatar } from '@/components/ui/Avatar'
import { Input } from '@/components/ui/Input'
import { cn } from '@/utils/cn'
import { api } from '@/services/api'
import { toast } from '@/utils/toast'

const fadeIn = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.4 },
}

interface AnchorItem {
  id: string
  name: string
  initials: string
  level: string
  tags: string[]
  status: 'live' | 'offline' | 'resting'
  followers: number
  avgGMV: number
  avgViews: number
  avgUvValue: number
  avgInteractionRate: number
  avgRetentionRate: number
  avgGpm: number
  avgNewFans: number
  overallScore: number | null
  weakness: string
}

const statusFilters = [
  { value: 'all', label: '全部' },
  { value: 'live', label: '直播中' },
  { value: 'offline', label: '离线' },
  { value: 'resting', label: '休息' },
] as const

type StatusFilterValue = (typeof statusFilters)[number]['value']

const statusLabelMap: Record<string, string> = {
  live: '直播中',
  offline: '离线',
  resting: '休息',
}

const statusBadgeVariantMap: Record<string, 'success' | 'neutral' | 'warning'> = {
  live: 'success',
  offline: 'neutral',
  resting: 'warning',
}



function getScoreColor(score: number | null): string {
  if (score == null) return 'text-(--text-muted)'
  if (score >= 80) return 'text-status-success'
  if (score >= 65) return 'text-status-warning'
  return 'text-status-danger'
}

function getWeaknessColor(weakness: string): string {
  if (!weakness) return 'bg-orbit-surface3 text-(--text-muted)'
  if (weakness === '引流') return 'bg-orbit-primary/15 text-orbit-primary'
  if (weakness === '互动') return 'bg-orbit-success/15 text-status-ai'
  if (weakness === '转化') return 'bg-orbit-success/15 text-status-success'
  return 'bg-orbit-warning/15 text-status-warning'
}

export function AnchorListPage() {
  const navigate = useNavigate()
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all')
  const [anchors, setAnchors] = useState<AnchorItem[]>([])
  const [showModal, setShowModal] = useState(false)
  const [editingAnchor, setEditingAnchor] = useState<AnchorItem | null>(null)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState({ name: '', level: 'B级', platform: '抖音', followers: '', email: '', phone: '' })

  const loadAnchors = () => {
    const params: Record<string, string | number | undefined> = {}
    if (statusFilter !== 'all') params.status = statusFilter

    api.get<any>('/api/anchors/list', params)
      .then((res) => {
        const list = Array.isArray(res) ? res : (res?.anchors ?? res?.data ?? [])
        setAnchors(list.map((item: any) => ({
          id: String(item.id ?? item.anchor_id),
          name: item.name,
          initials: item.name?.slice(0, 2) ?? '',
          level: item.level ?? '',
          tags: item.tags ?? [],
          status: (item.liveStatus ?? (item.status === 'live' ? 'live' : item.status === 0 ? 'resting' : 'offline')) as 'live' | 'offline' | 'resting',
          followers: item.followers ?? 0,
          avgGMV: item.avgGMV ?? 0,
          avgViews: item.avgViews ?? 0,
          avgUvValue: item.avgUvValue ?? 0,
          avgInteractionRate: item.avgInteractionRate ?? 0,
          avgRetentionRate: item.avgRetentionRate ?? 0,
          avgGpm: item.avgGpm ?? 0,
          avgNewFans: item.avgNewFans ?? 0,
          overallScore: item.overallScore ?? null,
          weakness: item.weakness ?? '',
        })))
      })
      .catch(() => {
        /* 保持当前数据 */
      })
  }

  // 状态筛选变化时重新请求
  useEffect(() => {
    loadAnchors()
  }, [statusFilter])

  const openCreateModal = () => {
    setEditingAnchor(null)
    setForm({ name: '', level: 'B级', platform: '抖音', followers: '', email: '', phone: '' })
    setShowModal(true)
  }

  const openEditModal = (anchor: AnchorItem) => {
    setEditingAnchor(anchor)
    setForm({
      name: anchor.name,
      level: anchor.level || 'B级',
      platform: '抖音',
      followers: anchor.followers ? String(anchor.followers) : '',
      email: '',
      phone: '',
    })
    setShowModal(true)
  }

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error('请填写主播姓名')
      return
    }
    setSaving(true)
    try {
      const payload = {
        name: form.name.trim(),
        level: form.level.trim() || 'B级',
        platform: form.platform,
        followers: form.followers ? Number(form.followers) : undefined,
        email: form.email.trim() || undefined,
        phone: form.phone.trim() || undefined,
      }
      if (editingAnchor) {
        await api.put(`/api/personnel/anchors/${editingAnchor.id}`, payload)
        toast.success('主播信息已更新')
      } else {
        await api.post('/api/personnel/anchors', payload)
        toast.success('已添加主播')
      }
      setShowModal(false)
      loadAnchors()
    } catch (err: any) {
      toast.error(err?.message || '保存主播信息失败')
    } finally {
      setSaving(false)
    }
  }

  const filteredAnchors = anchors.filter((anchor) => {
    const matchesSearch = anchor.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      anchor.tags.some(t => t.toLowerCase().includes(searchQuery.toLowerCase()))
    return matchesSearch
  })

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-400">
      {/* Page header */}
      <motion.div {...fadeIn}>
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-(--text-primary)">主播列表</h1>
            <p className="text-(--text-muted) text-sm mt-1">主播信息管理与KPI监控</p>
          </div>
        </div>
      </motion.div>

      {/* Action bar */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.1 }}
        className="flex flex-col sm:flex-row items-start sm:items-center gap-4"
      >
        <div className="w-full sm:w-64">
          <Input
            placeholder="搜索主播..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            prefix={<Search className="w-4 h-4" />}
          />
        </div>
        <div className="flex items-center gap-2">
          {statusFilters.map((f) => (
            <button
              key={f.value}
              onClick={() => setStatusFilter(f.value)}
              className={cn(
                'px-3 py-1.5 text-xs font-medium rounded-lg transition-colors',
                statusFilter === f.value
                  ? 'bg-orbit-primary/15 text-status-brand border border-orbit-primary/30'
                  : 'text-(--text-muted) bg-orbit-surface2 border border-orbit-border hover:text-(--text-primary)'
              )}
            >
              {f.label}
            </button>
          ))}
        </div>
        <div className="sm:ml-auto">
          <Button icon={<Plus className="w-4 h-4" />} size="sm" onClick={openCreateModal}>
            添加主播
          </Button>
        </div>
      </motion.div>

      {filteredAnchors.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ComparisonBars
            title="主播平均 GMV Top 10"
            subtitle="按主播场均成交金额排序"
            data={[...filteredAnchors]
              .sort((a, b) => b.avgGMV - a.avgGMV)
              .slice(0, 10)
              .map((a) => ({ name: a.name, avgGMV: a.avgGMV }))}
            categoryKey="name"
            series={[{ key: 'avgGMV', label: '场均 GMV' }]}
            unit="元"
            height={Math.max(200, Math.min(filteredAnchors.length, 10) * 32)}
            caliber={[{ label: '口径', value: '主播历史场均成交金额' }]}
          />
          <ShareChart
            title="主播状态分布"
            subtitle="直播中 / 离线 / 休息"
            variant="stacked"
            unit="人"
            data={[
              { name: '直播中', value: filteredAnchors.filter((a) => a.status === 'live').length },
              { name: '离线', value: filteredAnchors.filter((a) => a.status === 'offline').length },
              { name: '休息', value: filteredAnchors.filter((a) => a.status === 'resting').length },
            ]}
            caliber={[{ label: '口径', value: '按主播当前状态统计' }]}
          />
        </div>
      )}

      {/* Anchor cards grid */}
      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.2 }}
      >
        {filteredAnchors.length === 0 ? (
          <div className="text-center py-16">
            <Users className="w-12 h-12 text-(--text-primary) mx-auto mb-4" />
            <p className="text-(--text-muted) text-sm">没有匹配的主播</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredAnchors.map((anchor, i) => (
              <motion.div
                key={anchor.id}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, delay: 0.05 * i }}
              >
                <Card className="h-full hover:border-orbit-border2 transition-colors">
                  <CardBody className="flex flex-col h-full">
                    {/* Avatar + Name + Level + Weakness */}
                    <div className="flex items-center gap-3 mb-3">
                      <Avatar initials={anchor.initials} size="xl" />
                      <div className="min-w-0 flex-1">
                        <h3 className="text-base font-semibold text-(--text-primary) truncate">
                          {anchor.name}
                        </h3>
                        <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                          <span className="text-xs text-status-brand font-medium bg-orbit-primary/10 px-1.5 py-0.5 rounded">
                            {anchor.level}
                          </span>
                          {anchor.tags.map((tag) => (
                            <span key={tag} className="text-xs text-(--text-muted)">
                              {tag}
                            </span>
                          ))}
                          {anchor.weakness && (
                            <span className={cn('text-xs font-medium px-1.5 py-0.5 rounded', getWeaknessColor(anchor.weakness))}>
                              短板:{anchor.weakness}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* KPI Grid: 2 cols x 4 rows */}
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 mb-3">
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <Users className="w-3.5 h-3.5" />
                          粉丝
                        </span>
                        <span className="text-(--text-secondary) font-medium tabular-nums text-xs">
                          {(anchor.followers / 10000).toFixed(0)}万
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <DollarSign className="w-3.5 h-3.5" />
                          场均GMV
                        </span>
                        <span className="text-status-success font-medium tabular-nums text-xs">
                          ¥{(anchor.avgGMV / 10000).toFixed(1)}万
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <Eye className="w-3.5 h-3.5" />
                          场均观看
                        </span>
                        <span className="text-(--text-secondary) font-medium tabular-nums text-xs">
                          {anchor.avgViews.toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <Target className="w-3.5 h-3.5" />
                          UV价值
                        </span>
                        <span className="text-status-ai font-medium tabular-nums text-xs">
                          {anchor.avgUvValue.toFixed(2)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <TrendingUp className="w-3.5 h-3.5" />
                          互动率
                        </span>
                        <span className="text-(--text-secondary) font-medium tabular-nums text-xs">
                          {anchor.avgInteractionRate.toFixed(1)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <TrendingUp className="w-3.5 h-3.5" />
                          留存率
                        </span>
                        <span className="text-(--text-secondary) font-medium tabular-nums text-xs">
                          {anchor.avgRetentionRate.toFixed(1)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <DollarSign className="w-3.5 h-3.5" />
                          GPM
                        </span>
                        <span className="text-status-warning font-medium tabular-nums text-xs">
                          {anchor.avgGpm > 0 ? `¥${anchor.avgGpm.toFixed(0)}` : '-'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-(--text-muted) flex items-center gap-1">
                          <Star className="w-3.5 h-3.5" />
                          综合分
                        </span>
                        <span className={cn('font-medium tabular-nums text-xs', getScoreColor(anchor.overallScore))}>
                          {anchor.overallScore ?? '-'}
                        </span>
                      </div>
                    </div>

                    {/* Status badge */}
                    <div className="mb-3">
                      <Badge variant={statusBadgeVariantMap[anchor.status]} dot>
                        {statusLabelMap[anchor.status]}
                      </Badge>
                    </div>

                    {/* Action buttons */}
                    <div className="flex items-center gap-2 mt-auto pt-3 border-t border-orbit-border">
                      <Button variant="outline" size="sm" className="flex-1" icon={<ExternalLink className="w-3.5 h-3.5" />} onClick={() => navigate('/anchors/profile?id=' + anchor.id)}>
                        查看档案
                      </Button>
                      <Button variant="ghost" size="sm" icon={<Edit className="w-3.5 h-3.5" />} onClick={() => openEditModal(anchor)}>
                        编辑
                      </Button>
                    </div>
                  </CardBody>
                </Card>
              </motion.div>
            ))}
          </div>
        )}
      </motion.div>

      {showModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4" onClick={() => setShowModal(false)}>
          <div className="bg-orbit-surface border border-orbit-border rounded-2xl shadow-sm w-full max-w-md" onClick={e => e.stopPropagation()}>
            <div className="px-6 py-4 border-b border-orbit-border">
              <h3 className="text-base font-semibold text-(--text-primary)">{editingAnchor ? '编辑主播信息' : '添加主播'}</h3>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-(--text-muted) mb-1.5">主播姓名 *</label>
                <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary" placeholder="输入主播姓名" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-(--text-muted) mb-1.5">等级</label>
                  <select value={form.level} onChange={e => setForm(p => ({ ...p, level: e.target.value }))}
                    className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary">
                    <option value="S级">S级</option>
                    <option value="A级">A级</option>
                    <option value="B级">B级</option>
                    <option value="C级">C级</option>
                  </select>
                </div>
                {!editingAnchor && (
                  <div>
                    <label className="block text-xs font-medium text-(--text-muted) mb-1.5">主阵地平台</label>
                    <select value={form.platform} onChange={e => setForm(p => ({ ...p, platform: e.target.value }))}
                      className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary">
                      <option value="抖音">抖音</option>
                      <option value="快手">快手</option>
                      <option value="视频号">视频号</option>
                    </select>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-(--text-muted) mb-1.5">粉丝数（选填）</label>
                <input type="number" min={0} value={form.followers} onChange={e => setForm(p => ({ ...p, followers: e.target.value }))}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary" placeholder="0" />
              </div>
            </div>
            <div className="px-6 py-4 border-t border-orbit-border flex items-center justify-end gap-3">
              <Button variant="ghost" onClick={() => setShowModal(false)}>取消</Button>
              <Button variant="primary" onClick={handleSave} loading={saving}>保存</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}