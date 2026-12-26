import React, { useState, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Sparkles, ArrowRight, X, FileText, SunMoon } from 'lucide-react'
import { NAV_GROUP_TITLES, NAV_MANIFEST } from '@/data/route-manifest'
import { useAuth } from '@/hooks/useAuth'
import { usePlatform } from '@/hooks/usePlatform'
import { useTheme } from '@/hooks/useTheme'
import { cn } from '@/utils/cn'

interface SearchItem {
  id: string
  title: string
  category: string
  url?: string
  action?: () => void
  keywords: string[]
}

const EXTRA_SEARCH_ITEMS: SearchItem[] = [
  { id: 'ai-cockpit', title: '今天的变化（今日作战大盘）', category: 'AI 运营', url: '/ai-ops/cockpit', keywords: ['作战', '今天', '驾驶舱', 'ai'] },
  { id: 'ai-studio', title: 'Decision Studio（方案比选决策台）', category: 'AI 运营', url: '/ai-ops/decision-studio', keywords: ['决策', '方案', '比选'] },
  { id: 'ai-sandbox', title: 'GMV 与投流预测沙盘', category: 'AI 运营', url: '/ai-ops/forecast-sandbox', keywords: ['预测', '沙盘', '弹性'] },
  { id: 'ai-chat', title: 'AI 商业决策副驾（全屏工作台）', category: 'AI 运营', url: '/ai-ops/chat', keywords: ['ai', '助手', '聊天', '归因'] },
  { id: 'ai-inbox', title: '待办审批中心', category: 'AI 运营', url: '/ai-ops/inbox', keywords: ['审批', '待办', 'hitl'] },
  { id: 'ai-pnl', title: '利润与单位经济 P&L', category: 'AI 运营', url: '/ai-ops/finance/pnl', keywords: ['利润', 'pnl', '瀑布', '成本'] },
  { id: 'ai-live', title: '直播盯盘驾驶舱', category: 'AI 运营', url: '/ai-ops/session/live-watch', keywords: ['盯盘', '实时', '直播'] },
  { id: 'ai-review', title: '单场五段复盘', category: 'AI 运营', url: '/ai-ops/session/review', keywords: ['复盘', '漏斗'] },
]

export const GlobalSearch: React.FC = () => {
  const navigate = useNavigate()
  const { hasModule, hasAnyModule, featureScope } = useAuth()
  const { currentPlatform } = usePlatform()
  const { theme, toggle: toggleTheme } = useTheme()
  const [isOpen, setIsOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setIsOpen((prev) => !prev)
      } else if (e.key === 'Escape') {
        setIsOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  useEffect(() => {
    if (isOpen) {
      setActiveIdx(0)
      setTimeout(() => inputRef.current?.focus(), 40)
    } else {
      setQuery('')
    }
  }, [isOpen])

  const allItems = useMemo<SearchItem[]>(() => {
    const navItems: SearchItem[] = NAV_MANIFEST.filter((entry) => {
      if (featureScope !== 'full' && entry.feature === 'full') return false
      if (entry.platforms?.length && currentPlatform?.platform_code && !entry.platforms.includes(currentPlatform.platform_code)) {
        return false
      }
      if (entry.anyModules?.length) return hasAnyModule(entry.anyModules)
      if (entry.module) return hasModule(entry.module)
      return true
    }).map((entry) => ({
      id: `nav:${entry.href}`,
      title: entry.label,
      category: entry.parent ? `${NAV_GROUP_TITLES[entry.group]} · ${entry.parent}` : NAV_GROUP_TITLES[entry.group],
      url: entry.redirect || entry.href,
      keywords: [entry.label, entry.href, entry.parent || '', NAV_GROUP_TITLES[entry.group]],
    }))

    const commandActions: SearchItem[] = [
      {
        id: 'cmd-theme',
        title: theme === 'dark' ? '切换为浅色工作区（Snow White）' : '切换为深色墨黑模式（Ink Black）',
        category: '快捷指令',
        action: toggleTheme,
        keywords: ['theme', '主题', '浅色', '深色', '暗色', '亮色'],
      },
    ]

    const seen = new Set<string>()
    return [...EXTRA_SEARCH_ITEMS, ...navItems, ...commandActions].filter((it) => {
      const k = it.url || it.id
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [featureScope, currentPlatform?.platform_code, hasAnyModule, hasModule, theme, toggleTheme])

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return allItems.slice(0, 10)
    return allItems
      .filter(
        (it) =>
          it.title.toLowerCase().includes(q) ||
          it.category.toLowerCase().includes(q) ||
          it.keywords.some((k) => k.toLowerCase().includes(q))
      )
      .slice(0, 14)
  }, [allItems, query])

  const runItem = (item: SearchItem) => {
    setIsOpen(false)
    if (item.action) {
      item.action()
    } else if (item.url) {
      navigate(item.url)
    }
  }

  const handleAskAi = () => {
    setIsOpen(false)
    navigate(`/ai-ops/chat?q=${encodeURIComponent(query)}`)
  }

  return (
    <>
      <button
        onClick={() => setIsOpen(true)}
        className="flex h-9 w-full items-center gap-2.5 rounded-lg border border-orbit-border bg-orbit-surface2/80 px-3 text-[12px] text-[var(--text-muted)] transition-colors hover:border-orbit-border2 hover:bg-orbit-surface2 hover:text-[var(--text-secondary)]"
      >
        <Search className="h-3.5 w-3.5 shrink-0" />
        <span className="hidden truncate sm:inline">搜索全站页面、指令或向 AI 提问...</span>
        <span className="truncate sm:hidden">搜索...</span>
        <kbd className="ml-auto hidden shrink-0 items-center rounded border border-[var(--border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-subtle)] sm:inline-flex">
          ⌘K
        </kbd>
      </button>

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-orbit-ink/45 p-4 pt-20 backdrop-blur-[2px]" onClick={() => setIsOpen(false)}>
          <div
            className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-[0_24px_70px_-24px_rgba(23,23,23,0.4)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 border-b border-[var(--border)] p-4">
              <Search className="h-[18px] w-[18px] shrink-0 text-[var(--text-subtle)]" />
              <input
                ref={inputRef}
                type="text"
                placeholder="输入页面名（如 净ROI / 排班 / 合规）、指令，或向 AI 提问..."
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setActiveIdx(0)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setActiveIdx((i) => Math.min(Math.max(filteredItems.length - 1, 0), i + 1))
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setActiveIdx((i) => Math.max(0, i - 1))
                  } else if (e.key === 'Enter' && filteredItems[activeIdx]) {
                    e.preventDefault()
                    runItem(filteredItems[activeIdx])
                  }
                }}
                className="w-full bg-transparent text-[13.5px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-subtle)]"
              />
              <button
                onClick={() => setIsOpen(false)}
                className="rounded-lg p-1 text-[var(--text-subtle)] hover:bg-[var(--hover-bg)] hover:text-[var(--text-primary)]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-96 overflow-y-auto p-2 space-y-1">
              {filteredItems.map((item, idx) => (
                <button
                  key={item.id}
                  onClick={() => runItem(item)}
                  className={cn(
                    'flex w-full items-center justify-between rounded-xl px-3 py-2 text-left transition-colors',
                    idx === activeIdx ? 'bg-orbit-surface2' : 'hover:bg-[var(--hover-bg)]'
                  )}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--surface2)] text-[var(--text-muted)]">
                      {item.action ? <SunMoon className="h-3.5 w-3.5 text-orbit-primary" /> : <FileText className="h-3.5 w-3.5" />}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[var(--text-primary)]">{item.title}</p>
                      <p className="truncate text-[11px] text-[var(--text-subtle)]">{item.category}</p>
                    </div>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-subtle)]" />
                </button>
              ))}

              {query.trim() && (
                <button
                  onClick={handleAskAi}
                  className="mt-1 flex w-full items-center justify-between rounded-xl border border-orbit-accent-deep/35 bg-orbit-accent/25 px-3 py-2.5 text-left text-orbit-ink transition-colors hover:bg-orbit-accent/40 dark:bg-orbit-accent/15 dark:text-orbit-accent"
                >
                  <div className="flex items-center gap-3">
                    <Sparkles className="h-4 w-4 shrink-0 text-status-ai" />
                    <div>
                      <p className="text-[13px] font-semibold">直接向 AI 副驾提问：「{query}」</p>
                      <p className="text-[11px] opacity-75">打开完整 AI 助手并结合证据链作答</p>
                    </div>
                  </div>
                  <ArrowRight className="h-4 w-4" />
                </button>
              )}

              {filteredItems.length === 0 && !query.trim() && (
                <div className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                  未找到匹配的菜单或指令
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface2)] px-4 py-2 text-[11px] text-[var(--text-subtle)]">
              <span>已索引 {allItems.length} 个功能入口 · ↑↓ 选择 · Enter 打开</span>
              <span>ESC 关闭</span>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
