/**
 * CopilotContext.tsx — 全局 CoAgent 页面上下文协议（对标 CopilotKit useCoAgent）
 *
 * 作用：
 *   1. 全站任意页面无需重复写浮窗逻辑，Layout.tsx 统一挂载 GlobalFloatingCopilot。
 *   2. 各业务页可通过 useCopilotPageContext() 静默注册当前页面域、实体焦点、推荐提问及审批后刷新回调。
 *   3. 浮窗默认彻底收起，仅通过右下角纯机器人图标或 ⌘J 打开。
 */

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface CopilotPageContextConfig {
  /** 业务域（用于智能路由与上下文标识） */
  domain?: string
  /** 当前页面标题 */
  label?: string
  /** 当前页面关键实体描述（如场次、规则名、决策案号） */
  contextLabel?: string
  /** 关联场次 ID */
  sessionId?: number | null
  /** 关联日期 */
  date?: string
  /** 页内实时数据摘要（静默传给 AI，不在 UI 头部展示文字） */
  summary?: string
  /** 当前页定制快捷提问（最多 3 条） */
  quickPrompts?: string[]
  /** HITL 就地审批执行后刷新当前页数据的回调 */
  onActionSuccess?: () => void
}

interface CopilotContextValue {
  open: boolean
  setOpen: (next: boolean) => void
  toggle: () => void
  pageConfig: CopilotPageContextConfig
  setPageConfig: (config: CopilotPageContextConfig) => void
  notifyActionSuccess: () => void
}

const CopilotContext = createContext<CopilotContextValue | null>(null)

export function CopilotProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [pageConfig, setPageConfig] = useState<CopilotPageContextConfig>({})
  const actionCallbackRef = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    actionCallbackRef.current = pageConfig.onActionSuccess
  }, [pageConfig.onActionSuccess])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        setOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const toggle = useCallback(() => setOpen((prev) => !prev), [])
  const notifyActionSuccess = useCallback(() => {
    actionCallbackRef.current?.()
  }, [])

  const value = useMemo<CopilotContextValue>(
    () => ({ open, setOpen, toggle, pageConfig, setPageConfig, notifyActionSuccess }),
    [open, pageConfig, toggle, notifyActionSuccess],
  )

  return <CopilotContext.Provider value={value}>{children}</CopilotContext.Provider>
}

export function useCopilot() {
  const ctx = useContext(CopilotContext)
  if (!ctx) {
    throw new Error('useCopilot must be used inside CopilotProvider')
  }
  return ctx
}

/** 各业务页静默注册页内焦点上下文与快捷提问 */
export function useCopilotPageContext(config: CopilotPageContextConfig) {
  const ctx = useContext(CopilotContext)
  const { domain, label, contextLabel, sessionId, date, summary, quickPrompts, onActionSuccess } = config
  const callbackRef = useRef(onActionSuccess)
  callbackRef.current = onActionSuccess
  const promptsKey = (quickPrompts || []).join('\u0001')

  useEffect(() => {
    if (!ctx) return
    ctx.setPageConfig({
      domain,
      label,
      contextLabel,
      sessionId,
      date,
      summary,
      quickPrompts: promptsKey ? promptsKey.split('\u0001') : undefined,
      onActionSuccess: () => callbackRef.current?.(),
    })
    return () => {
      ctx.setPageConfig({})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domain, label, contextLabel, sessionId, date, summary, promptsKey])
}
