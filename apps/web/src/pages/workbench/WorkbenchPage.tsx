import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion } from 'framer-motion'
import {
  ArrowRight,
  Sparkles,
  ShieldCheck,
  Inbox,
  ClipboardCheck,
  Check,
  X,
  LayoutGrid,
} from 'lucide-react'
import { api } from '@/services/api'
import { useAuth } from '@/hooks/useAuth'
import { roleLabel } from '@/constants/roles'
import { PageHeader, BentoGrid, EmptyState } from '@/components/ui'
import { ShareChart } from '@/components/charts'
import { useCopilotPageContext } from '@/contexts/CopilotContext'
import { cn } from '@/utils/cn'

interface WorkbenchWidget {
  id: string
  widgetKey: string
  title: string
  description: string | null
  moduleCode: string | null
  route: string | null
  widgetType: 'link' | 'metric' | 'action' | 'list' | 'ai'
  size: 'sm' | 'md' | 'lg' | 'full'
  sortOrder: number
}

interface WorkbenchPayload {
  workbench: { roleKey: string; variant: string; name: string; description: string | null } | null
  dataScope: 'self' | 'team' | 'org' | 'all'
  modules: string[]
  platforms: string[] | null
  widgets: WorkbenchWidget[]
}

interface PermissionRequest {
  id: string
  user_id?: number
  user_name?: string
  user_role?: string
  module_code: string
  module_name?: string | null
  reason: string | null
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  review_note?: string | null
  created_at: string
}

const SCOPE_LABELS: Record<string, string> = {
  self: '仅本人数据',
  team: '本团队数据',
  org: '本组织数据',
  all: '全部数据',
}

const SIZE_CLASS: Record<string, string> = {
  sm: 'sm:col-span-1',
  md: 'sm:col-span-1',
  lg: 'sm:col-span-2',
  full: 'sm:col-span-2 xl:col-span-3',
}

const TYPE_BADGE: Record<string, { label: string; className: string }> = {
  link: { label: '功能', className: 'bg-orbit-primary/15 text-orbit-primary' },
  metric: { label: '指标', className: 'bg-orbit-success/15 text-status-success' },
  action: { label: '待办', className: 'bg-orbit-warning/15 text-status-warning' },
  list: { label: '列表', className: 'bg-orbit-info/15 text-orbit-info' },
  ai: { label: 'AI', className: 'bg-orbit-accent/15 text-status-ai' },
}

const REVIEW_ROLES = ['super_admin', 'ops_director']

const fadeIn = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.35 },
}

function WidgetCard({ widget }: { widget: WorkbenchWidget }) {
  const badge = TYPE_BADGE[widget.widgetType] || TYPE_BADGE.link
  const isAi = widget.widgetType === 'ai'
  const body = (
    <div
      className={cn(
        'group h-full rounded-2xl border p-5 flex flex-col gap-3 transition-all duration-150 shadow-[0_1px_2px_rgba(20,20,20,0.03),0_8px_24px_-22px_rgba(20,20,20,0.14)]',
        isAi
          ? 'border-orbit-accent-deep/45 bg-orbit-accent/[0.08] hover:border-orbit-accent-deep hover:-translate-y-px'
          : 'border-orbit-border bg-orbit-surface hover:border-orbit-primary/45 hover:-translate-y-px',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isAi && (
            <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-orbit-ink text-orbit-accent shrink-0">
              <Sparkles className="w-3.5 h-3.5" />
            </span>
          )}
          <h3 className="text-sm font-bold tracking-tight text-(--text-primary) truncate">{widget.title}</h3>
        </div>
        <span className={cn('px-2 py-0.5 rounded-[5px] text-[10px] font-bold shrink-0', badge.className)}>
          {badge.label}
        </span>
      </div>
      {widget.description && (
        <p className="text-xs text-(--text-muted) leading-relaxed">{widget.description}</p>
      )}
      <div className="mt-auto flex items-center justify-between border-t border-orbit-border/60 pt-2.5 text-xs text-(--text-subtle)">
        <span className="font-mono text-[10.5px] truncate">{widget.moduleCode || '公共'}</span>
        {widget.route && (
          <span className="inline-flex items-center gap-1 font-semibold text-orbit-primary transition-transform group-hover:translate-x-0.5">
            进入 <ArrowRight className="w-3.5 h-3.5" />
          </span>
        )}
      </div>
    </div>
  )

  if (!widget.route) {
    return <div className="h-full opacity-90">{body}</div>
  }
  return (
    <Link to={widget.route} className="block h-full">
      {body}
    </Link>
  )
}

export function WorkbenchPage() {
  const { user } = useAuth()
  const [payload, setPayload] = useState<WorkbenchPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [mine, setMine] = useState<PermissionRequest[]>([])
  const [pending, setPending] = useState<PermissionRequest[]>([])
  const [reviewing, setReviewing] = useState(false)

  const canReview = Boolean(user && REVIEW_ROLES.includes(user.role))

  const loadWorkbench = useCallback(() => {
    setLoading(true)
    api
      .get<WorkbenchPayload>('/workbench/me')
      .then((res) => setPayload(res))
      .catch((err: any) => setError(err?.message || '加载失败'))
      .finally(() => setLoading(false))
  }, [])

  const loadMine = useCallback(() => {
    api.get<PermissionRequest[]>('/permission-requests/mine').then(setMine).catch((err) => { console.error('[工作台] 我的申请加载失败', err) })
  }, [])

  const loadPending = useCallback(() => {
    if (!canReview) return
    api
      .get<PermissionRequest[]>('/permission-requests', { status: 'pending' })
      .then(setPending)
      .catch((err) => { console.error('[工作台] 待审批列表加载失败', err) })
  }, [canReview])

  useEffect(() => {
    loadWorkbench()
    loadMine()
    loadPending()
  }, [loadWorkbench, loadMine, loadPending])

  useCopilotPageContext({
    domain: 'workbench',
    label: payload?.workbench?.name || '个人工作台',
    contextLabel: payload?.workbench?.name || '我的工作台',
    summary: `数据范围 ${SCOPE_LABELS[payload?.dataScope || 'self'] || '本人'}，可用卡片 ${payload?.widgets.length ?? 0} 个，待审批权限申请 ${pending.length} 条`,
    quickPrompts: ['总结今日全盘重点待办与审批事项', '目前有哪些高危合规新规或异常指标？'],
    onActionSuccess: () => {
      loadWorkbench()
      loadPending()
    },
  })

  const review = async (id: string, action: 'approve' | 'reject') => {
    setReviewing(true)
    try {
      await api.post(`/permission-requests/${id}/${action}`, {})
      loadPending()
      loadMine()
    } catch (err: any) {
      setError(err?.message || '审批失败')
    } finally {
      setReviewing(false)
    }
  }

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <div className="w-5 h-5 border-2 border-orbit-primary border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  const widgets = payload?.widgets ?? []
  const wb = payload?.workbench

  return (
    <div className="flex-1 overflow-y-auto p-6 lg:p-8 space-y-6 max-w-400">
      <motion.div {...fadeIn}>
        <PageHeader
          tone="ink"
          eyebrow="ROLE WORKSPACE · 数据与模块权限实时收敛"
          title={wb?.name || '我的工作台'}
          subtitle={wb?.description || '按当前账号权限聚合的高频作战功能与审批协同入口'}
          actions={
            <>
              <span className="px-3 py-1 rounded-lg text-xs font-semibold bg-white/10 border border-white/15 text-orbit-snow">
                {roleLabel(user?.role)}
              </span>
              <span className="px-3 py-1 rounded-lg text-xs font-semibold bg-orbit-accent/20 border border-orbit-accent/40 text-orbit-accent inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5" />
                {SCOPE_LABELS[payload?.dataScope || 'self']}
              </span>
            </>
          }
        />
      </motion.div>

      {error && (
        <div className="rounded-xl border border-orbit-danger/30 bg-orbit-danger/10 px-4 py-3 text-sm text-status-danger">
          {error}
        </div>
      )}

      {widgets.length > 0 && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ShareChart
            title="工作台组件类型分布"
            variant="stacked"
            unit="个"
            data={Object.entries(
              widgets.reduce<Record<string, number>>((acc, w) => {
                const key = TYPE_BADGE[w.widgetType]?.label || w.widgetType
                acc[key] = (acc[key] || 0) + 1
                return acc
              }, {}),
            ).map(([name, value]) => ({ name, value }))}
            caliber={[{ label: '口径', value: '当前角色可用工作台组件按类型统计' }]}
          />
          {mine.length > 0 && (
            <ShareChart
              title="我的权限申请状态分布"
              variant="stacked"
              unit="条"
              data={[
                { name: '待审批', value: mine.filter((r) => r.status === 'pending').length },
                { name: '已通过', value: mine.filter((r) => r.status === 'approved').length },
                { name: '已拒绝', value: mine.filter((r) => r.status === 'rejected').length },
                { name: '已撤回', value: mine.filter((r) => r.status === 'cancelled').length },
              ]}
              caliber={[{ label: '口径', value: '当前账号权限申请按状态统计' }]}
            />
          )}
        </div>
      )}

      {widgets.length === 0 ? (
        <EmptyState
          icon={<LayoutGrid className="w-8 h-8" />}
          title={wb ? '当前角色暂未配置可用的工作台组件' : '当前角色暂未配置工作台'}
          description="请前往总览页或联系管理员授权模块范围。"
          action={
            <Link to="/overview/home" className="inline-flex items-center gap-1 text-sm font-semibold text-orbit-primary hover:underline">
              前往总览 <ArrowRight className="w-4 h-4" />
            </Link>
          }
        />
      ) : (
        <motion.div {...fadeIn}>
          <BentoGrid cols={3}>
            {widgets.map((w) => (
              <div key={w.id} className={SIZE_CLASS[w.size] || SIZE_CLASS.md}>
                <WidgetCard widget={w} />
              </div>
            ))}
          </BentoGrid>
        </motion.div>
      )}

      {/* 我的权限申请 */}
      <motion.section {...fadeIn} className="bento-card p-5">
        <div className="flex items-center gap-2 mb-3">
          <Inbox className="w-4 h-4 text-(--text-subtle)" />
          <h2 className="text-sm font-semibold text-(--text-primary)">我的权限申请</h2>
        </div>
        {mine.length === 0 ? (
          <p className="text-xs text-(--text-muted)">
            暂无申请。遇到 403 页面时可直接点击「申请权限」。
          </p>
        ) : (
          <div className="space-y-2">
            {mine.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orbit-border/70 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-sm text-(--text-primary)">
                    {r.module_name || r.module_code}
                    <span className="ml-2 font-mono text-[11px] text-(--text-subtle)">{r.module_code}</span>
                  </p>
                  {r.reason && <p className="text-xs text-(--text-muted) truncate">{r.reason}</p>}
                </div>
                <span
                  className={cn(
                    'px-2 py-0.5 rounded text-[10px] font-medium',
                    r.status === 'pending' && 'bg-orbit-warning/15 text-status-warning',
                    r.status === 'approved' && 'bg-orbit-success/15 text-status-success',
                    r.status === 'rejected' && 'bg-orbit-danger/15 text-status-danger',
                    r.status === 'cancelled' && 'bg-orbit-border text-(--text-subtle)',
                  )}
                >
                  {r.status === 'pending' ? '待审批' : r.status === 'approved' ? '已通过' : r.status === 'rejected' ? '已驳回' : '已取消'}
                </span>
              </div>
            ))}
          </div>
        )}
      </motion.section>

      {/* 管理端审批面板 */}
      {canReview && (
        <motion.section {...fadeIn} className="bento-card p-5">
          <div className="flex items-center gap-2 mb-3">
            <ClipboardCheck className="w-4 h-4 text-(--text-subtle)" />
            <h2 className="text-sm font-semibold text-(--text-primary)">权限申请审批</h2>
            <span className="px-1.5 py-0.5 rounded bg-orbit-primary/15 text-orbit-primary text-[10px]">
              {pending.length}
            </span>
          </div>
          {pending.length === 0 ? (
            <p className="text-xs text-(--text-muted)">没有待审批的申请。</p>
          ) : (
            <div className="space-y-2">
              {pending.map((r) => (
                <div
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orbit-border/70 px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="text-sm text-(--text-primary)">
                      <span className="font-medium">{r.user_name || r.user_id}</span>
                      <span className="mx-1.5 text-(--text-subtle)">申请</span>
                      {r.module_name || r.module_code}
                      <span className="ml-2 font-mono text-[11px] text-(--text-subtle)">{r.module_code}</span>
                    </p>
                    {r.reason && <p className="text-xs text-(--text-muted) truncate">{r.reason}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      disabled={reviewing}
                      onClick={() => review(r.id, 'approve')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-orbit-success/15 text-status-success border border-orbit-success/30 text-xs hover:bg-orbit-success/25 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" /> 通过
                    </button>
                    <button
                      disabled={reviewing}
                      onClick={() => review(r.id, 'reject')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-orbit-danger/10 text-status-danger border border-orbit-danger/30 text-xs hover:bg-orbit-danger/20 disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" /> 驳回
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.section>
      )}
    </div>
  )
}
