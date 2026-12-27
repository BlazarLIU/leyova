import { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useLocation, useNavigate } from 'react-router-dom'
import { Menu, Search, Bell, Sun, Moon, X, LogOut, Sparkles } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { cn } from '@/utils/cn'
import { useSidebar } from '@/hooks/useSidebar'
import { useTheme } from '@/hooks/useTheme'
import { useAuth } from '@/hooks/useAuth'
import { useCopilot } from '@/contexts/CopilotContext'
import { api } from '@/services/api'
import { PlatformShopSelector } from '@/components/common/PlatformShopSelector'
import { GlobalSearch } from '@/components/common/GlobalSearch'
import { BrandLogo } from '@/components/brand/BrandLogo'
import { AiOpsSessionSelector } from '@/components/layout/AiOpsSessionSelector'
import { NAV_MANIFEST } from '@/data/route-manifest'

const NAV_LABELS: Record<string, string> = Object.fromEntries(
  NAV_MANIFEST.map((e) => [e.href, e.label]),
)

/** 非导航路由（品牌门户 / 合规变更详情 / AI 运营分支）的补充标题 */
const EXTRA_ROUTE_LABELS: Record<string, string> = {
  '/compliance/changes': '合规变更评估',
  '/ai-ops/cockpit': '今天的变化',
  '/ai-ops/decision-studio': '决策台（方案比选）',
  '/ai-ops/forecast-sandbox': '预测沙盘',
  '/ai-ops/workbench': '经营诊断工作台',
  '/ai-ops/chat': 'AI 助手',
  '/ai-ops/inbox': '待办审批中心',
  '/ai-ops/alerts': '实时告警流',
  '/ai-ops/session/planning': '货盘排品测算',
  '/ai-ops/session/prompter': '提词卡与指令',
  '/ai-ops/session/live-watch': '盯盘驾驶舱',
  '/ai-ops/session/review': '单场五段复盘',
  '/ai-ops/session/actions': '决策追踪与复核',
  '/ai-ops/assortment/selection': 'AI 选品与趋势',
  '/ai-ops/assortment/structure': '货盘结构分析',
  '/ai-ops/assortment/prices': '价格与渠道价目',
  '/ai-ops/media/campaigns': '投放协同与熔断',
  '/ai-ops/finance/pnl': '利润与单位经济 P&L (财务专区)',
  '/ai-ops/people/performance': '主播效能排行',
  '/ai-ops/people/schedule-recommend': 'AI 排班建议',
  '/ai-ops/governance/metrics': '22+5 指标注册字典',
  '/ai-ops/governance/cases': '调查与决策案',
  '/ai-ops/governance/knowledge': '知识与规则库',
}

const routeLabels: Record<string, string> = { ...NAV_LABELS, ...EXTRA_ROUTE_LABELS }

type Notification = { id: string; text: string; time: string; unread: boolean }

const NAV_MODULES: Record<string, string> = Object.fromEntries(
  NAV_MANIFEST.filter((e) => e.module).map((e) => [e.href, e.module as string]),
)

/** 非导航路由的补充模块要求 */
const EXTRA_ROUTE_MODULES: Record<string, string> = {
  '/ai/chat': 'ai',
  '/compliance/changes': 'compliance',
}

const ROUTE_MODULE_REQUIREMENTS: Record<string, string> = {
  ...NAV_MODULES,
  ...EXTRA_ROUTE_MODULES,
}

/** 与 route-manifest 的 anyModules 对齐：任一模块命中即可搜索到，避免只命中备用模块的页面被隐藏 */
const ROUTE_ANY_MODULES: Record<string, string[]> = Object.fromEntries(
  NAV_MANIFEST.filter((e) => e.anyModules && e.anyModules.length > 0).map((e) => [e.href, e.anyModules!]),
)

/** 仅在 FEATURE_SCOPE=full 部署下可搜索的入口 */
const FULL_ONLY_ROUTES = new Set(
  NAV_MANIFEST.filter((e) => e.feature === 'full').map((e) => e.href),
)

export function Topbar({ user }: { user?: { username: string; realName: string; role: string } }) {
  const { toggle: toggleSidebar } = useSidebar()
  const { theme, toggle: toggleTheme } = useTheme()
  const { hasModule, hasAnyModule, featureScope, loading: authLoading } = useAuth()
  const { toggle: toggleCopilot } = useCopilot()
  const location = useLocation()
  const navigate = useNavigate()
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [showNotifications, setShowNotifications] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [showLogout, setShowLogout] = useState(false)
  const userAreaRef = useRef<HTMLDivElement>(null)
  const notifAreaRef = useRef<HTMLDivElement>(null)
  const unreadCount = notifications.filter(n => n.unread).length

  const searchableRoutes = Object.entries(routeLabels)
    .filter(([path]) => {
      if (featureScope !== 'full' && FULL_ONLY_ROUTES.has(path)) return false
      const anyMods = ROUTE_ANY_MODULES[path]
      if (anyMods) return hasAnyModule(anyMods)
      const reqMod = ROUTE_MODULE_REQUIREMENTS[path]
      return reqMod ? hasModule(reqMod) : false
    })
    .map(([path, label]) => ({ path, label }))

  const filteredResults = searchQuery.trim()
    ? searchableRoutes.filter(item =>
        item.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.path.toLowerCase().includes(searchQuery.toLowerCase())
      )
    : []

  const canViewAlerts = hasModule('system_alerts')

  useEffect(() => {
    if (authLoading || !canViewAlerts) {
      setNotifications([])
      return
    }
    api.get<any>('/api/system/alerts')
      .then(data => {
        const list = Array.isArray(data) ? data : (Array.isArray(data?.alerts) ? data.alerts : [])
        setNotifications(list.map((item: any) => ({
          id: String(item.id),
          text: item.title || item.description || '',
          time: item.time || item.event_time || item.created_at || '',
          unread: item.status === 'pending' || item.status === 'new' || item.status === 'processing',
        })).slice(0, 10))
      })
      .catch((err) => { console.error('[顶栏] 告警通知加载失败', err) })
  }, [authLoading, canViewAlerts])

  const handleMarkAllRead = async () => {
    setNotifications(prev => prev.map(n => ({ ...n, unread: false })))
    try {
      await api.post('/api/v1/alerts/events/resolve-all', {})
    } catch {
      // 仅本地标记动态告警或无写权限角色时忽略服务端错误
    }
  }

  useEffect(() => {
    if (!showNotifications && !showSearch) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowNotifications(false)
        setShowSearch(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showNotifications, showSearch])

  const pageTitle = routeLabels[location.pathname] ?? '主页'

  // 点击外部关闭通知与退出菜单
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (userAreaRef.current && !userAreaRef.current.contains(e.target as Node)) {
        setShowLogout(false)
      }
      if (notifAreaRef.current && !notifAreaRef.current.contains(e.target as Node)) {
        setShowNotifications(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const handleLogout = async () => {
    try {
      await api.post('/api/auth/logout')
    } catch { /* ignore */ }
    navigate('/sign-in')
  }

  return (
    <header className="relative z-30 flex h-16 shrink-0 items-center gap-3 border-b border-(--glass-border) bg-(--glass-bg) backdrop-blur-md px-4 lg:px-6">
      {/* Left: hamburger + breadcrumb */}
      <button
        onClick={toggleSidebar}
        className="rounded-[9px] p-2 text-(--text-muted) transition-colors hover:bg-(--hover-bg) hover:text-(--text-primary)"
      >
        <Menu className="h-4.5 w-4.5" />
      </button>

      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <BrandLogo variant="mark" size={20} className="hidden sm:inline-flex" />
        <span className="hidden text-(--text-subtle) sm:inline">/</span>
        {location.pathname.startsWith('/ai-ops') && (
          <>
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-orbit-accent-deep/40 bg-orbit-accent/30 px-1.5 py-0.5 text-[10.5px] font-bold text-orbit-ink dark:bg-orbit-accent/15 dark:text-orbit-accent">
              <span className="h-1.5 w-1.5 rounded-full bg-orbit-accent-deep" />
              AI 运营
            </span>
            <span className="text-(--text-subtle)">/</span>
          </>
        )}
        <span className="truncate font-semibold tracking-tight text-(--text-primary)">{pageTitle}</span>
      </div>

      {/* 场次选择器仅在「按场次取数」的页面显示，全局看板不提供无效切换 */}
      {['/ai-ops/session/', '/ai-ops/finance/pnl'].some((p) => location.pathname.startsWith(p)) && (
        <div className="ml-2 hidden sm:block">
          <AiOpsSessionSelector />
        </div>
      )}

      {/* Platform & Shop Quick Selector */}
      <div className="ml-2 hidden sm:block">
        <PlatformShopSelector />
      </div>

      {/* Global Command/Search Palette — 40px 胶囊，位于中部 */}
      <div className="ml-1 hidden flex-1 md:flex md:max-w-105">
        <GlobalSearch />
      </div>

      {/* Right: actions */}
      <div className="ml-auto flex items-center gap-0.5">
        {/* AI 副驾：墨黑胶囊 + 荧光绿在线点 + ⌘J 提示，与右下角悬浮钮构成双入口 */}
        <button
          onClick={toggleCopilot}
          title="打开 AI 副驾（快捷键 ⌘J / Ctrl+J）"
          className="mr-1 hidden items-center gap-1.5 rounded-full border border-orbit-ink bg-orbit-ink py-1.5 pl-2.5 pr-2 text-[11px] font-bold text-orbit-accent shadow-[0_2px_10px_-2px_rgba(20,20,20,0.35)] transition-transform hover:scale-104 active:scale-95 dark:border-orbit-border2 dark:bg-orbit-surface2 sm:inline-flex"
        >
          <span className="relative flex h-1.5 w-1.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-orbit-accent opacity-70" />
            <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-orbit-accent" />
          </span>
          <Sparkles className="h-3 w-3" />
          AI 副驾
          <kbd className="rounded-[4px] bg-white/10 px-1 py-px font-sans text-[9.5px] font-semibold text-white/70">⌘J</kbd>
        </button>

        {/* Search */}
        <button
          onClick={() => { setShowSearch(true); setSearchQuery('') }}
          className="rounded-[7px] p-2 text-(--text-muted) transition-colors hover:bg-(--hover-bg) hover:text-(--text-primary)"
        >
          <Search className="h-4.25 w-4.25" />
        </button>

        {/* Notifications */}
        <div className="relative" ref={notifAreaRef}>
          <button
            onClick={() => setShowNotifications(o => !o)}
            className="relative rounded-[7px] p-2 text-(--text-muted) transition-colors hover:bg-(--hover-bg) hover:text-(--text-primary)"
          >
            <Bell className="h-4.25 w-4.25" />
            {unreadCount > 0 && (
              <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-orbit-primary ring-2 ring-orbit-surface" />
            )}
          </button>

          <AnimatePresence>
            {showNotifications && (
                <motion.div
                  initial={{ opacity: 0, y: -8, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.97 }}
                  transition={{ duration: 0.15 }}
                  className="absolute right-0 top-full z-50 mt-2 w-80 overflow-hidden rounded-xl border border-orbit-border bg-orbit-surface shadow-[0_18px_50px_-20px_rgba(23,23,23,0.35)]"
                >
                  <div className="flex items-center justify-between border-b border-orbit-border px-4 py-3">
                    <p className="text-[13px] font-bold tracking-tight text-(--text-primary)">通知</p>
                    <span className="rounded-[4px] bg-orbit-primary/10 px-1.5 py-0.5 text-[10.5px] font-bold text-orbit-primary dark:text-orbit-primary-light">
                      {unreadCount} 条未读
                    </span>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-orbit-border">
                    {notifications.length === 0 ? (
                      <p className="px-4 py-6 text-center text-[12px] text-(--text-muted)">暂无未决告警通知</p>
                    ) : notifications.map(n => (
                      <div
                        key={n.id}
                        className={cn(
                          'flex items-start gap-3 px-4 py-3 transition-colors hover:bg-(--hover-bg3)',
                          n.unread && 'bg-orbit-primary/[0.04]'
                        )}
                      >
                        <div className={cn(
                          'mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full',
                          n.unread ? 'bg-orbit-primary' : 'bg-orbit-border2'
                        )} />
                        <div className="min-w-0">
                          <p className="truncate text-[12.5px] text-(--text-secondary)">{n.text}</p>
                          <p className="mt-0.5 text-[10.5px] text-(--text-subtle)">{n.time}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-orbit-border px-4 py-2.5 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={handleMarkAllRead}
                      disabled={unreadCount === 0}
                      className="text-[11.5px] font-semibold text-orbit-primary hover:underline disabled:opacity-40 disabled:no-underline dark:text-orbit-primary-light"
                    >
                      全部标记为已读
                    </button>
                    {canViewAlerts && (
                      <button
                        type="button"
                        onClick={() => { setShowNotifications(false); navigate('/system/alerts') }}
                        className="text-[11px] text-(--text-muted) hover:text-(--text-primary)"
                      >
                        进入异常中心 →
                      </button>
                    )}
                  </div>
                </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Theme toggle */}
        <button
          onClick={toggleTheme}
          title={theme === 'dark' ? '切换为浅色模式' : '切换为深色模式'}
          aria-label={theme === 'dark' ? '切换为浅色模式' : '切换为深色模式'}
          className="rounded-[7px] p-2 text-(--text-muted) transition-colors hover:bg-(--hover-bg) hover:text-(--text-primary)"
        >
          {theme === 'dark' ? <Sun className="h-4.25 w-4.25" /> : <Moon className="h-4.25 w-4.25" />}
        </button>

        {/* User avatar with logout */}
        <div className="relative" ref={userAreaRef}>
          <div
            className="ml-2 flex h-8 w-8 cursor-pointer items-center justify-center rounded-[7px] bg-orbit-primary text-[11.5px] font-extrabold text-white transition-transform hover:scale-104"
            onClick={() => setShowLogout(v => !v)}
          >
            {user?.realName?.trim().charAt(0) || user?.username?.charAt(0) || '用'}
          </div>
          <AnimatePresence>
            {showLogout && (
              <motion.div
                initial={{ opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 top-full mt-2 w-36"
              >
                <button
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2 rounded-md border border-orbit-border bg-orbit-surface px-3 py-2 text-[12.5px] font-medium text-(--text-muted) transition-colors hover:border-orbit-danger/35 hover:text-orbit-danger"
                >
                  <LogOut className="h-4 w-4" />
                  <span>退出</span>
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* Search modal (Portaled to body so header backdrop-blur doesn't clip fixed inset-0) */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {showSearch && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-50 flex items-start justify-center bg-orbit-ink/45 px-4 pt-24 backdrop-blur-[2px]"
              onClick={() => setShowSearch(false)}
            >
              <motion.div
                initial={{ y: -20, opacity: 0, scale: 0.97 }}
                animate={{ y: 0, opacity: 1, scale: 1 }}
                exit={{ y: -20, opacity: 0, scale: 0.97 }}
                transition={{ duration: 0.2 }}
                className="w-full max-w-xl overflow-hidden rounded-xl border border-orbit-border bg-orbit-surface shadow-[0_24px_70px_-24px_rgba(23,23,23,0.4)]"
                onClick={e => e.stopPropagation()}
              >
                <div className="flex items-center gap-3 border-b border-orbit-border px-4 py-3.5">
                  <Search className="h-4.5 w-4.5 shrink-0 text-(--text-subtle)" />
                  <input
                    autoFocus
                    type="text"
                    placeholder="搜索页面、数据、功能..."
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && filteredResults.length > 0) {
                        navigate(filteredResults[0].path)
                        setShowSearch(false)
                        setSearchQuery('')
                      }
                    }}
                    className="flex-1 bg-transparent text-[13.5px] text-(--text-primary) outline-none placeholder:text-(--text-subtle)"
                  />
                  <button onClick={() => { setShowSearch(false); setSearchQuery('') }} className="text-(--text-subtle) hover:text-(--text-primary)">
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="max-h-80 overflow-y-auto px-3 py-3">
                  {searchQuery.trim() ? (
                    filteredResults.length > 0 ? (
                      <div className="space-y-0.5">
                        <p className="mb-2 px-2 text-[10px] font-bold uppercase tracking-[0.12em] text-(--text-subtle)">搜索结果</p>
                        {filteredResults.map(item => (
                          <div
                            key={item.path}
                            onClick={() => { navigate(item.path); setShowSearch(false); setSearchQuery('') }}
                            className="flex cursor-pointer items-center gap-3 rounded-[7px] px-3 py-2.5 transition-colors hover:bg-(--hover-bg)"
                          >
                            <span className="text-[13px] text-(--text-secondary)">{item.label}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="py-6 text-center text-[13px] text-(--text-muted)">未找到匹配结果</p>
                    )
                  ) : (
                    <>
                      <p className="mb-2 px-2 text-[10px] font-bold uppercase tracking-[0.12em] text-(--text-subtle)">快捷入口</p>
                      <div className="space-y-0.5">
                        {searchableRoutes.slice(0, 5).map(item => (
                          <div
                            key={item.path}
                            onClick={() => { navigate(item.path); setShowSearch(false); setSearchQuery('') }}
                            className="flex cursor-pointer items-center gap-3 rounded-[7px] px-3 py-2.5 transition-colors hover:bg-(--hover-bg)"
                          >
                            <span className="text-[13px] text-(--text-secondary)">{item.label}</span>
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </header>
  )
}