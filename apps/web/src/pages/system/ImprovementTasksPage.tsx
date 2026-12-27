import { useState, useEffect, useMemo } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { Plus, PlayCircle, CheckCircle2, X } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { PageHeader } from '@/components/ui/PageHeader'
import { DataTable } from '@/components/ui/DataTable'
import { api } from '@/services/api'
import { ShareChart } from '@/components/charts'
import { toast } from '@/utils/toast'

type TaskStatus = 'pending' | 'in_progress' | 'completed'

interface TaskItem {
  id: string
  title: string
  description: string
  assignee: string
  priority: 'high' | 'medium' | 'low'
  dueDate: string
  progress: number
  status: TaskStatus
}

const priorityConfig: Record<string, { label: string; variant: 'danger' | 'warning' | 'info' }> = {
  high: { label: '高优先级', variant: 'danger' },
  medium: { label: '中优先级', variant: 'warning' },
  low: { label: '低优先级', variant: 'info' },
}

const statusConfig: Record<string, { label: string; variant: 'danger' | 'warning' | 'success' }> = {
  pending: { label: '待处理', variant: 'danger' },
  in_progress: { label: '进行中', variant: 'warning' },
  completed: { label: '已完成', variant: 'success' },
}



export function ImprovementTasksPage() {
  const [tasks, setTasks] = useState<TaskItem[]>([])
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [saving, setSaving] = useState(false)
  const [newTask, setNewTask] = useState({ title: '', description: '', assignee: '', priority: 'medium', dueDate: '' })

  useEffect(() => {
    // 一次取全量，交由 DataTable 做搜索 / 分面筛选 / 排序 / 列显隐
    api.get<any>('/api/system/tasks')
      .then((res) => {
        if (res.tasks) setTasks(res.tasks)
      })
      .catch((err) => { console.error('[改进任务] 加载失败', err) })
  }, [])

  const handleUpdateStatus = async (id: string, newStatus: string) => {
    try {
      await api.put(`/api/system/tasks/${id}/status`, { status: newStatus })
      setTasks((prev) =>
        prev.map((t) => (t.id === id ? { ...t, status: newStatus as TaskItem['status'] } : t))
      )
    } catch {
      toast.error('状态更新失败，请稍后重试')
    }
  }

  const columns = useMemo<ColumnDef<TaskItem>[]>(
    () => [
      {
        accessorKey: 'title',
        header: '任务',
        cell: ({ row }) => (
          <div className="min-w-55 max-w-105">
            <p className="text-[13px] font-semibold text-(--text-primary)">{row.original.title}</p>
            <p className="mt-0.5 line-clamp-1 text-[11.5px] text-(--text-muted)">
              {row.original.description || '—'}
            </p>
          </div>
        ),
      },
      {
        accessorKey: 'priority',
        header: '优先级',
        cell: ({ getValue }) => {
          const cfg = priorityConfig[String(getValue())]
          return cfg ? <Badge variant={cfg.variant}>{cfg.label}</Badge> : null
        },
      },
      {
        accessorKey: 'status',
        header: '状态',
        cell: ({ getValue }) => {
          const cfg = statusConfig[String(getValue())]
          return cfg ? (
            <Badge variant={cfg.variant} dot>
              {cfg.label}
            </Badge>
          ) : null
        },
      },
      {
        accessorKey: 'assignee',
        header: '负责人',
        cell: ({ getValue }) => (
          <span className="text-[12.5px] text-(--text-secondary)">{String(getValue() || '—')}</span>
        ),
      },
      {
        accessorKey: 'dueDate',
        header: '截止日期',
        cell: ({ getValue }) => (
          <span className="font-mono text-[11.5px] text-(--text-muted)">{String(getValue() || '—')}</span>
        ),
      },
      {
        accessorKey: 'progress',
        header: '进度',
        meta: { align: 'right' },
        cell: ({ row }) => (
          <div className="flex min-w-27.5 items-center justify-end gap-2">
            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-orbit-surface3">
              <div
                className={
                  row.original.progress === 100
                    ? 'h-full rounded-full bg-orbit-success'
                    : 'h-full rounded-full bg-linear-to-r from-orbit-primary to-orbit-accent'
                }
                style={{ width: `${Math.min(100, Math.max(0, row.original.progress))}%` }}
              />
            </div>
            <span className="font-mono text-[11.5px] text-(--text-secondary)">{row.original.progress}%</span>
          </div>
        ),
      },
      {
        id: 'actions',
        header: '操作',
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }) => {
          const task = row.original
          if (task.status === 'pending') {
            return (
              <button
                onClick={() => handleUpdateStatus(task.id, 'in_progress')}
                className="inline-flex items-center gap-1 rounded-lg bg-orbit-accent/10 px-2.5 py-1 text-[11.5px] text-status-ai transition-colors hover:bg-orbit-accent/20 hover:text-orbit-accent"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                开始处理
              </button>
            )
          }
          if (task.status === 'in_progress') {
            return (
              <button
                onClick={() => handleUpdateStatus(task.id, 'completed')}
                className="inline-flex items-center gap-1 rounded-lg bg-orbit-success/10 px-2.5 py-1 text-[11.5px] text-status-success transition-colors hover:bg-orbit-success/20"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                标记完成
              </button>
            )
          }
          return <span className="text-[11.5px] text-(--text-muted)">已完成</span>
        },
      },
    ],
    []
  )

  return (
    <div className="flex-1 overflow-y-auto p-6 lg:p-8 space-y-6 max-w-400">
      <PageHeader
        title="改进任务"
        subtitle="系统优化与团队整改任务协同追踪"
        actions={
          <Button size="sm" onClick={() => setShowCreateModal(true)}>
            <Plus className="w-4 h-4" />
            创建任务
          </Button>
        }
      />

      <DataTable<TaskItem>
        data={tasks}
        columns={columns}
        searchPlaceholder="搜索任务标题 / 描述 / 负责人..."
        defaultPageSize={20}
        emptyTitle="暂无改进任务"
        emptyDescription="点击右上角「创建任务」发起一条整改任务"
        facetedFilters={[
          {
            id: 'status',
            title: '状态',
            getValue: (t) => statusConfig[t.status]?.label ?? t.status,
          },
          {
            id: 'priority',
            title: '优先级',
            getValue: (t) => priorityConfig[t.priority]?.label ?? t.priority,
          },
        ]}
      />

      {tasks.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="任务状态分布"
            variant="stacked"
            unit="个"
            data={[
              { name: '待处理', value: tasks.filter((t) => t.status === 'pending').length },
              { name: '进行中', value: tasks.filter((t) => t.status === 'in_progress').length },
              { name: '已完成', value: tasks.filter((t) => t.status === 'completed').length },
            ]}
            caliber={[{ label: '口径', value: '改进任务按状态统计' }]}
          />
          <ShareChart
            title="任务优先级分布"
            variant="stacked"
            unit="个"
            data={[
              { name: '高优先级', value: tasks.filter((t) => t.priority === 'high').length },
              { name: '中优先级', value: tasks.filter((t) => t.priority === 'medium').length },
              { name: '低优先级', value: tasks.filter((t) => t.priority === 'low').length },
            ]}
            caliber={[{ label: '口径', value: '改进任务按优先级统计' }]}
          />
        </div>
      )}

      {/* 创建任务弹窗 */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center" onClick={() => setShowCreateModal(false)}>
          <div className="bg-orbit-surface border border-orbit-border rounded-2xl shadow-sm w-full max-w-lg mx-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-6 py-4 border-b border-orbit-border">
              <h3 className="text-base font-semibold text-(--text-secondary)">创建任务</h3>
              <button onClick={() => setShowCreateModal(false)} className="text-(--text-muted) hover:text-(--text-primary) transition-colors">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-(--text-muted) mb-1.5">任务标题</label>
                <input value={newTask.title} onChange={e => setNewTask(p => ({ ...p, title: e.target.value }))}
                  className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) placeholder:text-(--text-subtle) outline-none focus:border-orbit-primary focus:ring-1 focus:ring-orbit-primary/30" placeholder="输入任务标题" />
              </div>
              <div>
                <label className="block text-xs font-medium text-(--text-muted) mb-1.5">任务描述</label>
                <textarea value={newTask.description} onChange={e => setNewTask(p => ({ ...p, description: e.target.value }))}
                  className="w-full min-h-20 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 py-2 text-sm text-(--text-secondary) placeholder:text-(--text-subtle) outline-none focus:border-orbit-primary focus:ring-1 focus:ring-orbit-primary/30 resize-y" placeholder="描述任务内容..." />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-(--text-muted) mb-1.5">负责人</label>
                  <input value={newTask.assignee} onChange={e => setNewTask(p => ({ ...p, assignee: e.target.value }))}
                    className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) placeholder:text-(--text-subtle) outline-none focus:border-orbit-primary focus:ring-1 focus:ring-orbit-primary/30" placeholder="负责人" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-(--text-muted) mb-1.5">优先级</label>
                  <select value={newTask.priority} onChange={e => setNewTask(p => ({ ...p, priority: e.target.value }))}
                    className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary focus:ring-1 focus:ring-orbit-primary/30">
                    <option value="high">高优先级</option>
                    <option value="medium">中优先级</option>
                    <option value="low">低优先级</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-(--text-muted) mb-1.5">截止日期</label>
                  <input type="date" value={newTask.dueDate} onChange={e => setNewTask(p => ({ ...p, dueDate: e.target.value }))}
                    className="w-full h-9 rounded-lg border border-orbit-border bg-orbit-surface2 px-3 text-sm text-(--text-secondary) outline-none focus:border-orbit-primary focus:ring-1 focus:ring-orbit-primary/30" />
                </div>
              </div>
            </div>
            <div className="px-6 py-4 border-t border-orbit-border flex items-center justify-end gap-3">
              <Button variant="ghost" onClick={() => setShowCreateModal(false)}>取消</Button>
              <Button variant="primary" onClick={async () => {
                if (!newTask.title.trim()) return
                setSaving(true)
                try {
                  await api.post('/api/system/tasks', newTask)
                  setShowCreateModal(false)
                  setNewTask({ title: '', description: '', assignee: '', priority: 'medium', dueDate: '' })
                  const res = await api.get<any>('/api/system/tasks')
                  if (res.tasks) setTasks(res.tasks)
                } catch {
                  toast.error('创建任务失败，请稍后重试')
                }
                finally { setSaving(false) }
              }} loading={saving}>保存</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}