import React, { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import type { ColumnDef } from '@tanstack/react-table'
import {
  Plus,
  Clock,
  Sparkles,
  Trash2,
  Edit2,
  Video,
  SlidersHorizontal,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { PageHeader } from '@/components/ui/PageHeader'
import { DataTable } from '@/components/ui/DataTable'
import { shanghaiToday } from '@/utils/date'
import { SearchableSelect } from '@/components/ui/SearchableSelect'
import { api } from '@/services/api'
import { ScheduleTimeline } from '@/components/charts'

interface ScheduleSession {
  id: number
  title: string
  date: string
  startTime: string
  endTime: string
  status: 'scheduled' | 'live' | 'completed' | 'cancelled'
  roomId: number
  roomName: string
  anchorId: number
  anchorName: string
  anchorLevel: string
  controllerId?: number
  controllerName?: string
  operatorId?: number
  operatorName?: string
  projectId?: number
  projectName?: string
  brandName?: string
  gmv?: number
  orders?: number
  durationMin?: number
  remark?: string
}

interface MetaData {
  rooms: Array<{ id: number; name: string; platform?: string }>
  anchors: Array<{ id: number; name: string; level: string }>
  operators: Array<{ id: number; name: string; role?: string }>
  controllers?: Array<{ id: number; name: string; role?: string }>
  projects?: Array<{ id: number; name: string; brandName?: string }>
}

const statusMap: Record<string, { label: string; badge: 'info' | 'success' | 'warning' | 'neutral' }> = {
  scheduled: { label: '待开播', badge: 'info' },
  live: { label: '直播中', badge: 'success' },
  completed: { label: '已完结', badge: 'neutral' },
  cancelled: { label: '已取消', badge: 'warning' },
}

export const ScheduleManagementPage: React.FC = () => {
  const [sessions, setSessions] = useState<ScheduleSession[]>([])
  const [meta, setMeta] = useState<MetaData>({ rooms: [], anchors: [], operators: [], controllers: [], projects: [] })
  const [, setLoading] = useState(true)
  const [viewMode, setViewMode] = useState<'calendar' | 'table'>('calendar')

  // 筛选状态
  const [filterDate, setFilterDate] = useState<string>(shanghaiToday(0))
  const [filterRoomId, setFilterRoomId] = useState<string>('all')
  const [filterAnchorId, setFilterAnchorId] = useState<string>('all')

  // 新建/编辑排班弹窗
  const [isModalOpen, setIsModalOpen] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [modalForm, setModalForm] = useState({
    title: '',
    date: shanghaiToday(0),
    startTime: '19:00:00',
    endTime: '23:30:00',
    roomId: '',
    anchorId: '',
    controllerId: '',
    operatorId: '',
    remark: '',
  })

  // AI 智能一键生成排班状态
  const [isAiLoading, setIsAiLoading] = useState(false)
  const [messageNotice, setMessageNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const fetchMeta = async () => {
    try {
      const res = await api.get<MetaData>('/api/v1/schedule/meta')
      if (res) {
        setMeta(res)
        if (res.rooms.length > 0 && !modalForm.roomId) {
          setModalForm((prev) => ({
            ...prev,
            roomId: String(res.rooms[0].id),
            anchorId: res.anchors.length > 0 ? String(res.anchors[0].id) : '',
          }))
        }
      }
    } catch (e) {
      console.error(e)
    }
  }

  const fetchSessions = async () => {
    setLoading(true)
    try {
      const params: any = {}
      if (filterDate) {
        params.startDate = filterDate
      }
      if (filterRoomId !== 'all') params.roomId = filterRoomId
      if (filterAnchorId !== 'all') params.anchorId = filterAnchorId

      const res = await api.get<ScheduleSession[]>('/api/v1/schedule/sessions', params)
      if (Array.isArray(res)) {
        setSessions(res)
      }
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchMeta()
  }, [])

  useEffect(() => {
    fetchSessions()
  }, [filterDate, filterRoomId, filterAnchorId])

  const handleOpenCreateModal = () => {
    setEditingId(null)
    setModalForm({
      title: `常规排期 · ${filterDate}`,
      date: filterDate,
      startTime: '19:00:00',
      endTime: '23:30:00',
      roomId: meta.rooms[0] ? String(meta.rooms[0].id) : '',
      anchorId: meta.anchors[0] ? String(meta.anchors[0].id) : '',
      controllerId: meta.controllers && meta.controllers[0] ? String(meta.controllers[0].id) : '',
      operatorId: meta.operators[0] ? String(meta.operators[0].id) : '',
      remark: '',
    })
    setIsModalOpen(true)
  }

  const handleSaveSession = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!modalForm.roomId) {
      setMessageNotice({ type: 'error', text: '请选择开播直播间' })
      return
    }
    if (!modalForm.anchorId) {
      setMessageNotice({ type: 'error', text: '请选择出镜带货主播' })
      return
    }
    setMessageNotice(null)
    try {
      const payload = {
        title: modalForm.title,
        date: modalForm.date,
        startTime: modalForm.startTime,
        endTime: modalForm.endTime,
        roomId: Number(modalForm.roomId),
        anchorId: Number(modalForm.anchorId),
        controllerId: modalForm.controllerId ? Number(modalForm.controllerId) : null,
        operatorId: modalForm.operatorId ? Number(modalForm.operatorId) : null,
        remark: modalForm.remark,
      }
      if (editingId) {
        await api.put(`/api/v1/schedule/sessions/${editingId}`, payload)
        setMessageNotice({ type: 'success', text: '排班场次已成功更新！' })
      } else {
        await api.post('/api/v1/schedule/sessions', payload)
        setMessageNotice({ type: 'success', text: '新排班场次已创建成功！' })
      }
      setIsModalOpen(false)
      fetchSessions()
    } catch (err: any) {
      setMessageNotice({ type: 'error', text: err.message || '操作失败' })
    }
  }

  const handleDeleteSession = async (id: number) => {
    if (!confirm('确定删除该排班场次？')) return
    try {
      await api.delete(`/api/v1/schedule/sessions/${id}`)
      fetchSessions()
    } catch (err: any) {
      alert(err.message || '删除失败')
    }
  }

  const handleApplyAiSchedule = async () => {
    if (!confirm(`确定将 AI 测算的 4 大黄金时段排班一键应用到【${filterDate}】？`)) return
    if (!meta.rooms.length) {
      setMessageNotice({ type: 'error', text: '暂无可用直播间，请先在直播间管理中创建后再应用 AI 排班' })
      return
    }
    setIsAiLoading(true)
    setMessageNotice(null)
    try {
      const recRes: any = await api.get('/api/v1/schedule/recommendations')
      if (recRes?.schedule) {
        const applyRes: any = await api.post('/api/v1/schedule/apply-recommendation', {
          targetDate: filterDate,
          roomId: meta.rooms[0].id,
          scheduleItems: recRes.schedule,
        })
        const createdCount = Number(applyRes?.createdCount ?? 0)
        const conflicts = Array.isArray(applyRes?.conflicts) ? applyRes.conflicts : []
        if (createdCount === 0 && conflicts.length > 0) {
          setMessageNotice({ type: 'error', text: `未能应用排班：${conflicts.length} 个时段存在冲突（${conflicts[0]?.reason || '请调整后重试'}）` })
        } else if (conflicts.length > 0) {
          setMessageNotice({ type: 'success', text: `已为 ${filterDate} 创建 ${createdCount} 条排班；${conflicts.length} 条因冲突跳过` })
        } else {
          setMessageNotice({ type: 'success', text: `AI 智能排班已全量应用至 ${filterDate}！` })
        }
        fetchSessions()
      }
    } catch (err: any) {
      setMessageNotice({ type: 'error', text: err.message || 'AI 排班应用失败' })
    } finally {
      setIsAiLoading(false)
    }
  }

  // 表格视图列定义：数据由服务端按日期/直播间/主播过滤，表格内再做搜索 / 排序 / 分页
  const openEditSession = (s: ScheduleSession) => {
    setEditingId(s.id)
    setModalForm({
      title: s.title,
      date: s.date,
      startTime: s.startTime,
      endTime: s.endTime,
      roomId: String(s.roomId),
      anchorId: String(s.anchorId),
      controllerId: s.controllerId ? String(s.controllerId) : '',
      operatorId: s.operatorId ? String(s.operatorId) : '',
      remark: s.remark || '',
    })
    setIsModalOpen(true)
  }

  const scheduleColumns: ColumnDef<ScheduleSession>[] = [
    {
      accessorKey: 'title',
      header: '场次主题',
      cell: ({ getValue }) => <span className="font-medium text-(--text-secondary)">{String(getValue())}</span>,
    },
    {
      id: 'time',
      header: '开播日期与时间',
      cell: ({ row }) => (
        <span className="font-mono text-(--text-secondary)">
          {row.original.date} {row.original.startTime?.slice(0, 5)} ~ {row.original.endTime?.slice(0, 5)}
        </span>
      ),
    },
    {
      accessorKey: 'roomName',
      header: '开播直播间',
      cell: ({ getValue }) => <span className="font-medium text-(--text-secondary)">{String(getValue() || '—')}</span>,
    },
    {
      accessorKey: 'anchorName',
      header: '带货主播',
      cell: ({ row }) => (
        <span className="font-medium text-orbit-primary">{row.original.anchorName} ({row.original.anchorLevel}级)</span>
      ),
    },
    {
      accessorKey: 'controllerName',
      header: '现场中控',
      cell: ({ getValue }) => (
        <span className="text-(--text-secondary)">{String(getValue() || '未指定')}</span>
      ),
    },
    {
      accessorKey: 'operatorName',
      header: '场控运营',
      cell: ({ getValue }) => (
        <span className="text-(--text-muted)">{String(getValue() || '未指定')}</span>
      ),
    },
    {
      accessorKey: 'status',
      header: '状态',
      cell: ({ getValue }) => {
        const st = statusMap[String(getValue())]
        return <Badge variant={st?.badge || 'info'}>{st?.label || String(getValue())}</Badge>
      },
    },
    {
      id: 'actions',
      header: '操作',
      meta: { align: 'right' },
      enableSorting: false,
      enableHiding: false,
      cell: ({ row }) => (
        <div className="flex justify-end gap-2">
          <button onClick={() => openEditSession(row.original)} className="text-xs text-orbit-primary hover:text-orbit-primary">编辑</button>
          <button onClick={() => handleDeleteSession(row.original.id)} className="text-xs text-status-danger hover:text-status-danger">删除</button>
        </div>
      ),
    },
  ]

  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-400 text-(--text-primary)">
      {/* 顶部标题与主要操作 */}
      <PageHeader
        title="直播排班管理中心"
        subtitle="统筹多直播间、代播项目与在职主播时段排期，智能冲突检测与 AI 测算黄金时段一键排布"
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleApplyAiSchedule}
              disabled={isAiLoading}
              className="flex items-center gap-1.5 border border-orbit-primary/40 text-orbit-primary hover:bg-orbit-primary/40"
            >
              <Sparkles className="w-4 h-4 text-orbit-primary" />
              {isAiLoading ? 'AI测算编排中...' : 'AI 智能一键排班'}
            </Button>

            <Button
              variant="primary"
              size="sm"
              onClick={handleOpenCreateModal}
              className="flex items-center gap-1.5 bg-orbit-primary hover:bg-orbit-primary-dark"
            >
              <Plus className="w-4 h-4" />
              新增排班场次
            </Button>
          </>
        }
      />

      {messageNotice && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center justify-between ${messageNotice.type === 'success'
            ? 'bg-orbit-success/15 border-orbit-success/50 text-status-success'
            : 'bg-orbit-danger/15 border-orbit-danger/50 text-status-danger'
            }`}
        >
          <span>{messageNotice.text}</span>
          <button onClick={() => setMessageNotice(null)} className="hover:opacity-80">
            ✕
          </button>
        </div>
      )}

      {/* 控制与筛选栏 */}
      <div className="bg-orbit-surface border border-orbit-border p-4 rounded-xl flex flex-wrap items-center justify-between gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="text-(--text-secondary)">排班日期：</span>
            <input
              type="date"
              value={filterDate}
              onChange={(e) => setFilterDate(e.target.value)}
              className="bg-orbit-surface2 border border-orbit-border rounded-lg px-2.5 py-1 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-(--text-secondary)">直播间：</span>
            <select
              value={filterRoomId}
              onChange={(e) => setFilterRoomId(e.target.value)}
              className="bg-orbit-surface2 border border-orbit-border rounded-lg px-2.5 py-1 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40"
            >
              <option value="all">全部直播间</option>
              {meta.rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-(--text-secondary)">排班主播：</span>
            <select
              value={filterAnchorId}
              onChange={(e) => setFilterAnchorId(e.target.value)}
              className="bg-orbit-surface2 border border-orbit-border rounded-lg px-2.5 py-1 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40"
            >
              <option value="all">全部主播</option>
              {meta.anchors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.level}级)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-1 bg-orbit-surface2 p-1 rounded-lg border border-orbit-border">
          <button
            onClick={() => setViewMode('calendar')}
            className={`px-3 py-1 rounded text-xs transition-colors ${viewMode === 'calendar' ? 'bg-orbit-primary text-white font-medium' : 'text-(--text-secondary) hover:text-(--text-primary)'
              }`}
          >
            时段日历看板
          </button>
          <button
            onClick={() => setViewMode('table')}
            className={`px-3 py-1 rounded text-xs transition-colors ${viewMode === 'table' ? 'bg-orbit-primary text-white font-medium' : 'text-(--text-secondary) hover:text-(--text-primary)'
              }`}
          >
            排班数据表
          </button>
        </div>
      </div>

      {sessions.length > 0 && (
        <ScheduleTimeline
          title="排班场次时间轴"
          subtitle="按日期与起止时间展示当前筛选排班"
          items={sessions.slice(0, 30).map((s) => ({
            id: s.id,
            label: s.title || s.anchorName,
            start: `${s.date}T${s.startTime || '00:00:00'}`,
            end: `${s.date}T${s.endTime || '23:59:00'}`,
            group: s.roomName,
            meta: s.anchorName,
          }))}
          caliber={[{ label: '口径', value: '排班场次起止时间' }]}
        />
      )}

      {/* 视图展现 */}
      {viewMode === 'calendar' ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { title: '早间清醒场 (07:00-11:00)', range: ['07:00:00', '11:00:00'] },
              { title: '午间白领场 (11:30-15:30)', range: ['11:30:00', '15:30:00'] },
              { title: '晚间巅峰场 (18:30-23:30)', range: ['18:30:00', '23:30:00'] },
              { title: '深夜长尾场 (23:30-03:00)', range: ['23:30:00', '03:00:00'] },
            ].map((slot, idx) => {
              const matchedSessions = sessions.filter((s) => {
                if (!s.startTime) return false
                if (idx === 0) return s.startTime < '11:30:00'
                if (idx === 1) return s.startTime >= '11:30:00' && s.startTime < '16:00:00'
                if (idx === 2) return s.startTime >= '16:00:00' && s.startTime < '23:30:00'
                return s.startTime >= '23:30:00' || s.startTime < '06:00:00'
              })

              return (
                <div
                  key={slot.title}
                  className="bg-orbit-surface border border-orbit-border rounded-2xl p-4 flex flex-col space-y-3 shadow-sm"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-orbit-border">
                    <h3 className="font-semibold text-xs text-(--text-primary) flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-orbit-primary" />
                      {slot.title}
                    </h3>
                    <span className="text-[10px] text-(--text-secondary) font-mono">
                      {matchedSessions.length} 场
                    </span>
                  </div>

                  <div className="space-y-2 flex-1">
                    {matchedSessions.length > 0 ? (
                      matchedSessions.map((session) => (
                        <div
                          key={session.id}
                          className="bg-orbit-surface2 border border-orbit-border rounded-xl p-3 space-y-2 hover:border-orbit-primary/50 transition-all text-xs"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-(--text-primary)">{session.title}</span>
                            <Badge variant={statusMap[session.status]?.badge || 'info'}>
                              {statusMap[session.status]?.label || session.status}
                            </Badge>
                          </div>

                          <div className="text-(--text-secondary) flex items-center justify-between">
                            <span className="text-orbit-primary font-medium flex items-center gap-1">
                              <Video className="w-3 h-3" />
                              {session.anchorName}
                            </span>
                            <span className="text-(--text-secondary) text-[11px] font-mono">
                              {session.startTime?.slice(0, 5)} ~ {session.endTime?.slice(0, 5)}
                            </span>
                          </div>

                          <div className="text-[11px] text-(--text-secondary) flex items-center justify-between pt-1 border-t border-orbit-border">
                            <span className="truncate max-w-30">{session.roomName || '未分配直播间'}</span>
                            <span className="truncate text-orbit-primary font-medium">
                              {session.controllerName ? `中控: ${session.controllerName}` : (session.operatorName ? `运营: ${session.operatorName}` : '团队未齐')}
                            </span>
                          </div>

                          <div className="flex justify-end gap-2 pt-1">
                            <button
                              onClick={() => {
                                setEditingId(session.id)
                                setModalForm({
                                  title: session.title,
                                  date: session.date,
                                  startTime: session.startTime,
                                  endTime: session.endTime,
                                  roomId: String(session.roomId),
                                  anchorId: String(session.anchorId),
                                  controllerId: session.controllerId ? String(session.controllerId) : '',
                                  operatorId: session.operatorId ? String(session.operatorId) : '',
                                  remark: session.remark || '',
                                })
                                setIsModalOpen(true)
                              }}
                              className="text-(--text-muted) hover:text-orbit-primary text-[10px] flex items-center gap-0.5"
                            >
                              <Edit2 className="w-2.5 h-2.5" /> 编辑
                            </button>
                            <button
                              onClick={() => handleDeleteSession(session.id)}
                              className="text-(--text-muted) hover:text-status-danger text-[10px] flex items-center gap-0.5"
                            >
                              <Trash2 className="w-2.5 h-2.5" /> 删除
                            </button>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="h-32 flex flex-col items-center justify-center text-(--text-muted) text-[11px] border border-dashed border-orbit-border rounded-xl">
                        <span>此时段暂无排期</span>
                        <button
                          onClick={handleOpenCreateModal}
                          className="mt-1 text-orbit-primary hover:underline"
                        >
                          + 安排主播
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        /* 表格视图 */
        <DataTable<ScheduleSession>
          data={sessions}
          columns={scheduleColumns}
          searchPlaceholder="搜索场次主题 / 直播间 / 主播..."
          defaultPageSize={20}
          emptyTitle="暂无排班记录"
          emptyDescription="点击右上角「新增排班场次」或使用 AI 智能一键排班"
          toolbarLeft={<span className="text-sm font-semibold text-(--text-secondary)">排班明细列表</span>}
          facetedFilters={[
            { id: 'status', title: '状态', getValue: (s) => statusMap[s.status]?.label ?? s.status },
            { id: 'room', title: '直播间', getValue: (s) => s.roomName },
            { id: 'anchor', title: '主播', getValue: (s) => s.anchorName },
          ]}
        />
      )}

      {/* 新建/编辑排班弹窗 */}
      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-orbit-surface border border-orbit-border rounded-2xl w-full max-w-lg p-6 shadow-sm relative"
            >
              <div className="flex items-center justify-between pb-4 border-b border-orbit-border mb-4">
                <h3 className="text-base font-bold text-(--text-primary) flex items-center gap-2">
                  <SlidersHorizontal className="w-5 h-5 text-orbit-primary" />
                  {editingId ? '编辑排班场次' : '新建直播排班'}
                </h3>
                <button onClick={() => setIsModalOpen(false)} className="text-(--text-secondary) hover:text-(--text-primary)">
                  ✕
                </button>
              </div>

              <form onSubmit={handleSaveSession} className="space-y-4 text-xs">
                <div>
                  <label className="block text-(--text-primary) mb-1 font-medium">场次主题</label>
                  <input
                    type="text"
                    required
                    value={modalForm.title}
                    onChange={(e) => setModalForm({ ...modalForm, title: e.target.value })}
                    className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-2 text-(--text-primary) placeholder:text-(--text-subtle) focus:outline-none focus:border-orbit-primary/40"
                  />
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium">开播日期</label>
                    <input
                      type="date"
                      required
                      value={modalForm.date}
                      onChange={(e) => setModalForm({ ...modalForm, date: e.target.value })}
                      className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-2 py-2 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium">开始时间</label>
                    <input
                      type="time"
                      required
                      step="1"
                      value={modalForm.startTime}
                      onChange={(e) => setModalForm({ ...modalForm, startTime: e.target.value })}
                      className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-2 py-2 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium">结束时间</label>
                    <input
                      type="time"
                      required
                      step="1"
                      value={modalForm.endTime}
                      onChange={(e) => setModalForm({ ...modalForm, endTime: e.target.value })}
                      className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-2 py-2 text-(--text-primary) focus:outline-none focus:border-orbit-primary/40 font-mono text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium text-xs">
                      开播直播间 <span className="text-status-danger">*</span>
                    </label>
                    <SearchableSelect
                      options={meta.rooms.map((r) => ({
                        value: String(r.id),
                        label: r.name,
                        subLabel: r.platform ? `${r.platform.toUpperCase()} 平台` : '自建直播间',
                      }))}
                      value={modalForm.roomId}
                      onChange={(val) => setModalForm({ ...modalForm, roomId: val })}
                      placeholder="下拉或搜索选择直播间..."
                    />
                  </div>
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium text-xs">
                      出镜带货主播 <span className="text-status-danger">*</span>
                    </label>
                    <SearchableSelect
                      options={meta.anchors.map((a) => ({
                        value: String(a.id),
                        label: a.name,
                        subLabel: `${a.level}级主播`,
                      }))}
                      value={modalForm.anchorId}
                      onChange={(val) => setModalForm({ ...modalForm, anchorId: val })}
                      placeholder="下拉或搜索选择主播..."
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium text-xs">现场中控场控 (可选)</label>
                    <SearchableSelect
                      options={(meta.controllers && meta.controllers.length > 0 ? meta.controllers : meta.operators).map((c) => ({
                        value: String(c.id),
                        label: c.name,
                        subLabel: c.role === 'controller' ? '专业中控' : (c.role || '现场场控'),
                      }))}
                      value={modalForm.controllerId}
                      onChange={(val) => setModalForm({ ...modalForm, controllerId: val })}
                      placeholder="下拉或搜索现场中控..."
                      allowClear
                    />
                  </div>
                  <div>
                    <label className="block text-(--text-primary) mb-1 font-medium text-xs">跟播运营专员 (可选)</label>
                    <SearchableSelect
                      options={meta.operators.map((op) => ({
                        value: String(op.id),
                        label: op.name,
                        subLabel: op.role || '运营专员',
                      }))}
                      value={modalForm.operatorId}
                      onChange={(val) => setModalForm({ ...modalForm, operatorId: val })}
                      placeholder="下拉或搜索跟播运营..."
                      allowClear
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-(--text-primary) mb-1 font-medium">备播说明与备注</label>
                  <textarea
                    rows={2}
                    value={modalForm.remark}
                    onChange={(e) => setModalForm({ ...modalForm, remark: e.target.value })}
                    placeholder="重点主推款、配合中控话术要点..."
                    className="w-full bg-orbit-surface2 border border-orbit-border rounded-lg px-3 py-2 text-(--text-primary) placeholder:text-(--text-subtle) focus:outline-none focus:border-orbit-primary/40"
                  />
                </div>

                <div className="flex justify-end gap-2 pt-3 border-t border-orbit-border">
                  <Button type="button" variant="ghost" size="sm" onClick={() => setIsModalOpen(false)}>
                    取消
                  </Button>
                  <Button type="submit" variant="primary" size="sm">
                    {editingId ? '保存修改' : '确认创建'}
                  </Button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
export default ScheduleManagementPage
