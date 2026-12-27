import { useState, useRef, useEffect, useCallback } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Link } from 'react-router-dom'
import {
  Send, Sparkles, ChevronDown, ChevronRight, ChevronLeft,
  Copy, ThumbsUp, ThumbsDown, RefreshCw, Paperclip,
  Plus, Search, MessageSquare, Menu, X, Trash2,
  Wrench, Activity, GitBranch, RotateCcw, Play,
  Image as ImageIcon, FileSpreadsheet,
} from 'lucide-react'
import { api, ApiError } from '@/services/api'
import { toast } from '@/utils/toast'
import { fetchAssistantCapabilities, type AssistantCapabilities } from '@/services/ai-ops-data'
import { Avatar } from '@/components/ui'
import { MarkdownMessage } from '@/components/ai/MarkdownMessage'
import { HitlCard, UiBlockCard } from '@/components/ai/AssistantBlocks'
import { cn } from '@/utils/cn'
import type {
  ChatAttachment,
  ChatHitlRequest,
  ChatMessage,
  ChatUiBlock,
  ChatVariant,
  Conversation,
} from '@/types'

const suggestions = [
  '查一下现在的整体 GMV',
  '主播业绩排行',
  '渠道投放效果分析',
  '查看待处理异常预警',
  '互动留存数据分析',
]

function TypingIndicator() {
  return (
    <div className="flex items-center gap-1 py-1">
      {[0, 1, 2].map(i => (
        <motion.div
          key={i}
          className="w-1.5 h-1.5 rounded-full bg-orbit-primary"
          animate={{ y: [0, -4, 0] }}
          transition={{ duration: 0.6, delay: i * 0.15, repeat: Infinity }}
        />
      ))}
    </div>
  )
}

/** 推理过程与工具调用轨迹：默认折叠，流式时展示最后一步 */
function TracePanel({ items, streaming }: { items: string[]; streaming?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!items || items.length === 0) return null
  const latest = items[items.length - 1]

  return (
    <div className="mb-2">
      <button
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-1.5 text-[11px] text-(--text-muted) hover:text-(--text-primary) transition-colors"
      >
        {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        <Wrench className={cn('w-3 h-3', streaming && 'animate-pulse text-status-brand')} />
        <span>{streaming ? `正在执行：${latest}` : `推理与工具轨迹 · ${items.length} 步`}</span>
      </button>
      {open && (
        <ol className="mt-2 ml-4 space-y-1 border-l border-orbit-border pl-3">
          {items.map((item, index) => (
            <li key={`${index}-${item}`} className="flex items-start gap-2 text-xs text-(--text-muted)">
              <span className="mt-1 w-1.5 h-1.5 rounded-full bg-orbit-primary/70 shrink-0" />
              <span>{item}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

function ConversationItem({
  conv,
  isActive,
  onSelect,
  onDelete,
}: {
  conv: Conversation
  isActive: boolean
  onSelect: () => void
  onDelete: () => void
}) {
  return (
    <div className={cn(
      'group relative w-full text-left px-4 py-3 transition-colors hover:bg-(--hover-bg) border-b border-orbit-border/50 cursor-pointer',
      isActive && 'bg-orbit-primary/10 border-l-2 border-l-orbit-primary'
    )} onClick={onSelect}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <MessageSquare className={cn(
            'w-4 h-4 shrink-0',
            isActive ? 'text-status-brand' : 'text-(--text-primary)'
          )} />
          <span className={cn(
            'text-sm truncate',
            isActive ? 'text-(--text-primary) font-semibold' : 'text-(--text-secondary)'
          )}>
            {conv.title}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] text-(--text-primary)">{conv.timestamp}</span>
          {conv.unread && <span className="w-2 h-2 rounded-full bg-orbit-primary shrink-0" />}
        </div>
      </div>
      {conv.ownerName && (
        <p className="text-[11px] text-status-ai font-medium mt-1 truncate pl-6">
          @{conv.ownerName}
        </p>
      )}
      <p className="text-xs text-(--text-muted) mt-1 truncate pl-6">{conv.lastMessage}</p>
      <button
        onClick={(e) => { e.stopPropagation(); onDelete() }}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-lg opacity-0 group-hover:opacity-100 hover:bg-orbit-danger/20 text-(--text-muted) hover:text-status-danger transition-all"
        title="删除会话"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </div>
  )
}

export function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [input, setInput] = useState('')
  const [isTyping, setIsTyping] = useState(false)
  const [lastRunId, setLastRunId] = useState('')
  const [model, setModel] = useState('')
  const [modelOptions, setModelOptions] = useState<AssistantCapabilities['llm']['models']>([])
  const [showModelPicker, setShowModelPicker] = useState(false)
  const [showConvList, setShowConvList] = useState(false)
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // 本轮流式过程中的工具调用指示条
  const [activeTools, setActiveTools] = useState<string[]>([])
  const [workflows, setWorkflows] = useState<Array<{ key: string; name: string; description?: string }>>([])
  // 图片 / Excel 附件（图片以 data URL 直传，多模态模型可解析）
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [feedbackMap, setFeedbackMap] = useState<Record<string, 'up' | 'down'>>({})
  const fileInputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  // 模型清单由后端 /assistant/capabilities 下发，避免前端硬编码
  useEffect(() => {
    let cancelled = false
    fetchAssistantCapabilities()
      .then((caps) => {
        if (cancelled) return
        const options = caps.llm.models
        setModelOptions(options)
        const preferred = options.find((m) => m.available && m.default) || options.find((m) => m.available) || options[0]
        if (preferred) setModel(preferred.id)
      })
      .catch((err) => { console.error('[AI助手] 模型能力加载失败', err) })

    api.get<{ items?: Array<{ key: string; name: string; description?: string }> }>('/assistant/workflows')
      .then((res) => {
        if (!cancelled && Array.isArray(res?.items)) {
          setWorkflows(res.items)
        }
      })
      .catch(() => undefined)

    return () => {
      cancelled = true
    }
  }, [])


  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isTyping])

  useEffect(() => {
    api.get<any[]>('/api/ai/sessions')
      .then(res => {
        if (Array.isArray(res) && res.length > 0) {
          setConversations(res.map((c: any) => ({
            id: String(c.id),
            title: c.title || '',
            lastMessage: c.lastMessage || '',
            timestamp: c.updated_at
              ? new Date(c.updated_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'short', day: 'numeric' })
              : '',
            ownerName: c.owner_name || '',
          })))
        }
      })
      .catch((err) => { console.error('[AI助手] 会话列表加载失败', err) })
      .finally(() => setLoading(false))
  }, [])

  const refreshConversations = useCallback(async () => {
    await api.get<any[]>('/api/ai/sessions').then(res => {
      if (Array.isArray(res)) {
        setConversations(res.map((c: any) => ({
          id: String(c.id),
          title: c.title || '',
          lastMessage: c.lastMessage || '',
          timestamp: c.updated_at
            ? new Date(c.updated_at).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'short', day: 'numeric' })
            : '',
          ownerName: c.owner_name || '',
        })))
      }
    }).catch((err) => { console.error('[AI助手] 会话列表刷新失败', err) })
  }, [])

  const streamRunEvents = async (
    runId: string,
    pushTrace: (label: string) => void,
    patchStreaming: (patch: Partial<ChatMessage>) => void,
    onCollected: (collected: { blocks: ChatUiBlock[]; hitl: ChatHitlRequest[] }) => void
  ): Promise<string> => {
    let fullReply = ''
    let cursor = 0
    let terminal = false
    let retries = 0
    let blocks: ChatUiBlock[] = []
    let hitl: ChatHitlRequest[] = []

    while (!terminal && retries < 5) {
      const response = await fetch(
        `/api/v1/assistant/runs/${runId}/events?cursor=${cursor}`,
        { credentials: 'include', headers: { Accept: 'text/event-stream' } }
      )

      if (!response.ok || !response.body) {
        throw new ApiError(`HTTP ${response.status}`, response.status)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let streamDone = false

      while (!streamDone) {
        const { value, done: finished } = await reader.read()
        streamDone = finished
        buffer += decoder.decode(value || new Uint8Array(), { stream: !finished })

        const frames = buffer.split('\n\n')
        buffer = frames.pop() || ''

        for (const frame of frames) {
          const line = frame.split('\n').find((l) => l.startsWith('data: '))
          if (!line) continue
          const payload = line.slice(6).trim()
          if (!payload) continue

          let event: Record<string, any>
          try {
            event = JSON.parse(payload)
          } catch {
            continue
          }
          if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq)

          switch (event.type) {
            case 'intent.detected':
              pushTrace(`意图：${event.intent}（${event.source}）`)
              break
            case 'agent.routed':
              pushTrace(`路由到 ${event.to}：${event.reason || ''}`)
              break
            case 'llm.fallback':
              pushTrace(`模型降级：${event.reason || '已回落规则'}`)
              break
            case 'context.compressed':
              pushTrace(`历史对话已压缩（保留最近 ${event.keptTurns} 轮，摘要 ${event.summarizedTurns} 轮）`)
              break
            case 'lead.decomposed':
              pushTrace(`Lead 拆解：${(event.tasks || []).map((task: any) => task.label).join('、')}`)
              break
            case 'subagent.started':
              pushTrace(`子代理 ${event.label || event.domain}（${event.contextMode === 'snapshot' ? '主线程快照' : '独立上下文'}）开始`)
              break
            case 'subagent.completed':
              pushTrace(`子代理 ${event.domain} ${event.ok ? '完成' : '失败'}`)
              break
            case 'plan.ready':
              pushTrace(`规划完成：${event.intent || '受控分析计划'}`)
              break
            case 'step.started':
              pushTrace(`${event.tool}：${event.purpose || '受控取数'}`)
              break
            case 'step.completed':
              if (event.status === 'failed') pushTrace(`${event.tool}：执行失败`)
              break
            case 'memory.applied':
              if (Number(event.count) > 0) pushTrace(`已应用 ${event.count} 条记忆`)
              break
            case 'citations.retrieved':
              if (Number(event.count) > 0) pushTrace(`召回 ${event.count} 条知识引用`)
              break
            case 'hitl.request':
              hitl = [...hitl, event as ChatHitlRequest]
              pushTrace('写操作已转人工审批')
              patchStreaming({ hitl: [...hitl] })
              break
            case 'ui.block':
              if (Array.isArray(event.blocks)) {
                blocks = event.blocks as ChatUiBlock[]
                patchStreaming({ blocks })
              }
              break
            case 'answer.delta':
              if (typeof event.delta === 'string' && event.delta.length > 0) {
                fullReply += event.delta
              } else if (typeof event.content === 'string' && event.content.length > 0) {
                fullReply = event.content
              }
              patchStreaming({ content: fullReply })
              break
            case 'run.completed':
            case 'run.cancelled':
              terminal = true
              break
            case 'run.failed':
              throw new Error(String(event.message || '生成回复失败'))
            default:
              break
          }
        }
      }

      if (!terminal) {
        retries += 1
        await new Promise((resolve) => setTimeout(resolve, 800))
      }
    }

    onCollected({ blocks, hitl })
    return fullReply
  }

  const runAssistant = async (
    content: string,
    options: {
      appendUser?: boolean
      attachments?: ChatAttachment[]
      /** 从某条历史回答重新生成：完成后作为该消息的新分支 */
      regenerateFrom?: string
    } = {}
  ) => {
    if (!content || isTyping) return
    const attachments = options.attachments || []
    const streamId = `assistant-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`

    if (options.appendUser !== false) {
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        role: 'user',
        content,
        timestamp: new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' }),
        attachments,
      }
      setMessages(m => [...m, userMsg])
    }

    setInput('')
    setAttachments([])
    setIsTyping(true)
    setActiveTools([])

    const trace: string[] = []
    let blocks: ChatUiBlock[] = []
    let hitl: ChatHitlRequest[] = []
    let startedRunId = ''

    const patchStreaming = (patch: Partial<ChatMessage>) => {
      setMessages(prev => {
        const exists = prev.some(msg => msg.id === streamId)
        if (exists) {
          return prev.map(msg => (msg.id === streamId ? { ...msg, ...patch } : msg))
        }
        return [
          ...prev,
          { id: streamId, role: 'assistant', content: '', timestamp: '__streaming__', ...patch },
        ]
      })
    }

    const pushTrace = (label: string) => {
      if (!label || trace.includes(label)) return
      trace.push(label)
      setActiveTools([...trace])
      patchStreaming({ trace: [...trace] })
    }

    try {
      const started = await api.post<{ runId: string; conversationId: string; status: string }>(
        '/api/v1/assistant/runs',
        {
          message: content,
          conversationId: selectedConvId || undefined,
          idempotencyKey: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
          attachments,
        }
      )

      startedRunId = started.runId
      setSelectedConvId(started.conversationId)
      setLastRunId(started.runId)

      const fullReply = await streamRunEvents(
        started.runId,
        pushTrace,
        patchStreaming,
        (collected) => {
          blocks = collected.blocks
          hitl = collected.hitl
        }
      )

      if (!fullReply) {
        throw new Error('Empty reply')
      }

      const variant: ChatVariant = { content: fullReply, trace: [...trace], blocks, hitl }
      const finishedAt = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })

      if (options.regenerateFrom) {
        setMessages(prev => {
          const target = prev.find(msg => msg.id === options.regenerateFrom)
          if (!target) {
            return prev.map(msg => (msg.id === streamId
              ? { ...msg, content: fullReply, trace: [...trace], blocks, hitl, runId: startedRunId, failed: false, timestamp: finishedAt }
              : msg))
          }
          const base: ChatVariant = {
            content: target.content,
            trace: target.trace,
            blocks: target.blocks,
            hitl: target.hitl,
          }
          const existing = target.variants && target.variants.length > 0 ? target.variants : [base]
          const variants = [...existing, variant]
          return prev
            .filter(msg => msg.id !== streamId)
            .map(msg => msg.id === target.id
              ? { ...msg, variants, activeVariant: variants.length - 1, runId: startedRunId, failed: false }
              : msg)
        })
      } else {
        patchStreaming({
          content: fullReply,
          trace: [...trace],
          blocks,
          hitl,
          runId: startedRunId,
          failed: false,
          timestamp: finishedAt,
        })
      }

      setActiveTools([])
      await refreshConversations()
    } catch (err) {
      const status = err instanceof ApiError ? err.status : undefined
      if (status === 403) {
        setSelectedConvId(null)
        setMessages([])
        return
      }
      const fallback = `当前流式服务暂不可用。\n\n**您的提问**：${content}\n\n请稍后重试，或点击下方「从断点重放」继续执行。`
      const nowTime = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
      patchStreaming({
        content: fallback,
        runId: startedRunId || undefined,
        failed: Boolean(startedRunId),
        timestamp: nowTime,
      })
    } finally {
      setIsTyping(false)
      setActiveTools([])
    }
  }

  const handleReplayRun = async (sourceRunId: string) => {
    if (!sourceRunId || isTyping) return
    const streamId = `assistant-replay-${Date.now()}`
    const trace: string[] = ['发起 Checkpoint 断点重放']
    let blocks: ChatUiBlock[] = []
    let hitl: ChatHitlRequest[] = []
    setIsTyping(true)
    setActiveTools([...trace])
    setMessages((prev) => [
      ...prev,
      { id: streamId, role: 'assistant', content: '', trace: [...trace], timestamp: '__streaming__' },
    ])

    const patchStreaming = (patch: Partial<ChatMessage>) => {
      setMessages((prev) => prev.map((m) => (m.id === streamId ? { ...m, ...patch } : m)))
    }
    const pushTrace = (label: string) => {
      if (!label || trace.includes(label)) return
      trace.push(label)
      setActiveTools([...trace])
      patchStreaming({ trace: [...trace] })
    }

    let replayedRunId = ''
    try {
      const res = await api.post<{ runId: string }>(`/assistant/runs/${sourceRunId}/replay`, {
        mode: 'from_checkpoint',
      })
      replayedRunId = res.runId
      setLastRunId(res.runId)
      const fullReply = await streamRunEvents(
        res.runId,
        pushTrace,
        patchStreaming,
        (c) => {
          blocks = c.blocks
          hitl = c.hitl
        }
      )
      const nowTime = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
      patchStreaming({
        content: fullReply || '断点重放已完成。',
        trace: [...trace],
        blocks,
        hitl,
        runId: replayedRunId,
        failed: false,
        timestamp: nowTime,
      })
    } catch (err) {
      const nowTime = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
      patchStreaming({
        content: `断点重放失败：${(err as Error)?.message || '请稍后重试'}`,
        runId: replayedRunId || undefined,
        failed: Boolean(replayedRunId),
        timestamp: nowTime,
      })
    } finally {
      setIsTyping(false)
      setActiveTools([])
    }
  }

  const handleRunWorkflow = async (wfKey: string, wfName: string) => {
    if (isTyping) return
    const streamId = `assistant-wf-${Date.now()}`
    const userMsg: ChatMessage = {
      id: `user-wf-${Date.now()}`,
      role: 'user',
      content: `执行闭环工作流：${wfName}`,
      timestamp: new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' }),
    }
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: streamId, role: 'assistant', content: '', trace: [`启动工作流：${wfKey}`], timestamp: '__streaming__' },
    ])
    setIsTyping(true)
    try {
      const res = await api.post<{
        name: string
        status: string
        stepCount: number
        evidenceCount: number
        verification?: { passed?: boolean }
        hitl?: ChatHitlRequest[]
        durationMs: number
      }>(`/assistant/workflows/${encodeURIComponent(wfKey)}/run`)
      const nowTime = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
      const md = [
        `### ⚙️ ${res.name || wfName}`,
        `- 执行状态：**${res.status === 'pending_approval' ? '待人工审批确认' : '已完成'}** · 执行 ${res.stepCount} 步 · 证据 ${res.evidenceCount} 项 · 耗时 ${res.durationMs}ms`,
        `- Critic 数据核验：${res.verification?.passed ? '✅ 100% 溯源通过' : '请检查证据详情'}`,
        res.hitl && res.hitl.length > 0 ? '- 请在下方 HITL 审批卡确认后续写操作。' : '',
      ]
        .filter(Boolean)
        .join('\n')
      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamId
            ? { ...m, content: md, hitl: res.hitl || [], timestamp: nowTime }
            : m
        )
      )
    } catch (err) {
      const nowTime = new Date().toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
      setMessages((prev) =>
        prev.map((m) =>
          m.id === streamId
            ? { ...m, content: `工作流执行失败：${(err as Error)?.message || '请稍后重试'}`, timestamp: nowTime }
            : m
        )
      )
    } finally {
      setIsTyping(false)
    }
  }

  const handleSend = async (text?: string) => {
    const content = text || input.trim() || (attachments.length > 0 ? '请分析我上传的附件' : '')
    if (!content || isTyping) return
    await runAssistant(content, { appendUser: true, attachments })
  }

  const handleRegenerate = async (target: ChatMessage) => {
    if (isTyping) return
    const index = messages.findIndex(msg => msg.id === target.id)
    const previousUser = [...messages.slice(0, index)].reverse().find(msg => msg.role === 'user')
    if (!previousUser) return
    await runAssistant(previousUser.content, {
      appendUser: false,
      attachments: previousUser.attachments,
      regenerateFrom: target.id,
    })
  }

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const allowed = /^(image\/(png|jpe?g|webp|gif)|application\/vnd\.(ms-excel|openxmlformats-officedocument\.spreadsheetml\.sheet)|text\/csv)$/
    const next: ChatAttachment[] = []
    for (const file of Array.from(files).slice(0, 6)) {
      if (file.size > 8 * 1024 * 1024) continue
      if (!allowed.test(file.type) && !/\.(xlsx|xls|csv)$/i.test(file.name)) continue
      const dataUrl = await new Promise<string | undefined>((resolve) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || undefined))
        reader.onerror = () => resolve(undefined)
        reader.readAsDataURL(file)
      })
      next.push({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
        sizeBytes: file.size,
      })
    }
    if (next.length > 0) setAttachments(prev => [...prev, ...next].slice(0, 6))
  }

  const handleNewChat = () => {
    setMessages([])
    setSelectedConvId(null)
    setShowConvList(false)
  }

  useEffect(() => {
    if (!selectedConvId) return
    setLoading(true)
    api.get<ChatMessage[]>(`/api/ai/messages/${selectedConvId}`)
      .then(res => {
        if (Array.isArray(res)) {
          setMessages(res.map((msg: any, i: number) => ({
            id: msg.id?.toString() || String(i),
            role: msg.role,
            content: msg.content || '',
            attachments: Array.isArray(msg.attachments) ? msg.attachments : undefined,
            timestamp: msg.created_at
              ? new Date(msg.created_at).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })
              : '',
          })))
        }
      })
      .catch((err: unknown) => {
        const status = err instanceof ApiError ? err.status : undefined
        if (status === 403) {
          setSelectedConvId(null)
        }
        setMessages([])
      })
      .finally(() => setLoading(false))
  }, [selectedConvId])

  const handleSelectConv = (id: string) => {
    setSelectedConvId(id)
    setShowConvList(false)
  }

  const handleDeleteConv = async (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation()
    if (!confirm('确定要删除此会话吗？')) return
    try {
      await api.delete(`/api/ai/sessions/${id}`)
      setConversations(prev => prev.filter(c => c.id !== id))
      if (selectedConvId === id) {
        setSelectedConvId(null)
        setMessages([])
      }
    } catch {
      toast.error('删除会话失败，请稍后重试')
    }
  }

  const currentConvName = selectedConvId
    ? conversations.find(c => c.id === selectedConvId)?.title
    : '新对话'

  return (
    <div className="flex flex-1 min-h-0 h-full overflow-hidden bg-orbit-bg">
      <div className="w-72 border-r border-orbit-border shrink-0 hidden md:flex flex-col bg-orbit-surface h-full min-h-0">
        <div className="h-14 border-b border-orbit-border px-4 flex items-center justify-between shrink-0">
          <h2 className="text-sm font-semibold text-(--text-secondary)">历史会话</h2>
          <button onClick={handleNewChat} className="p-1.5 rounded-lg hover:bg-(--hover-bg) text-(--text-muted) hover:text-(--text-primary) transition-colors">
            <Plus className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 py-3">
          <div className="flex items-center gap-2 h-8 px-3 rounded-lg bg-orbit-surface2 border border-orbit-border text-xs">
            <Search className="w-3.5 h-3.5 text-(--text-muted) shrink-0" />
            <input placeholder="搜索会话..." className="flex-1 bg-transparent text-(--text-secondary) placeholder:text-(--text-subtle) outline-none" />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <div className="flex items-center gap-2 text-xs text-(--text-muted)">
                <div className="w-2 h-2 rounded-full bg-orbit-accent animate-pulse" />
                加载中...
              </div>
            </div>
          ) : (
            <>
              <div className="px-2 py-1">
                <button
                  onClick={handleNewChat}
                  className={cn(
                    'w-full text-left px-4 py-3 transition-colors hover:bg-(--hover-bg) rounded-lg border-b border-orbit-border/50',
                    !selectedConvId && 'bg-orbit-primary/10 border-l-2 border-l-orbit-primary rounded-none'
                  )}
                >
                  <div className="flex items-center gap-2">
                    <Plus className="w-4 h-4 text-status-brand" />
                    <span className={cn('text-sm', !selectedConvId ? 'text-(--text-primary) font-semibold' : 'text-(--text-secondary)')}>
                      新对话
                    </span>
                  </div>
                </button>
              </div>
              {conversations.map(conv => (
                <ConversationItem
                  key={conv.id}
                  conv={conv}
                  isActive={selectedConvId === conv.id}
                  onSelect={() => handleSelectConv(conv.id)}
                  onDelete={() => handleDeleteConv(conv.id)}
                />
              ))}
            </>
          )}
        </div>
      </div>

      <AnimatePresence>
        {showConvList && (
          <>
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 bg-black/60 z-20 md:hidden" onClick={() => setShowConvList(false)} />
            <motion.div initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'spring', damping: 25, stiffness: 300 }} className="fixed left-0 top-0 bottom-0 w-72 z-30 bg-orbit-surface border-r border-orbit-border md:hidden flex flex-col">
              <div className="h-14 border-b border-orbit-border px-4 flex items-center justify-between shrink-0">
                <h2 className="text-sm font-semibold text-(--text-secondary)">历史会话</h2>
                <button onClick={() => setShowConvList(false)} className="p-1.5 rounded-lg hover:bg-(--hover-bg) text-(--text-muted) hover:text-(--text-primary) transition-colors">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="px-4 py-3">
                <div className="flex items-center gap-2 h-8 px-3 rounded-lg bg-orbit-surface2 border border-orbit-border text-xs">
                  <Search className="w-3.5 h-3.5 text-(--text-muted) shrink-0" />
                  <input placeholder="搜索会话..." className="flex-1 bg-transparent text-(--text-secondary) placeholder:text-(--text-subtle) outline-none" />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto">
                <div className="px-2 py-1">
                  <button onClick={handleNewChat} className="w-full text-left px-4 py-3 transition-colors hover:bg-(--hover-bg) rounded-lg text-sm text-(--text-secondary) flex items-center gap-2">
                    <Plus className="w-4 h-4 text-status-brand" />
                    新对话
                  </button>
                </div>
                {conversations.map(conv => (
                  <ConversationItem
                    key={conv.id}
                    conv={conv}
                    isActive={selectedConvId === conv.id}
                    onSelect={() => handleSelectConv(conv.id)}
                    onDelete={() => handleDeleteConv(conv.id)}
                  />
                ))}
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <div className="flex-1 min-h-0 flex flex-col min-w-0 h-full overflow-hidden">
        <div className="h-14 border-b border-orbit-border px-4 flex items-center gap-3 bg-orbit-surface/60 backdrop-blur-xl shrink-0">
          <button onClick={() => setShowConvList(true)} className="md:hidden p-1.5 rounded-lg hover:bg-(--hover-bg) text-(--text-muted) hover:text-(--text-primary) transition-colors">
            <Menu className="w-4 h-4" />
          </button>

          <div className="w-7 h-7 rounded-lg bg-orbit-primary/15 flex items-center justify-center shrink-0">
            <Sparkles className="w-4 h-4 text-status-brand" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-(--text-secondary) truncate">{currentConvName}</p>
            <p className="text-[11px] text-(--text-muted) hidden sm:block">leyova 直播电商 AI 运营助手</p>
          </div>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            {lastRunId && (
              <Link
                to={`/ai-ops/runs/${lastRunId}`}
                title="查看本次 Run 时间线"
                className="flex items-center gap-1 text-xs px-2 py-1.5 rounded-lg border transition-colors bg-orbit-surface2 border-orbit-border text-(--text-muted) hover:text-(--text-primary)"
              >
                <Activity className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">Run 详情</span>
              </Link>
            )}
            {/* 旧版日报/巡检弹窗入口已移除（数据接口保留，不在对话页重复暴露） */}
            <div className="relative">
              <button onClick={() => setShowModelPicker(o => !o)} className="hidden flex items-center gap-1.5 text-xs text-(--text-muted) hover:text-(--text-primary) bg-orbit-surface2 px-2.5 py-1.5 rounded-lg border border-orbit-border transition-colors">
                <div className="w-1.5 h-1.5 rounded-full bg-orbit-accent animate-pulse" />
                <span className="hidden sm:inline">{model || '模型未配置'}</span>
                <span className="sm:hidden">Model</span>
                <ChevronDown className="w-3 h-3" />
              </button>
              <AnimatePresence>
                {showModelPicker && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setShowModelPicker(false)} />
                    <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="absolute right-0 top-full mt-1 bg-orbit-surface2 border border-orbit-border rounded-xl shadow-sm z-50 overflow-hidden min-w-48">
                      {modelOptions.map(m => (
                        <button
                          key={m.id}
                          onClick={() => { setModel(m.id); setShowModelPicker(false) }}
                          className={cn('w-full text-left px-4 py-2.5 text-xs transition-colors hover:bg-(--hover-bg)', m.id === model ? 'text-status-brand font-medium' : 'text-(--text-muted)')}
                        >
                          {m.label || m.id}
                        </button>
                      ))}
                    </motion.div>
                  </>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-6 space-y-6">
          {messages.length === 0 && (
            <div className="flex flex-col items-center py-10 text-center">
              <div className="w-16 h-16 rounded-2xl bg-orbit-primary/10 flex items-center justify-center mb-4">
                <Sparkles className="w-8 h-8 text-status-brand" />
              </div>
              <h2 className="text-xl font-semibold text-(--text-secondary) mb-2">leyova 直播电商 AI 运营助手</h2>
              <p className="text-sm text-(--text-muted) mb-8 max-w-md">您可以向我询问关于直播电商运营数据的任何问题，我将为您提供智能分析</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-2xl">
                {suggestions.map((suggestion, i) => (
                  <button
                    key={i}
                    onClick={() => handleSend(suggestion)}
                    className="text-left text-sm text-(--text-muted) bg-orbit-surface2 border border-orbit-border rounded-xl px-4 py-3 hover:bg-(--hover-bg) hover:text-(--text-primary) transition-colors"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
              {workflows.length > 0 && (
                <div className="mt-6 max-w-2xl">
                  <p className="text-xs text-(--text-subtle) mb-2">一键闭环工作流</p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {workflows.map((wf) => (
                      <button
                        key={wf.key}
                        onClick={() => void handleRunWorkflow(wf.key, wf.name)}
                        disabled={isTyping}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-orbit-primary/35 bg-orbit-primary/10 px-3.5 py-2 text-xs font-medium text-status-brand hover:bg-orbit-primary/20 transition-colors disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {wf.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {messages.map(msg => {
            const variants = msg.variants || []
            const activeVariant = variants.length > 0
              ? Math.min(Math.max(0, msg.activeVariant ?? 0), variants.length - 1)
              : 0
            const shown: ChatMessage = variants.length > 0 ? { ...msg, ...variants[activeVariant] } : msg
            const streaming = msg.timestamp === '__streaming__'

            return (
              <motion.div key={msg.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className={cn('flex gap-3', msg.role === 'user' && 'flex-row-reverse')}>
                {msg.role === 'assistant' ? (
                  <div className="w-8 h-8 rounded-lg bg-orbit-primary flex items-center justify-center shrink-0 mt-0.5">
                    <Sparkles className="w-4 h-4 text-(--text-primary)" />
                  </div>
                ) : (
                  <Avatar initials="我" size="sm" className="mt-0.5 shrink-0" />
                )}

                <div className={cn('max-w-2xl min-w-0', msg.role === 'user' && 'items-end flex flex-col')}>
                  <div className={cn(
                    'rounded-2xl px-4 py-3 w-full',
                    msg.role === 'user'
                      ? 'bg-orbit-primary text-white rounded-tr-sm'
                      : 'bg-orbit-surface2 border border-orbit-border rounded-tl-sm'
                  )}>
                    {msg.role === 'user' ? (
                      <>
                        <p className="text-sm leading-relaxed whitespace-pre-wrap">{msg.content}</p>
                        {msg.attachments && msg.attachments.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {msg.attachments.map((attachment, index) => (
                              <span
                                key={`${attachment.name}-${index}`}
                                className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-1 text-[11px]"
                              >
                                {attachment.mimeType.startsWith('image/') ? (
                                  <ImageIcon className="w-3 h-3" />
                                ) : (
                                  <FileSpreadsheet className="w-3 h-3" />
                                )}
                                {attachment.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <TracePanel items={shown.trace || []} streaming={streaming} />
                        <MarkdownMessage content={shown.content || (streaming ? '正在分析…' : '')} />
                        {shown.blocks?.map((block, index) => (
                          <UiBlockCard key={`block-${index}`} block={block} />
                        ))}
                        {shown.hitl?.map((request, index) => (
                          <HitlCard key={request.id || `hitl-${index}`} request={request} />
                        ))}
                      </>
                    )}
                  </div>

                  <div className={cn('flex items-center gap-2 mt-1.5', msg.role === 'user' && 'flex-row-reverse')}>
                    <span className="text-[11px] text-(--text-primary)">{msg.timestamp === '__streaming__' ? '生成中…' : msg.timestamp}</span>

                    {msg.role === 'assistant' && variants.length > 1 && (
                      <div className="flex items-center gap-0.5 text-[11px] text-(--text-muted)">
                        <button
                          onClick={() => setMessages(prev => prev.map(item => item.id === msg.id
                            ? { ...item, activeVariant: Math.max(0, activeVariant - 1) }
                            : item))}
                          disabled={activeVariant === 0}
                          className="p-0.5 rounded hover:text-(--text-primary) disabled:opacity-30"
                          title="上一条分支"
                        >
                          <ChevronLeft className="w-3 h-3" />
                        </button>
                        <span className="inline-flex items-center gap-1">
                          <GitBranch className="w-3 h-3" />
                          分支 {activeVariant + 1}/{variants.length}
                        </span>
                        <button
                          onClick={() => setMessages(prev => prev.map(item => item.id === msg.id
                            ? { ...item, activeVariant: Math.min(variants.length - 1, activeVariant + 1) }
                            : item))}
                          disabled={activeVariant === variants.length - 1}
                          className="p-0.5 rounded hover:text-(--text-primary) disabled:opacity-30"
                          title="下一条分支"
                        >
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </div>
                    )}

                    {msg.role === 'assistant' && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => { navigator.clipboard?.writeText(shown.content).catch(() => toast.error('复制失败，请稍后重试')) }}
                          className="p-1 text-(--text-primary) hover:text-(--text-muted) transition-colors rounded"
                          title="复制"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFeedbackMap(prev => ({ ...prev, [msg.id]: 'up' }))
                            toast.success('已收到正面反馈')
                          }}
                          className={cn(
                            'p-1 transition-colors rounded',
                            feedbackMap[msg.id] === 'up'
                              ? 'text-status-success bg-orbit-success/10'
                              : 'text-(--text-primary) hover:text-(--text-muted)'
                          )}
                          title="有帮助"
                        >
                          <ThumbsUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFeedbackMap(prev => ({ ...prev, [msg.id]: 'down' }))
                            toast.info('已记录反馈，将持续改进回答质量')
                          }}
                          className={cn(
                            'p-1 transition-colors rounded',
                            feedbackMap[msg.id] === 'down'
                              ? 'text-status-danger bg-orbit-danger/10'
                              : 'text-(--text-primary) hover:text-(--text-muted)'
                          )}
                          title="无帮助"
                        >
                          <ThumbsDown className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => handleRegenerate(msg)}
                          disabled={isTyping || streaming}
                          className="p-1 text-(--text-primary) hover:text-(--text-muted) transition-colors rounded disabled:opacity-30"
                          title="重新生成（生成新分支）"
                        >
                          <RefreshCw className="w-3 h-3" />
                        </button>
                        {msg.failed && msg.runId && (
                          <button
                            onClick={() => void handleReplayRun(msg.runId!)}
                            disabled={isTyping || streaming}
                            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-status-brand hover:underline disabled:opacity-30"
                            title="从 Checkpoint 断点重放"
                          >
                            <RotateCcw className="w-3 h-3" />
                            从断点重放
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            )
          })}

          {activeTools.length > 0 && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex gap-3">
              <div className="w-8 h-8 rounded-lg bg-orbit-primary flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-(--text-primary)" />
              </div>
              <div className="flex items-center gap-2 bg-orbit-surface2 border border-orbit-border rounded-2xl rounded-tl-sm px-4 py-2.5 text-xs text-(--text-muted)">
                <Wrench className="w-3.5 h-3.5 text-status-brand animate-pulse" />
                <span className="max-w-md truncate">正在执行：{activeTools[activeTools.length - 1]}</span>
              </div>
            </motion.div>
          )}

          {isTyping && (
            <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex gap-3">
              <div className="w-8 h-8 rounded-lg bg-orbit-primary flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4 text-(--text-primary)" />
              </div>
              <div className="bg-orbit-surface2 border border-orbit-border rounded-2xl rounded-tl-sm px-4 py-3">
                <TypingIndicator />
              </div>
            </motion.div>
          )}
          <div ref={bottomRef} />
        </div>

        <div className="border-t border-orbit-border p-4 bg-orbit-surface/60 backdrop-blur-xl shrink-0">
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {attachments.map((attachment, index) => (
                <span
                  key={`${attachment.name}-${index}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-orbit-border bg-orbit-surface2 px-2.5 py-1.5 text-[11px] text-(--text-muted)"
                >
                  {attachment.mimeType.startsWith('image/') ? (
                    <ImageIcon className="w-3.5 h-3.5 text-status-brand" />
                  ) : (
                    <FileSpreadsheet className="w-3.5 h-3.5 text-status-success" />
                  )}
                  <span className="max-w-40 truncate">{attachment.name}</span>
                  <button
                    onClick={() => setAttachments(prev => prev.filter((_, i) => i !== index))}
                    className="text-(--text-subtle) hover:text-status-danger"
                    title="移除附件"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="flex items-end gap-3 bg-orbit-surface2 border border-orbit-border rounded-2xl px-4 py-3 focus-within:border-orbit-primary/50 transition-colors">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,.xlsx,.xls,.csv"
              className="hidden"
              onChange={(event) => {
                void handleFiles(event.target.files)
                event.target.value = ''
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              className="text-(--text-muted) hover:text-(--text-primary) transition-colors mb-0.5"
              title="上传图片或 Excel 表格"
            >
              <Paperclip className="w-4 h-4" />
            </button>
            <textarea
              value={input}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  handleSend()
                }
              }}
              placeholder="输入您的问题，如：本场 GMV 是多少？"
              rows={1}
              className="flex-1 bg-transparent text-sm text-(--text-secondary) placeholder:text-(--text-subtle) outline-none resize-none leading-relaxed max-h-32 overflow-y-auto"
              style={{ minHeight: '20px' }}
            />
            <button
              onClick={() => handleSend()}
              disabled={(!input.trim() && attachments.length === 0) || isTyping}
              className={cn(
                'p-2 rounded-xl transition-all shrink-0',
                (input.trim() || attachments.length > 0) && !isTyping
                  ? 'bg-orbit-primary text-white hover:bg-orbit-primary-light shadow-sm shadow-orbit-primary/30'
                  : 'bg-orbit-surface3 text-(--text-primary)'
              )}
            >
              <Send className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[11px] text-(--text-primary) text-center mt-2 hidden sm:block">
            按 <kbd className="px-1 py-0.5 bg-orbit-surface3 rounded text-(--text-muted) text-[10px]">Enter</kbd> 发送，{' '}
            <kbd className="px-1 py-0.5 bg-orbit-surface3 rounded text-(--text-muted) text-[10px]">Shift+Enter</kbd> 换行
          </p>
        </div>

      </div>
    </div>
  )
}
