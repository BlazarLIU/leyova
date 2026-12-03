/**
 * GlobalFloatingCopilot.tsx — 全站右下角常驻悬浮 AI 助手（Nexus 浮窗架构 + 纯机器人形象）
 *
 * 严格遵循体验约束：
 *   1. 默认收起状态：仅在右下角渲染纯机器人 PNG（/brand/ai-mascot.png），不带任何文字标签；
 *   2. 顶栏不放冗余展开按钮；未点击时绝不展开；点开图标本身不触发任何网络请求或记录；
 *   3. 点击后以独立 fixed 浮窗在右下角弹出，高度上限锁定 min(520px, 56vh)，
 *      顶部上限停在视口中下区，不遮挡顶栏/KPI 卡，也绝不挤压页面布局；
 *   4. 按当前页面路径隔离独立会话线程，避免在 A 页的提问串显示到 B 页；
 *   5. 标题栏极简（● Leyova AI 助手），不在界面上展示“已绑定本页上下文”等冗余提示；
 *   6. 全部 React Hook 必须在任意条件渲染之前无条件执行，避免切页时 Hook 数量不一致。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { AnimatePresence, motion } from 'framer-motion'
import {
  Activity,
  BookOpen,
  ClipboardCheck,
  ExternalLink,
  FileSpreadsheet,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  X,
} from 'lucide-react'
import { api, ApiError } from '@/services/api'
import { shanghaiToday } from '@/utils/date'
import { useCopilot } from '@/contexts/CopilotContext'
import { usePlatform } from '@/hooks/usePlatform'
import { useAiOpsSession } from '@/contexts/AiOpsSessionContext'
import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { HitlCard, UiBlockCard } from '@/components/ai/AssistantBlocks'
import { NAV_MANIFEST } from '@/data/route-manifest'
import { toast } from '@/utils/toast'
import { cn } from '@/utils/cn'
import type { ChatAttachment, ChatHitlRequest, ChatUiBlock } from '@/types'

interface Citation {
  seq: number
  document_name?: string | null
  snippet?: string | null
  score?: number | string | null
}

interface FloatingMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  pending?: boolean
  failed?: boolean
  trace?: string[]
  citations?: Citation[]
  blocks?: ChatUiBlock[]
  hitl?: ChatHitlRequest[]
  attachments?: ChatAttachment[]
  runId?: string
}

const COPILOT_WORKFLOW_SHORTCUTS = [
  { key: 'pre_live_inspection', label: '每日开播前全链路巡检闭环' },
  { key: 'anomaly_root_cause_closure', label: '经营异动归因与合规排查闭环' },
] as const

interface PageThreadState {
  messages: FloatingMessage[]
  conversationId?: string
}

const ROUTE_TITLES = new Map<string, string>(NAV_MANIFEST.map((e) => [e.href, e.label]))

function inferRouteMeta(pathname: string): { label: string; domain: string; quickPrompts: string[] } {
  const manifestTitle = ROUTE_TITLES.get(pathname)

  if (pathname.startsWith('/compliance')) {
    return {
      label: manifestTitle || '合规风控',
      domain: 'compliance_advisor',
      quickPrompts: ['近期有哪些高危未读新规？', '主播话术红线有哪些重点要注意？', '归纳当前类目的合规改造建议'],
    }
  }
  if (pathname.startsWith('/ops/net-roi') || pathname.startsWith('/ai-ops/finance')) {
    return {
      label: manifestTitle || '净利与财务分析',
      domain: 'finance',
      quickPrompts: ['近 14 天真实净 ROI 与成本覆盖如何？', '哪些店铺/日期净利润为负需要排查？', '保本 ROI 测算需要注意什么口径？'],
    }
  }
  if (pathname.startsWith('/ai-ops/decision-studio') || pathname.startsWith('/ai-ops/governance/cases') || pathname.startsWith('/ai-ops/session/actions')) {
    return {
      label: manifestTitle || '决策与治理台',
      domain: 'business_analyst',
      quickPrompts: ['当前有哪些待拍板决策案？', '总结待审批方案的风险与预期收益', '哪些改进行动项逾期或需优先推进？'],
    }
  }
  if (pathname.startsWith('/ai-ops/session/live-watch') || pathname.startsWith('/overview/live-monitor')) {
    return {
      label: manifestTitle || '盯盘驾驶舱',
      domain: 'live_ops',
      quickPrompts: ['本场当前最大风险是什么？', '距离目标差额还差多少？', '现在最该调整的一个动作是什么？'],
    }
  }
  if (pathname.startsWith('/ai-ops/session/review') || pathname.startsWith('/review')) {
    return {
      label: manifestTitle || '单场复盘',
      domain: 'live_ops',
      quickPrompts: ['本场未达成目标的主因是什么？', '哪个漏斗环节最值得优先改进？', '给我 3 条明日可执行动作'],
    }
  }
  if (pathname.startsWith('/ai-ops/media') || pathname.startsWith('/insights') || pathname.startsWith('/shop/kuaishou')) {
    return {
      label: manifestTitle || '投放与流量协同',
      domain: 'ads_ops',
      quickPrompts: ['当前投放 ROI 是否健康？', '是否应该调整预算？给出依据', '哪些计划或渠道需要优先优化？'],
    }
  }
  if (
    pathname.startsWith('/ai-ops/assortment') ||
    pathname.startsWith('/shop/products') ||
    pathname.startsWith('/ops/inventory') ||
    pathname.startsWith('/ops/session-products')
  ) {
    return {
      label: manifestTitle || '选品与货盘',
      domain: 'merchandising',
      quickPrompts: ['目前有哪些低库存或缺货预警 SKU？', '哪些爆品/高毛利商品最值得重点排品？', '帮我梳理早/晚场排品结构建议'],
    }
  }
  if (pathname.startsWith('/ops/after-sales') || pathname.startsWith('/ops/customer-service')) {
    return {
      label: manifestTitle || '售后与客服治理',
      domain: 'after_sales',
      quickPrompts: ['近期售后退款与工单集中原因有哪些？', '客服响应与差评率有什么异常？', '给出降低退款率的优先整改建议'],
    }
  }
  if (pathname.startsWith('/anchors') || pathname.startsWith('/ai-ops/people') || pathname.startsWith('/live/')) {
    return {
      label: manifestTitle || '主播与排班达成',
      domain: 'live_ops',
      quickPrompts: ['近期主播业绩排行与个人达成如何？', '晚黄金时段建议安排哪位主播？', '如何提升主播停留时长与互动转化？'],
    }
  }
  if (pathname.startsWith('/data/')) {
    return {
      label: manifestTitle || '数据治理与导入',
      domain: 'data_quality',
      quickPrompts: ['近期数据导入和质量校验有哪些异常？', '各平台核心日报是否已完整同步？', '解释当前数据隔离与口径校验规则'],
    }
  }
  if (pathname.startsWith('/system/')) {
    return {
      label: manifestTitle || '系统与运维治理',
      domain: 'system_ops',
      quickPrompts: ['当前有哪些未处理的高危系统告警？', '总结待完成的改进任务与审计重点', '检查当前 AI 服务与合规巡检健康状态'],
    }
  }
  return {
    label: manifestTitle || '经营工作台',
    domain: 'business_analyst',
    quickPrompts: ['今天整体 GMV 与达成趋势怎么样？', '最近有哪些经营异常或风险需要处理？', '给我 3 条今日优先优化建议'],
  }
}

export function GlobalFloatingCopilot() {
  const { open, setOpen, pageConfig, notifyActionSuccess } = useCopilot()
  const { pathname, search } = useLocation()
  const { currentPlatform, currentShop } = usePlatform()
  const { selectedSessionId } = useAiOpsSession()

  // 按当前页面路由隔离独立会话状态，防止在 A 页的记录带到 B 页
  const threadKey = pathname || '/'
  const [threads, setThreads] = useState<Record<string, PageThreadState>>({})
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [pendingAttachments, setPendingAttachments] = useState<ChatAttachment[]>([])

  const bottomRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  const currentThread = threads[threadKey]
  const messages = currentThread?.messages ?? []
  const conversationId = currentThread?.conversationId

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (open) bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, open, streaming])

  const routeMeta = useMemo(() => inferRouteMeta(pathname), [pathname])
  const effectiveLabel = pageConfig.label || routeMeta.label
  const effectiveDomain = pageConfig.domain || routeMeta.domain
  const quickPrompts = pageConfig.quickPrompts?.length ? pageConfig.quickPrompts : routeMeta.quickPrompts
  const isFullChatPage = pathname === '/ai/chat' || pathname === '/ai-ops/chat'

  const updateAssistantForKey = useCallback(
    (targetKey: string, id: string, patch: Partial<FloatingMessage>) => {
      setThreads((prev) => {
        const cur = prev[targetKey] || { messages: [] }
        return {
          ...prev,
          [targetKey]: {
            ...cur,
            messages: cur.messages.map((m) => (m.id === id ? { ...m, ...patch } : m)),
          },
        }
      })
    },
    [],
  )

  const handleSelectFiles = useCallback(async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const next: ChatAttachment[] = []
    for (const file of Array.from(fileList).slice(0, 4)) {
      if (file.size > 10 * 1024 * 1024) {
        toast.error(`附件 ${file.name} 超过 10MB 限制`)
        continue
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
        reader.onerror = () => resolve('')
        reader.readAsDataURL(file)
      })
      if (dataUrl) {
        next.push({
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataUrl,
          sizeBytes: file.size,
        })
      }
    }
    if (next.length > 0) setPendingAttachments((prev) => [...prev, ...next].slice(0, 4))
  }, [])

  const streamRun = useCallback(
    async (targetKey: string, runId: string, assistantId: string) => {
      const controller = new AbortController()
      abortRef.current = controller
      let full = ''
      let cursor = 0
      let terminal = false
      let retries = 0
      let trace: string[] = []
      let blocks: ChatUiBlock[] = []
      let hitl: ChatHitlRequest[] = []

      const pushTrace = (label: string) => {
        if (!label || trace.includes(label)) return
        trace = [...trace, label]
        updateAssistantForKey(targetKey, assistantId, { trace })
      }

      while (!terminal && retries < 4) {
        const response = await fetch(`/api/v1/assistant/runs/${runId}/events?cursor=${cursor}`, {
          credentials: 'include',
          headers: { Accept: 'text/event-stream' },
          signal: controller.signal,
        })
        if (!response.ok || !response.body) throw new ApiError(`HTTP ${response.status}`, response.status)

        const reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        let streamDone = false

        while (!streamDone) {
          const { value, done } = await reader.read()
          streamDone = done
          buffer += decoder.decode(value || new Uint8Array(), { stream: !done })
          const frames = buffer.split('\n\n')
          buffer = frames.pop() || ''

          for (const frame of frames) {
            const line = frame.split('\n').find((l) => l.startsWith('data: '))
            if (!line) continue
            let event: Record<string, any>
            try {
              event = JSON.parse(line.slice(6).trim())
            } catch {
              continue
            }
            if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq)

            switch (event.type) {
              case 'intent.detected':
                pushTrace(`意图：${event.intent}（${event.source || 'rules'}）`)
                break
              case 'plan.ready':
              case 'plan.created':
                pushTrace(`规划完成：${event.intent || '受控分析路径'}`)
                break
              case 'lead.decomposed':
                pushTrace(`Lead 协同：${(event.tasks || []).map((t: any) => t.label).join('、') || '多域拆解'}`)
                break
              case 'subagent.started':
                pushTrace(`子代理 ${event.label || event.domainLabel || event.domain} 开始`)
                break
              case 'subagent.completed':
                pushTrace(`子代理 ${event.domainLabel || event.domain} ${event.ok === false ? '异常' : '完成'}`)
                break
              case 'step.started':
              case 'tool.called':
                pushTrace(`${event.tool || event.toolName || 'tool'}：${event.purpose || '受控查数'}`)
                break
              case 'step.completed':
                if (event.status === 'failed') pushTrace(`${event.tool || 'tool'}：执行失败`)
                break
              case 'memory.applied':
                if (Number(event.count) > 0) pushTrace(`已应用 ${event.count} 条记忆`)
                break
              case 'citations.retrieved':
                if (Number(event.count) > 0) pushTrace(`召回 ${event.count} 条知识引用`)
                break
              case 'llm.fallback':
                pushTrace(`模型回落：${event.reason || '规则兜底'}`)
                break
              case 'context.compressed':
                pushTrace('已压缩长对话上下文')
                break
              case 'hitl.request': {
                const req = (event.payload || event) as ChatHitlRequest
                hitl = [...hitl, req]
                updateAssistantForKey(targetKey, assistantId, { hitl })
                break
              }
              case 'ui.block': {
                const nextBlocks = (event.payload?.blocks || event.blocks) as ChatUiBlock[] | undefined
                if (Array.isArray(nextBlocks)) {
                  blocks = nextBlocks
                  updateAssistantForKey(targetKey, assistantId, { blocks })
                }
                break
              }
              case 'answer.delta': {
                if (typeof event.delta === 'string' && event.delta.length > 0) {
                  full += event.delta
                  updateAssistantForKey(targetKey, assistantId, { content: full })
                } else if (typeof event.content === 'string' && event.content.length > 0) {
                  full = event.content
                  updateAssistantForKey(targetKey, assistantId, { content: full })
                }
                break
              }
              case 'run.completed':
              case 'run.cancelled':
                terminal = true
                break
              case 'run.failed':
                throw new Error(String(event.message || '生成回复失败'))
            }
          }
        }

        if (!terminal) {
          retries += 1
          await new Promise((resolve) => setTimeout(resolve, 700))
        }
      }
      return full
    },
    [updateAssistantForKey],
  )

  const handleSend = useCallback(
    async (text?: string) => {
      const content = (text ?? input).trim()
      if ((!content && pendingAttachments.length === 0) || streaming) return

      const targetKey = threadKey
      const attachmentsToSend = [...pendingAttachments]
      const userMsgId = `u-${Date.now()}`
      const assistantId = `a-${Date.now()}`
      const existingConvId = threads[targetKey]?.conversationId

      setThreads((prev) => {
        const cur = prev[targetKey] || { messages: [] }
        return {
          ...prev,
          [targetKey]: {
            ...cur,
            messages: [
              ...cur.messages,
              { id: userMsgId, role: 'user', content: content || '请分析附件内容', attachments: attachmentsToSend },
              { id: assistantId, role: 'assistant', content: '', pending: true },
            ],
          },
        }
      })
      setInput('')
      setPendingAttachments([])
      setStreaming(true)

      let startedRunId: string | undefined
      try {
        const autoSummary = [
          pageConfig.summary || pageConfig.contextLabel,
          currentShop?.name ? `店铺:${currentShop.name}` : '',
          search ? `筛选参数:${search}` : '',
        ]
          .filter(Boolean)
          .join('；')

        const started = await api.post<{ runId: string; conversationId: string }>('/assistant/runs', {
          message: content || '请分析我上传的附件内容',
          conversationId: existingConvId,
          idempotencyKey: `float-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          attachments: attachmentsToSend.length > 0 ? attachmentsToSend : undefined,
          pageContext: {
            path: pathname,
            title: effectiveLabel,
            domain: effectiveDomain,
            platformCode: currentPlatform?.platform_code,
            sessionId: pageConfig.sessionId ?? selectedSessionId ?? null,
            date: pageConfig.date || shanghaiToday(0),
            summary: autoSummary || undefined,
          },
        })
        startedRunId = started.runId

        setThreads((prev) => {
          const cur = prev[targetKey] || { messages: [] }
          return {
            ...prev,
            [targetKey]: {
              ...cur,
              conversationId: started.conversationId,
            },
          }
        })

        const reply = await streamRun(targetKey, started.runId, assistantId)
        const detail = await api.get<{ citations?: Citation[] }>(`/assistant/runs/${started.runId}`).catch(() => null)
        if (!mountedRef.current) return
        updateAssistantForKey(targetKey, assistantId, {
          content: reply || '已完成处理。',
          pending: false,
          failed: false,
          citations: detail?.citations || [],
          runId: started.runId,
        })
      } catch (err) {
        if (!mountedRef.current) return
        const aborted = (err as Error)?.name === 'AbortError'
        const msg = aborted
          ? '本次生成已取消。'
          : `助手暂不可用：${(err as Error)?.message || '请稍后重试'}`
        updateAssistantForKey(targetKey, assistantId, {
          content: msg,
          pending: false,
          failed: !aborted && Boolean(startedRunId),
          runId: startedRunId,
        })
      } finally {
        if (mountedRef.current) setStreaming(false)
        abortRef.current = null
      }
    },
    [
      input,
      pendingAttachments,
      streaming,
      threadKey,
      threads,
      pathname,
      search,
      effectiveLabel,
      effectiveDomain,
      currentPlatform?.platform_code,
      currentShop?.name,
      pageConfig,
      selectedSessionId,
      streamRun,
      updateAssistantForKey,
    ],
  )

  const handleReplayMessage = useCallback(
    async (sourceRunId: string) => {
      if (streaming) return
      const targetKey = threadKey
      const assistantId = `a-replay-${Date.now()}`
      setThreads((prev) => {
        const cur = prev[targetKey] || { messages: [] }
        return {
          ...prev,
          [targetKey]: {
            ...cur,
            messages: [
              ...cur.messages,
              { id: assistantId, role: 'assistant', content: '', pending: true, trace: ['触发 Checkpoint 断点重放'] },
            ],
          },
        }
      })
      setStreaming(true)
      let replayRunId: string | undefined
      try {
        const started = await api.post<{ runId: string }>(`/assistant/runs/${sourceRunId}/replay`, {
          mode: 'from_checkpoint',
        })
        replayRunId = started.runId
        const reply = await streamRun(targetKey, started.runId, assistantId)
        const detail = await api.get<{ citations?: Citation[] }>(`/assistant/runs/${started.runId}`).catch(() => null)
        if (!mountedRef.current) return
        updateAssistantForKey(targetKey, assistantId, {
          content: reply || '已完成重放。',
          pending: false,
          failed: false,
          citations: detail?.citations || [],
          runId: started.runId,
        })
      } catch (err) {
        if (!mountedRef.current) return
        updateAssistantForKey(targetKey, assistantId, {
          content: `断点重放失败：${(err as Error)?.message || '请稍后重试'}`,
          pending: false,
          failed: Boolean(replayRunId),
          runId: replayRunId,
        })
      } finally {
        if (mountedRef.current) setStreaming(false)
      }
    },
    [streaming, threadKey, streamRun, updateAssistantForKey],
  )

  const handleRunWorkflow = useCallback(
    async (workflowKey: string, label: string) => {
      if (streaming) return
      const targetKey = threadKey
      const userMsgId = `u-wf-${Date.now()}`
      const assistantId = `a-wf-${Date.now()}`
      setThreads((prev) => {
        const cur = prev[targetKey] || { messages: [] }
        return {
          ...prev,
          [targetKey]: {
            ...cur,
            messages: [
              ...cur.messages,
              { id: userMsgId, role: 'user', content: `执行闭环工作流：${label}` },
              { id: assistantId, role: 'assistant', content: '', pending: true, trace: [`运行配方：${workflowKey}`] },
            ],
          },
        }
      })
      setStreaming(true)
      try {
        const res = await api.post<{
          name: string
          status: string
          stepCount: number
          evidenceCount: number
          verification?: { passed?: boolean; headline?: string }
          hitl?: ChatHitlRequest[]
          durationMs: number
        }>(`/assistant/workflows/${encodeURIComponent(workflowKey)}/run`)
        if (!mountedRef.current) return
        const statusText = res.status === 'pending_approval' ? '待人工审批确认' : '已完成'
        const md = [
          `### ⚙️ ${res.name || label}`,
          `- 执行状态：**${statusText}** · 共执行 ${res.stepCount} 步 · 采样证据 ${res.evidenceCount} 项 · 耗时 ${res.durationMs}ms`,
          `- 数据核验：${res.verification?.passed ? '✅ 100% 溯源通过' : '请检查证据核验详情'}`,
          res.hitl && res.hitl.length > 0 ? '- 请确认下方待审批卡（HITL）后继续线上写操作。' : '',
        ]
          .filter(Boolean)
          .join('\n')
        updateAssistantForKey(targetKey, assistantId, {
          content: md,
          pending: false,
          hitl: res.hitl || [],
        })
      } catch (err) {
        if (!mountedRef.current) return
        updateAssistantForKey(targetKey, assistantId, {
          content: `工作流执行失败：${(err as Error)?.message || '请稍后重试'}`,
          pending: false,
        })
      } finally {
        if (mountedRef.current) setStreaming(false)
      }
    },
    [streaming, threadKey, updateAssistantForKey],
  )

  // 所有 Hook 已在上方执行完毕，仅此处按路由决定是否渲染浮窗
  if (isFullChatPage) return null

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif,.csv,.xlsx,.xls"
        className="hidden"
        onChange={(e) => {
          void handleSelectFiles(e.target.files)
          e.target.value = ''
        }}
      />

      {/* ① 默认收起状态：仅右下角纯机器人图标（零文字、不点击不展开、不挤压页面） */}
      {!open && (
        <motion.button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="打开 AI 助手"
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1, y: [0, -4, 0] }}
          transition={{ y: { duration: 3, repeat: Infinity, ease: 'easeInOut' }, duration: 0.2 }}
          whileHover={{ scale: 1.07 }}
          whileTap={{ scale: 0.95 }}
          className="fixed bottom-5 right-5 z-50 cursor-pointer bg-transparent p-0 border-0 outline-none focus-visible:ring-2 focus-visible:ring-orbit-primary rounded-full"
        >
          <img
            src="/brand/ai-mascot.png"
            alt="Leyova AI 助手"
            className="h-16 w-16 object-contain drop-shadow-[0_10px_24px_rgba(20,20,20,0.22)] select-none"
            draggable={false}
          />
        </motion.button>
      )}

      {/* ② 展开态：右下角限定高度悬浮窗（上限锁定在视口中下区，不遮挡顶栏/KPI，不重排主内容） */}
      <AnimatePresence>
        {open && (
          <motion.aside
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14, scale: 0.96 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            style={{ maxHeight: 'min(520px, 56vh)' }}
            className="fixed bottom-5 right-5 z-50 flex w-[min(395px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-orbit-border2 bg-orbit-surface/95 backdrop-blur-xl shadow-[0_24px_64px_-16px_rgba(20,20,20,0.35)]"
          >
            {/* 极简标题栏：无多余上下文状态字样 */}
            <div className="flex items-center justify-between bg-orbit-ink px-3.5 py-2.5 text-white">
              <div className="flex items-center gap-2">
                <img src="/brand/ai-mascot.png" alt="" className="h-6 w-6 object-contain" />
                <span className="h-2 w-2 rounded-full bg-orbit-accent" />
                <span className="text-xs font-extrabold tracking-tight">Leyova AI 助手</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setThreads((prev) => {
                      const next = { ...prev }
                      delete next[threadKey]
                      return next
                    })
                  }}
                  title="清空本页当前对话"
                  className="rounded-lg p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
                <Link
                  to={conversationId ? `/ai-ops/chat?convId=${conversationId}` : '/ai-ops/chat'}
                  onClick={() => setOpen(false)}
                  title="打开全屏 AI 工作台"
                  className="rounded-lg p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  title="收起"
                  className="rounded-lg p-1 text-white/65 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* 消息滚动区 */}
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-orbit-surface2/60 p-3.5">
              {messages.length === 0 && (
                <div className="space-y-2.5">
                  <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
                    可直接针对「<span className="font-semibold text-[var(--text-primary)]">{effectiveLabel}</span>」提问，支持传图或 Excel 表格分析：
                  </p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {quickPrompts.slice(0, 3).map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void handleSend(prompt)}
                        disabled={streaming}
                        className="rounded-xl border border-orbit-border bg-orbit-surface px-3 py-2 text-left text-xs text-[var(--text-secondary)] transition-colors hover:border-orbit-primary/40 hover:text-[var(--text-primary)] disabled:opacity-50"
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                  <div className="pt-1">
                    <div className="mb-1 text-[10.5px] font-medium text-[var(--text-subtle)]">一键闭环工作流</div>
                    <div className="flex flex-wrap gap-1.5">
                      {COPILOT_WORKFLOW_SHORTCUTS.map((wf) => (
                        <button
                          key={wf.key}
                          type="button"
                          onClick={() => void handleRunWorkflow(wf.key, wf.label)}
                          disabled={streaming}
                          className="rounded-lg border border-orbit-primary/30 bg-orbit-primary/10 px-2.5 py-1 text-[11px] text-orbit-primary-light hover:bg-orbit-primary/20 transition-colors disabled:opacity-50"
                        >
                          ▶ {wf.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div key={msg.id} className={cn('flex flex-col', msg.role === 'user' ? 'items-end' : 'items-start')}>
                  {msg.role === 'user' ? (
                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-orbit-primary px-3 py-2 text-xs leading-relaxed text-white shadow-sm">
                      {msg.content}
                      {!!msg.attachments?.length && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {msg.attachments.map((att, idx) => (
                            <span key={idx} className="inline-flex items-center gap-1 rounded bg-white/20 px-1.5 py-0.5 text-[10px]">
                              {att.mimeType.startsWith('image/') ? <ImageIcon className="h-2.5 w-2.5" /> : <FileSpreadsheet className="h-2.5 w-2.5" />}
                              {att.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="w-full space-y-1.5">
                      {!!msg.trace?.length && (
                        <details className="rounded-lg border border-orbit-border bg-orbit-surface px-2.5 py-1.5">
                          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[10.5px] font-semibold text-[var(--text-muted)]">
                            <Activity className="h-3 w-3 text-orbit-primary" />
                            <span>{msg.pending ? `执行中：${msg.trace[msg.trace.length - 1]}` : `推理与工具轨迹 · ${msg.trace.length} 步`}</span>
                          </summary>
                          <ul className="mt-1 space-y-0.5 border-t border-orbit-border/60 pt-1 text-[10px] text-[var(--text-subtle)]">
                            {msg.trace.map((step, idx) => (
                              <li key={idx}>• {step}</li>
                            ))}
                          </ul>
                        </details>
                      )}

                      <div className="rounded-2xl rounded-tl-sm border border-orbit-border bg-orbit-surface px-3 py-2.5 text-xs">
                        {msg.content ? (
                          <MarkdownMessage content={msg.content} />
                        ) : (
                          <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-orbit-primary" />
                            <span>正在结合当前页面数据核验分析…</span>
                          </div>
                        )}
                      </div>

                      {!!msg.hitl?.length &&
                        msg.hitl.map((req, idx) => (
                          <HitlCard
                            key={`${req.id || idx}`}
                            request={req}
                            domain={effectiveDomain}
                            onActionSuccess={notifyActionSuccess}
                          />
                        ))}

                      {!!msg.blocks?.length &&
                        msg.blocks.map((block, idx) => <UiBlockCard key={`${block.title}-${idx}`} block={block} />)}

                      {!!msg.citations?.length && (
                        <details className="rounded-lg border border-orbit-border bg-orbit-surface px-2.5 py-1">
                          <summary className="flex cursor-pointer list-none items-center gap-1 text-[10.5px] font-semibold text-status-ai">
                            <BookOpen className="h-3 w-3" />
                            <span>{msg.citations.length} 条知识依据</span>
                          </summary>
                          <ul className="mt-1 space-y-0.5 text-[10.5px] text-[var(--text-muted)]">
                            {msg.citations.map((c) => (
                              <li key={c.seq}>#{c.seq} 《{c.document_name || '未命名文档'}》</li>
                            ))}
                          </ul>
                        </details>
                      )}

                      {msg.runId && (
                        <div className="flex flex-wrap items-center gap-3">
                          <Link
                            to={`/ai-ops/runs/${msg.runId}`}
                            onClick={() => setOpen(false)}
                            className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-subtle)] hover:text-orbit-primary"
                          >
                            <ClipboardCheck className="h-3 w-3" />
                            查看 Run 时间线
                          </Link>
                          {msg.failed && (
                            <button
                              type="button"
                              onClick={() => void handleReplayMessage(msg.runId!)}
                              disabled={streaming}
                              className="inline-flex items-center gap-1 text-[10.5px] font-medium text-orbit-primary hover:underline disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3" />
                              从断点重放
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
              <div ref={bottomRef} />
            </div>

            {/* 附件待发预览 */}
            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5 border-t border-orbit-border bg-orbit-surface px-3 py-1.5">
                {pendingAttachments.map((att, idx) => (
                  <span key={idx} className="inline-flex items-center gap-1 rounded-md border border-orbit-border bg-orbit-surface2 px-2 py-0.5 text-[10.5px]">
                    {att.name}
                    <button
                      type="button"
                      onClick={() => setPendingAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      className="text-[var(--text-muted)] hover:text-status-danger"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* 底部输入框 */}
            <div className="border-t border-orbit-border bg-orbit-surface p-2.5">
              <div className="flex items-end gap-1.5 rounded-xl border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 focus-within:border-orbit-primary/50">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="上传图片或 Excel/CSV"
                  className="rounded-lg p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--hover-bg)] hover:text-[var(--text-primary)]"
                >
                  <Paperclip className="h-3.5 w-3.5" />
                </button>
                <textarea
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void handleSend()
                    }
                  }}
                  rows={1}
                  placeholder={`问${effectiveLabel}相关问题…`}
                  className="max-h-20 flex-1 resize-none bg-transparent py-0.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-subtle)] outline-none"
                />
                <button
                  type="button"
                  onClick={() => void handleSend()}
                  disabled={(!input.trim() && pendingAttachments.length === 0) || streaming}
                  className={cn(
                    'flex-shrink-0 rounded-lg p-1.5 transition-all',
                    (input.trim() || pendingAttachments.length > 0) && !streaming
                      ? 'bg-orbit-primary text-white hover:bg-orbit-primary-dark'
                      : 'bg-orbit-surface3 text-[var(--text-muted)]',
                  )}
                >
                  {streaming ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>
    </>
  )
}
